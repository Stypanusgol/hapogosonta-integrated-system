// bahan-baku.js
// ============================================================
// Halaman Bahan Baku (PHASE 5): daftar, tambah, edit, nonaktifkan,
// hapus. Data tersimpan di Firestore:
//
//   shops/{shopId}/ingredients/{id}
//     nama, kategori, satuan ("g" | "ml" | "pcs"),
//     currentStock, minStock, hargaPerSatuan  <- semua dalam SATUAN DASAR
//     aktif, createdAt, updatedAt, updatedBy
//
// Aturan penting:
// - Stok dan harga selalu disimpan per satuan dasar (gram, ml, pcs),
//   walau di layar bisa tampil sebagai kg atau liter.
// - Stok TIDAK diubah dari halaman ini setelah bahan dibuat. Stok
//   berubah lewat Pembelian, Penggunaan, Waste, dan Stock Opname
//   (phase berikutnya) supaya ada jejak audit.
// - Hanya owner yang boleh tambah/edit/hapus (dijaga Firestore Rules).
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  doc,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, qty } from "./core/format.js";

// ============================================================
// KONFIGURASI
// ============================================================

// Satuan input yang ditawarkan di form untuk tiap satuan dasar.
// faktor = berapa satuan dasar dalam 1 satuan input.
const SATUAN_INPUT = {
  g: [
    { kode: "kg", faktor: 1000, label: "Kilogram (kg)" },
    { kode: "g", faktor: 1, label: "Gram (g)" },
  ],
  ml: [
    { kode: "L", faktor: 1000, label: "Liter (L)" },
    { kode: "ml", faktor: 1, label: "Mililiter (ml)" },
  ],
  pcs: [{ kode: "pcs", faktor: 1, label: "Buah (pcs)" }],
};

const KATEGORI_BAWAAN = [
  "Kopi",
  "Susu",
  "Gula",
  "Perisa",
  "Sirup",
  "Kemasan",
  "Lainnya",
];

const IKON_KATEGORI = {
  Kopi: "fa-mug-hot",
  Susu: "fa-bottle-droplet",
  Gula: "fa-cubes",
  Perisa: "fa-leaf",
  Sirup: "fa-droplet",
  Kemasan: "fa-glass-water",
  Lainnya: "fa-box",
};

// ============================================================
// STATE
// ============================================================

let semua = []; // semua bahan dari Firestore
let sudahMuat = false;
let galatMuat = null;
let koleksi = null; // referensi collection ingredients
let uid = null;
let adalahOwner = false;
let shopId = null;

const filter = {
  q: "",
  kategori: "",
  status: "",
  urut: "nama",
  nonaktif: false,
};

// State form
let idEdit = null; // null = mode tambah
let faktorInput = 1; // faktor satuan input yang sedang dipilih

// ============================================================
// HELPER
// ============================================================

const $ = (id) => document.getElementById(id);

function esc(teks) {
  return String(teks)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function bulat(n, desimal) {
  const p = Math.pow(10, desimal);
  return Math.round(n * p) / p;
}

// Rp tanpa desimal kalau bulat, 2 desimal kalau tidak (mis. Rp 18,5)
function rpFleksibel(n) {
  return Math.abs(n - Math.round(n)) < 1e-9 ? rp(n) : "Rp " + num(n, 2);
}

function statusBahan(b) {
  if (!b.aktif) return { kode: "nonaktif", kelas: "abu", teks: "Nonaktif" };
  if (b.currentStock <= 0)
    return { kode: "habis", kelas: "danger", teks: "Habis" };
  if (b.currentStock <= b.minStock)
    return { kode: "menipis", kelas: "warn", teks: "Menipis" };
  return { kode: "aman", kelas: "ok", teks: "Aman" };
}

function ikonKategori(k) {
  return IKON_KATEGORI[k] || "fa-box-open";
}

function nilaiBahan(b) {
  return b.currentStock * b.hargaPerSatuan;
}

// Harga untuk ditampilkan: per kg / L (utama) dan per g / ml (kecil)
function teksHarga(b) {
  if (b.satuan === "pcs") {
    return { utama: rpFleksibel(b.hargaPerSatuan) + " / pcs", kecil: "" };
  }
  const besar = SATUAN_INPUT[b.satuan][0];
  return {
    utama: rpFleksibel(b.hargaPerSatuan * 1000) + " / " + besar.kode,
    kecil: rpFleksibel(b.hargaPerSatuan) + " / " + b.satuan,
  };
}

function bandingNama(a, b) {
  return a.nama.localeCompare(b.nama, "id", { sensitivity: "base" });
}

// ============================================================
// FILTER + URUTAN
// ============================================================

function daftarTerfilter() {
  const q = filter.q.trim().toLowerCase();
  let hasil = semua.filter(function (b) {
    if (!filter.nonaktif && !b.aktif) return false;
    if (filter.kategori && b.kategori !== filter.kategori) return false;
    if (filter.status && statusBahan(b).kode !== filter.status) return false;
    if (
      q &&
      !(
        b.nama.toLowerCase().includes(q) || b.kategori.toLowerCase().includes(q)
      )
    )
      return false;
    return true;
  });

  if (filter.urut === "stok") {
    // rasio stok terhadap minimum; makin kecil makin mendesak
    const rasio = (b) =>
      b.minStock > 0 ? b.currentStock / b.minStock : Infinity;
    hasil.sort((a, b) => rasio(a) - rasio(b) || bandingNama(a, b));
  } else if (filter.urut === "nilai") {
    hasil.sort((a, b) => nilaiBahan(b) - nilaiBahan(a) || bandingNama(a, b));
  } else {
    hasil.sort(bandingNama);
  }
  return hasil;
}

function semuaKategori() {
  const set = new Set(KATEGORI_BAWAAN);
  semua.forEach((b) => set.add(b.kategori));
  return [...set].sort((a, b) => a.localeCompare(b, "id"));
}

// ============================================================
// RENDER
// ============================================================

function renderRingkasan() {
  const aktif = semua.filter((b) => b.aktif);
  const nilai = aktif.reduce((s, b) => s + nilaiBahan(b), 0);
  const menipis = aktif.filter((b) => statusBahan(b).kode === "menipis").length;
  const habis = aktif.filter((b) => statusBahan(b).kode === "habis").length;

  const kartu = [
    {
      ikon: "fa-box-open",
      kelas: "",
      label: "Bahan aktif",
      nilai: aktif.length + " jenis",
    },
    {
      ikon: "fa-sack-dollar",
      kelas: "",
      label: "Nilai persediaan",
      nilai: rp(nilai),
    },
    {
      ikon: "fa-triangle-exclamation",
      kelas: "warn",
      label: "Stok menipis",
      nilai: menipis + " bahan",
    },
    {
      ikon: "fa-circle-exclamation",
      kelas: "danger",
      label: "Stok habis",
      nilai: habis + " bahan",
    },
  ];
  $("ringkasan").innerHTML = kartu
    .map(
      (k) =>
        '<article class="kartu-dash ringkas"><div class="ringkas-ikon ' +
        k.kelas +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div>' +
        '<div><p class="ringkas-label">' +
        k.label +
        '</p><p class="ringkas-nilai">' +
        k.nilai +
        "</p></div></article>",
    )
    .join("");
}

// ---------- Komposisi stok ----------

const WARNA_KOMPOSISI = [
  "#2d6a4f",
  "#74c69d",
  "#e9a23b",
  "#4f7cac",
  "#a4553d",
  "#b8c4cc",
];

// Nilai persediaan per kategori (bahan aktif). Maksimal 6 bagian:
// kategori terkecil digabung jadi "Kategori lain".
function hitungKomposisi() {
  const peta = new Map();
  semua
    .filter((b) => b.aktif)
    .forEach(function (b) {
      peta.set(b.kategori, (peta.get(b.kategori) || 0) + nilaiBahan(b));
    });
  let daftar = [...peta]
    .map(([nama, nilai]) => ({ nama: nama, nilai: nilai }))
    .filter((x) => x.nilai > 0)
    .sort((a, b) => b.nilai - a.nilai);
  if (daftar.length > 6) {
    const sisa = daftar.slice(5).reduce((t, x) => t + x.nilai, 0);
    daftar = daftar
      .slice(0, 5)
      .concat([{ nama: "Kategori lain", nilai: sisa }]);
  }
  return daftar;
}

function renderKomposisi() {
  const wadah = $("isiKomposisi");
  const daftar = hitungKomposisi();
  const total = daftar.reduce((t, x) => t + x.nilai, 0);
  if (total <= 0) {
    wadah.innerHTML =
      '<p class="kosong-panel">Nilai stok belum bisa dihitung. Isi stok dan harga bahan agar komposisinya muncul.</p>';
    return;
  }
  let awal = 0;
  const potongan = daftar.map(function (x, i) {
    const dari = awal;
    awal += (x.nilai / total) * 100;
    return (
      WARNA_KOMPOSISI[i] + " " + dari.toFixed(2) + "% " + awal.toFixed(2) + "%"
    );
  });
  wadah.innerHTML =
    '<div class="donat-bungkus">' +
    '<div class="donat" role="img" aria-label="Diagram komposisi nilai stok per kategori" style="background:conic-gradient(' +
    potongan.join(", ") +
    ')"><div class="donat-tengah"><span>Nilai stok</span><strong>' +
    rp(total) +
    "</strong></div></div>" +
    '<ul class="legenda">' +
    daftar
      .map(function (x, i) {
        const persen = (x.nilai / total) * 100;
        return (
          '<li><span class="titik" style="background:' +
          WARNA_KOMPOSISI[i] +
          '"></span><span class="legenda-nama">' +
          esc(x.nama) +
          '</span><span class="legenda-persen">' +
          num(persen, persen < 1 ? 1 : 0) +
          "%</span><small>" +
          rp(x.nilai) +
          "</small></li>"
        );
      })
      .join("") +
    "</ul></div>";
}

function renderWawasan() {
  const ada = sudahMuat && !galatMuat && semua.some((b) => b.aktif);
  $("panelWawasan").hidden = !ada;
  if (!ada) return;
  renderKomposisi();
}

function renderOpsiFilterKategori() {
  const pilih = $("filterKategori");
  const dipilih = filter.kategori;
  pilih.innerHTML =
    '<option value="">Semua kategori</option>' +
    semuaKategori()
      .map((k) => '<option value="' + esc(k) + '">' + esc(k) + "</option>")
      .join("");
  pilih.value = dipilih;
  if (pilih.value !== dipilih) filter.kategori = "";
}

function htmlAksi(b) {
  if (!adalahOwner) return "";
  return (
    '<div class="aksi-baris">' +
    '<button type="button" class="btn-ikon" data-aksi="edit" data-id="' +
    b.id +
    '" title="Edit" aria-label="Edit ' +
    esc(b.nama) +
    '"><i class="fa-solid fa-pen"></i></button>' +
    '<button type="button" class="btn-ikon" data-aksi="toggle" data-id="' +
    b.id +
    '" title="' +
    (b.aktif ? "Nonaktifkan" : "Aktifkan") +
    '" aria-label="' +
    (b.aktif ? "Nonaktifkan " : "Aktifkan ") +
    esc(b.nama) +
    '"><i class="fa-solid ' +
    (b.aktif ? "fa-eye-slash" : "fa-eye") +
    '"></i></button>' +
    '<button type="button" class="btn-ikon bahaya" data-aksi="hapus" data-id="' +
    b.id +
    '" title="Hapus permanen" aria-label="Hapus ' +
    esc(b.nama) +
    '"><i class="fa-solid fa-trash-can"></i></button>' +
    "</div>"
  );
}

function htmlNama(b) {
  return (
    '<div class="bahan-nama"><span class="thumb"><i class="fa-solid ' +
    ikonKategori(b.kategori) +
    '"></i></span>' +
    "<div><strong>" +
    esc(b.nama) +
    "</strong><small>" +
    esc(b.kategori) +
    "</small></div></div>"
  );
}

function renderDaftar() {
  const area = $("areaDaftar");

  if (galatMuat) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-plug-circle-xmark"></i></div>' +
      "<h3>Data belum bisa dimuat</h3><p>" +
      esc(galatMuat) +
      "</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  if (!sudahMuat) {
    area.innerHTML =
      '<div class="skeleton"><span></span><span></span><span></span><span></span><span></span></div>';
    $("infoJumlah").textContent = "";
    return;
  }

  // Belum ada bahan sama sekali
  if (semua.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-box-open"></i></div>' +
      "<h3>Belum ada bahan baku</h3>" +
      "<p>" +
      (adalahOwner
        ? "Tambahkan bahan pertama Anda, misalnya biji kopi, susu, atau gula. Bahan ini akan dipakai untuk resep, pembelian, dan stock opname."
        : "Owner belum menambahkan bahan baku.") +
      "</p>" +
      (adalahOwner
        ? '<div class="aksi"><button type="button" class="btn-utama" data-aksi="tambah"><i class="fa-solid fa-plus"></i> Tambah Bahan</button></div>'
        : "") +
      "</div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const daftar = daftarTerfilter();
  const adaAksi = adalahOwner;

  if (daftar.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-magnifying-glass"></i></div>' +
      "<h3>Tidak ada bahan yang cocok</h3><p>Coba ubah kata kunci atau filter di atas.</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const barisTabel = daftar
    .map(function (b) {
      const st = statusBahan(b);
      const h = teksHarga(b);
      return (
        '<tr class="' +
        (b.aktif ? "" : "nonaktif") +
        '">' +
        "<td>" +
        htmlNama(b) +
        "</td>" +
        '<td class="kanan sel-dua" title="' +
        num(b.currentStock, 2) +
        " " +
        b.satuan +
        '"><strong>' +
        qty(b.currentStock, b.satuan) +
        "</strong></td>" +
        '<td class="kanan">' +
        qty(b.minStock, b.satuan) +
        "</td>" +
        '<td class="kanan sel-dua">' +
        h.utama +
        (h.kecil ? "<small>" + h.kecil + "</small>" : "") +
        "</td>" +
        '<td class="kanan"><strong>' +
        rp(nilaiBahan(b)) +
        "</strong></td>" +
        '<td><span class="badge badge-' +
        st.kelas +
        '">' +
        st.teks +
        "</span></td>" +
        (adaAksi ? "<td>" + htmlAksi(b) + "</td>" : "") +
        "</tr>"
      );
    })
    .join("");

  const kartuHp = daftar
    .map(function (b) {
      const st = statusBahan(b);
      const h = teksHarga(b);
      return (
        '<article class="kartu-bahan ' +
        (b.aktif ? "" : "nonaktif") +
        '">' +
        '<div class="kartu-bahan-atas">' +
        htmlNama(b) +
        '<span class="badge badge-' +
        st.kelas +
        '">' +
        st.teks +
        "</span></div>" +
        '<div class="kartu-bahan-grid">' +
        "<div><span>Stok</span><strong>" +
        qty(b.currentStock, b.satuan) +
        "</strong></div>" +
        "<div><span>Harga</span><strong>" +
        h.utama +
        "</strong></div>" +
        "<div><span>Nilai</span><strong>" +
        rp(nilaiBahan(b)) +
        "</strong></div></div>" +
        htmlAksi(b) +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus"><table class="tabel tabel-bahan"><thead><tr>' +
    "<th>Bahan</th><th class='kanan'>Stok</th><th class='kanan'>Minimum</th><th class='kanan'>Harga</th><th class='kanan'>Nilai</th><th>Status</th>" +
    (adaAksi ? "<th class='kanan'>Aksi</th>" : "") +
    "</tr></thead><tbody>" +
    barisTabel +
    "</tbody></table></div>" +
    '<div class="daftar-kartu">' +
    kartuHp +
    "</div>";

  $("infoJumlah").textContent =
    "Menampilkan " +
    daftar.length +
    " dari " +
    semua.length +
    " bahan" +
    (filter.nonaktif ? "" : " aktif") +
    ".";
}

function renderSemua() {
  renderRingkasan();
  renderWawasan();
  renderOpsiFilterKategori();
  renderDaftar();
}

// ============================================================
// KONFIRMASI (pengganti confirm())
// ============================================================

function konfirmasi({ judul, pesan, tombol, bahaya }) {
  return new Promise(function (selesai) {
    const dlg = $("dlgKonfirmasi");
    $("judulKonfirmasi").textContent = judul;
    $("pesanKonfirmasi").textContent = pesan;
    const ya = $("btnKonfirmasiYa");
    ya.textContent = tombol;
    ya.className = bahaya ? "btn-bahaya" : "btn-utama";

    function tutup(hasil) {
      ya.removeEventListener("click", onYa);
      $("btnKonfirmasiBatal").removeEventListener("click", onBatal);
      dlg.removeEventListener("close", onTutup);
      if (dlg.open) dlg.close();
      selesai(hasil);
    }
    function onYa() {
      tutup(true);
    }
    function onBatal() {
      tutup(false);
    }
    function onTutup() {
      tutup(false);
    }

    ya.addEventListener("click", onYa);
    $("btnKonfirmasiBatal").addEventListener("click", onBatal);
    dlg.addEventListener("close", onTutup);
    dlg.showModal();
  });
}

// ============================================================
// FORM TAMBAH / EDIT
// ============================================================

function setGalat(kunci, pesan) {
  const f = document.querySelector('.field[data-field="' + kunci + '"]');
  if (!f) return;
  const p = f.querySelector(".galat");
  f.classList.toggle("ada-galat", !!pesan);
  if (p) {
    p.hidden = !pesan;
    p.textContent = pesan || "";
  }
}

function bersihkanGalat() {
  ["nama", "kategori", "stok", "min", "harga"].forEach((k) => setGalat(k, ""));
}

function bacaAngka(el) {
  if (el.value.trim() === "") return NaN;
  return parseFloat(el.value);
}

function isiOpsiKategori(pilihan) {
  const pilih = $("fKategori");
  const daftar = semuaKategori();
  if (pilihan && !daftar.includes(pilihan)) daftar.push(pilihan);
  pilih.innerHTML =
    '<option value="">Pilih kategori...</option>' +
    daftar
      .map((k) => '<option value="' + esc(k) + '">' + esc(k) + "</option>")
      .join("") +
    '<option value="__baru">+ Kategori baru...</option>';
  pilih.value = pilihan || "";
  $("fKategoriBaru").hidden = true;
  $("fKategoriBaru").value = "";
}

function isiOpsiSatuanInput(satuan, kodeDipilih) {
  const opsi = SATUAN_INPUT[satuan];
  const pilih = $("fSatuanInput");
  pilih.innerHTML = opsi
    .map((o) => '<option value="' + o.kode + '">' + o.label + "</option>")
    .join("");
  const dipakai = opsi.find((o) => o.kode === kodeDipilih) || opsi[0];
  pilih.value = dipakai.kode;
  pilih.disabled = opsi.length === 1;
  faktorInput = dipakai.faktor;
  terapkanLabelSatuan();
}

function terapkanLabelSatuan() {
  const kode = $("fSatuanInput").value;
  document
    .querySelectorAll("[data-akhiran]")
    .forEach((el) => (el.textContent = kode));
  document.querySelector("[data-akhiran-harga]").textContent = "per " + kode;
}

function perbaruiPreview() {
  const satuan = $("fSatuan").value;
  const stok = bacaAngka($("fStok"));
  const min = bacaAngka($("fMin"));
  const harga = bacaAngka($("fHarga"));

  const stokDasar = isNaN(stok) ? 0 : stok * faktorInput;
  const minDasar = isNaN(min) ? 0 : min * faktorInput;
  const hargaDasar = isNaN(harga) ? 0 : harga / faktorInput;

  $("preview").innerHTML =
    "<strong>Disimpan sebagai:</strong> stok " +
    num(bulat(stokDasar, 3), 0) +
    " " +
    satuan +
    " · minimum " +
    num(bulat(minDasar, 3), 0) +
    " " +
    satuan +
    " · harga " +
    rpFleksibel(bulat(hargaDasar, 4)) +
    " / " +
    satuan +
    "<br><strong>Nilai persediaan:</strong> " +
    rp(stokDasar * hargaDasar);
}

function bukaFormTambah() {
  idEdit = null;
  $("judulModal").textContent = "Tambah Bahan Baku";
  $("formBahan").reset();
  bersihkanGalat();
  isiOpsiKategori("");
  $("fSatuan").disabled = false;
  $("bantuanSatuan").textContent = "Tidak bisa diubah setelah bahan dibuat.";
  isiOpsiSatuanInput($("fSatuan").value);
  $("labelStok").textContent = "Stok awal";
  $("fStok").disabled = false;
  $("bantuanStok").textContent = "Isi stok yang ada di gudang saat ini.";
  $("barisAktif").hidden = true;
  $("fAktif").checked = true;
  perbaruiPreview();
  $("dlgBahan").showModal();
  $("fNama").focus();
}

function bukaFormEdit(b) {
  idEdit = b.id;
  $("judulModal").textContent = "Edit Bahan Baku";
  $("formBahan").reset();
  bersihkanGalat();

  $("fNama").value = b.nama;
  isiOpsiKategori(b.kategori);
  $("fSatuan").value = b.satuan;
  $("fSatuan").disabled = true;
  $("bantuanSatuan").textContent =
    "Satuan dasar terkunci agar stok, resep, dan harga tidak kacau.";

  // Pakai satuan besar (kg/L) kalau nilainya cukup besar, supaya angka enak dibaca
  const opsi = SATUAN_INPUT[b.satuan];
  const pakaiBesar =
    opsi.length > 1 &&
    (b.currentStock >= 1000 ||
      b.minStock >= 1000 ||
      b.hargaPerSatuan * 1000 >= 1);
  isiOpsiSatuanInput(
    b.satuan,
    pakaiBesar ? opsi[0].kode : opsi[opsi.length - 1].kode,
  );

  $("fStok").value = bulat(b.currentStock / faktorInput, 4);
  $("fMin").value = bulat(b.minStock / faktorInput, 4);
  $("fHarga").value = bulat(b.hargaPerSatuan * faktorInput, 4);

  $("labelStok").textContent = "Stok saat ini";
  $("fStok").disabled = true;
  $("bantuanStok").textContent =
    "Stok berubah lewat Pembelian, Penggunaan, Waste, atau Stock Opname.";
  $("barisAktif").hidden = false;
  $("fAktif").checked = b.aktif;
  perbaruiPreview();
  $("dlgBahan").showModal();
  $("fNama").focus();
}

// Saat satuan input diganti, angka yang sudah diketik dikonversi
// supaya nilai sebenarnya tidak berubah.
function gantiSatuanInput() {
  const baru = SATUAN_INPUT[$("fSatuan").value].find(
    (o) => o.kode === $("fSatuanInput").value,
  );
  const lama = faktorInput;
  ["fStok", "fMin"].forEach(function (id) {
    const v = bacaAngka($(id));
    if (!isNaN(v)) $(id).value = bulat((v * lama) / baru.faktor, 4);
  });
  const h = bacaAngka($("fHarga"));
  if (!isNaN(h)) $("fHarga").value = bulat((h / lama) * baru.faktor, 4);
  faktorInput = baru.faktor;
  terapkanLabelSatuan();
  perbaruiPreview();
}

function ambilKategori() {
  const nilai = $("fKategori").value;
  return nilai === "__baru" ? $("fKategoriBaru").value.trim() : nilai;
}

function validasiForm() {
  bersihkanGalat();
  let valid = true;
  let pertama = null;
  function gagal(kunci, pesan, elemen) {
    setGalat(kunci, pesan);
    valid = false;
    if (!pertama) pertama = elemen;
  }

  const nama = $("fNama").value.trim().replace(/\s+/g, " ");
  if (nama.length < 2) gagal("nama", "Nama bahan minimal 2 huruf.", $("fNama"));
  else if (
    semua.some(
      (b) =>
        b.id !== idEdit && b.nama.trim().toLowerCase() === nama.toLowerCase(),
    )
  ) {
    gagal("nama", "Bahan dengan nama ini sudah ada.", $("fNama"));
  }

  const kategori = ambilKategori();
  if (!kategori) {
    gagal(
      "kategori",
      $("fKategori").value === "__baru"
        ? "Isi nama kategori baru."
        : "Pilih kategori.",
      $("fKategori").value === "__baru" ? $("fKategoriBaru") : $("fKategori"),
    );
  } else if (kategori.length > 30) {
    gagal(
      "kategori",
      "Nama kategori maksimal 30 karakter.",
      $("fKategoriBaru"),
    );
  }

  let stok = bacaAngka($("fStok"));
  if (isNaN(stok)) stok = 0;
  if (stok < 0 || stok * faktorInput > 1e9)
    gagal("stok", "Stok harus 0 atau lebih (dan masuk akal).", $("fStok"));

  let min = bacaAngka($("fMin"));
  if (isNaN(min)) min = 0;
  if (min < 0 || min * faktorInput > 1e9)
    gagal("min", "Stok minimum harus 0 atau lebih.", $("fMin"));

  const harga = bacaAngka($("fHarga"));
  if (isNaN(harga))
    gagal("harga", "Isi harga (boleh 0 kalau belum tahu).", $("fHarga"));
  else if (harga < 0 || harga / faktorInput > 1e8)
    gagal("harga", "Harga harus 0 atau lebih (dan masuk akal).", $("fHarga"));

  if (!valid) {
    if (pertama) pertama.focus();
    return null;
  }

  return {
    nama: nama,
    kategori: kategori,
    satuan: $("fSatuan").value,
    currentStock: bulat(stok * faktorInput, 3),
    minStock: bulat(min * faktorInput, 3),
    hargaPerSatuan: bulat(harga / faktorInput, 4),
    aktif: idEdit ? $("fAktif").checked : true,
  };
}

function pesanGalatFirebase(err) {
  if (err && err.code === "permission-denied") {
    return "Akses ditolak. Hanya owner yang boleh mengubah bahan baku.";
  }
  if (err && err.code === "unavailable") {
    return "Koneksi bermasalah. Cek internet lalu coba lagi.";
  }
  return "Gagal menyimpan. Coba lagi sebentar lagi.";
}

async function simpanForm(e) {
  e.preventDefault();
  const data = validasiForm();
  if (!data) return;

  const btn = $("btnSimpan");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

  try {
    if (idEdit) {
      // satuan tidak dikirim (terkunci), stok tidak diubah dari sini
      await updateDoc(doc(db, "shops", shopId, "ingredients", idEdit), {
        nama: data.nama,
        kategori: data.kategori,
        minStock: data.minStock,
        hargaPerSatuan: data.hargaPerSatuan,
        aktif: data.aktif,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
      tampilkanToast('"' + data.nama + '" berhasil diperbarui.');
    } else {
      await addDoc(koleksi, {
        ...data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: uid,
        updatedBy: uid,
      });
      tampilkanToast('"' + data.nama + '" berhasil ditambahkan.');
    }
    $("dlgBahan").close();
  } catch (err) {
    console.error("Gagal menyimpan bahan:", err);
    tampilkanToast(pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// AKSI: nonaktifkan / hapus
// ============================================================

async function toggleAktif(b) {
  const targetAktif = !b.aktif;
  if (!targetAktif) {
    const ya = await konfirmasi({
      judul: "Nonaktifkan bahan?",
      pesan:
        '"' +
        b.nama +
        '" akan disembunyikan dari daftar dan pilihan resep. Riwayat tetap aman dan bisa diaktifkan lagi kapan saja.',
      tombol: "Nonaktifkan",
      bahaya: false,
    });
    if (!ya) return;
  }
  try {
    await updateDoc(doc(db, "shops", shopId, "ingredients", b.id), {
      aktif: targetAktif,
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    });
    tampilkanToast(
      '"' +
        b.nama +
        '" ' +
        (targetAktif ? "diaktifkan kembali." : "dinonaktifkan."),
    );
  } catch (err) {
    console.error(err);
    tampilkanToast(pesanGalatFirebase(err));
  }
}

async function hapusBahan(b) {
  // Bahan yang masih dipakai di resep menu tidak boleh dihapus permanen
  // (resep akan rusak). Tawarkan Nonaktifkan sebagai gantinya.
  let dipakaiDi = [];
  try {
    const snap = await getDocs(
      query(
        collection(db, "shops", shopId, "menus"),
        where("bahanIds", "array-contains", b.id),
      ),
    );
    dipakaiDi = snap.docs.map((d) => String(d.data().nama || "(tanpa nama)"));
  } catch (err) {
    console.error("Gagal memeriksa pemakaian bahan:", err);
    tampilkanToast(
      "Belum bisa memeriksa apakah bahan ini dipakai di resep. Coba lagi.",
    );
    return;
  }
  if (dipakaiDi.length > 0) {
    const nonaktifkan = await konfirmasi({
      judul: "Bahan masih dipakai di resep",
      pesan:
        '"' +
        b.nama +
        '" dipakai di resep: ' +
        dipakaiDi.join(", ") +
        ". Bahan ini tidak bisa dihapus permanen. Mau dinonaktifkan saja?",
      tombol: "Nonaktifkan bahan",
      bahaya: false,
    });
    if (nonaktifkan && b.aktif) {
      try {
        await updateDoc(doc(db, "shops", shopId, "ingredients", b.id), {
          aktif: false,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
        tampilkanToast('"' + b.nama + '" dinonaktifkan.');
      } catch (err) {
        console.error(err);
        tampilkanToast(pesanGalatFirebase(err));
      }
    }
    return;
  }

  const ya = await konfirmasi({
    judul: "Hapus permanen?",
    pesan:
      '"' +
      b.nama +
      '" akan dihapus selamanya dan tidak bisa dikembalikan. Kalau bahan ini sudah pernah dipakai di resep atau transaksi, sebaiknya pilih Nonaktifkan saja.',
    tombol: "Hapus permanen",
    bahaya: true,
  });
  if (!ya) return;
  try {
    await deleteDoc(doc(db, "shops", shopId, "ingredients", b.id));
    tampilkanToast('"' + b.nama + '" dihapus.');
  } catch (err) {
    console.error(err);
    tampilkanToast(pesanGalatFirebase(err));
  }
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "bahan-baku", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  koleksi = collection(db, "shops", shopId, "ingredients");

  $("btnTambah").hidden = !adalahOwner;
  $("chipMode").hidden = adalahOwner;

  renderSemua();

  // Data realtime: daftar otomatis ikut berubah kalau ada yang mengubah
  onSnapshot(
    koleksi,
    function (snap) {
      semua = snap.docs.map(function (d) {
        const x = d.data();
        return {
          id: d.id,
          nama: String(x.nama || "(tanpa nama)"),
          kategori: String(x.kategori || "Lainnya"),
          satuan: SATUAN_INPUT[x.satuan] ? x.satuan : "g",
          currentStock: Number(x.currentStock) || 0,
          minStock: Number(x.minStock) || 0,
          hargaPerSatuan: Number(x.hargaPerSatuan) || 0,
          aktif: x.aktif !== false,
        };
      });
      sudahMuat = true;
      galatMuat = null;
      renderSemua();
    },
    function (err) {
      console.error("Gagal memuat bahan:", err);
      sudahMuat = true;
      galatMuat =
        err && err.code === "permission-denied"
          ? "Akunmu belum punya akses ke data toko ini. Hubungi developer."
          : "Terjadi kesalahan saat memuat data. Muat ulang halaman atau cek koneksi internet.";
      renderSemua();
    },
  );

  // ---------- Toolbar ----------
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderDaftar();
  });
  $("filterKategori").addEventListener("change", function () {
    filter.kategori = this.value;
    renderDaftar();
  });
  $("filterStatus").addEventListener("change", function () {
    filter.status = this.value;
    renderDaftar();
  });
  $("urutan").addEventListener("change", function () {
    filter.urut = this.value;
    renderDaftar();
  });
  $("cekNonaktif").addEventListener("change", function () {
    filter.nonaktif = this.checked;
    renderDaftar();
  });

  // ---------- Tombol & aksi baris ----------
  $("btnTambah").addEventListener("click", bukaFormTambah);

  $("areaDaftar").addEventListener("click", function (e) {
    const btn = e.target.closest("[data-aksi]");
    if (!btn || !adalahOwner) return;
    const aksi = btn.getAttribute("data-aksi");
    if (aksi === "tambah") return bukaFormTambah();
    const b = semua.find((x) => x.id === btn.getAttribute("data-id"));
    if (!b) return;
    if (aksi === "edit") bukaFormEdit(b);
    else if (aksi === "toggle") toggleAktif(b);
    else if (aksi === "hapus") hapusBahan(b);
  });

  // ---------- Form ----------
  const dlg = $("dlgBahan");
  $("formBahan").addEventListener("submit", simpanForm);
  $("btnBatal").addEventListener("click", () => dlg.close());
  $("btnTutupModal").addEventListener("click", () => dlg.close());
  // klik di luar kotak modal (di area backdrop) menutupnya
  dlg.addEventListener("mousedown", function (e) {
    if (e.target === dlg) dlg.close();
  });

  $("fSatuan").addEventListener("change", function () {
    isiOpsiSatuanInput(this.value);
    perbaruiPreview();
  });
  $("fSatuanInput").addEventListener("change", gantiSatuanInput);
  $("fKategori").addEventListener("change", function () {
    const baru = this.value === "__baru";
    $("fKategoriBaru").hidden = !baru;
    if (baru) $("fKategoriBaru").focus();
  });
  ["fStok", "fMin", "fHarga"].forEach((id) =>
    $(id).addEventListener("input", perbaruiPreview),
  );

  // Pesan galat hilang begitu pengguna memperbaiki kolomnya
  [
    ["fNama", "nama", "input"],
    ["fKategori", "kategori", "change"],
    ["fKategoriBaru", "kategori", "input"],
    ["fStok", "stok", "input"],
    ["fMin", "min", "input"],
    ["fHarga", "harga", "input"],
  ].forEach(function ([id, kunci, event]) {
    $(id).addEventListener(event, () => setGalat(kunci, ""));
  });
});
