// stock-in.js
// ============================================================
// Halaman Pembelian Bahan Baku (PHASE 7 — Stock In).
//
// Alur: owner/staff memilih bahan yang SUDAH terdaftar di Bahan Baku,
// mengisi jumlah yang dibeli, lalu menyimpan. Stok bahan otomatis
// bertambah, dan pembelian tercatat di riwayat.
//
// Data di Firestore:
//
//   shops/{shopId}/stockIn/{id}          <- 1 dokumen = 1 baris pembelian
//     notaId           <- sama untuk semua baris yang disimpan bersamaan
//     tanggal          <- tanggal pembelian
//     bahanId, bahanNama, satuan
//     jumlah           <- dalam SATUAN DASAR (g / ml / pcs)
//     jumlahInput, satuanInput  <- apa yang diketik (mis. 5 kg)
//     totalHarga       <- boleh kosong (null)
//     hargaPerSatuan   <- totalHarga / jumlah (null kalau total kosong)
//     stokSebelum, stokSesudah  <- jejak stok saat transaksi disimpan
//     supplier, catatan
//     hargaMasterDiperbarui     <- true kalau harga bahan ikut diperbarui
//     batal, batalAt, batalOleh, batalAlasan
//     createdAt, createdBy, createdByNama
//
// Aturan penting:
// - Penambahan stok dan pencatatan pembelian ditulis dalam SATU
//   transaksi Firestore (runTransaction). Stok dibaca ulang dari server
//   di dalam transaksi, jadi tidak salah hitung walau stok sempat
//   berubah dari tempat lain. Kalau salah satu gagal, semuanya batal.
// - Pembelian tidak dihapus. Kalau salah input, owner membatalkannya:
//   stok dikurangi lagi dan baris ditandai "Dibatalkan".
// - Staff boleh mencatat pembelian (hanya mengubah angka stok).
//   Hanya owner yang boleh memperbarui harga bahan dan membatalkan.
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, qty, tanggalPanjang } from "./core/format.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];

// Satuan yang boleh diketik untuk tiap satuan dasar bahan
const OPSI_SATUAN = {
  g: [
    { kode: "g", faktor: 1, label: "gram (g)" },
    { kode: "kg", faktor: 1000, label: "kilogram (kg)" },
  ],
  ml: [
    { kode: "ml", faktor: 1, label: "mililiter (ml)" },
    { kode: "L", faktor: 1000, label: "liter (L)" },
  ],
  pcs: [{ kode: "pcs", faktor: 1, label: "buah (pcs)" }],
};

const MAKS_BARIS = 20;
const MAKS_JUMLAH_DASAR = 10000000; // 10 juta g / ml / pcs per baris
const MAKS_TOTAL_HARGA = 10000000000;
const UKURAN_HALAMAN = 100;

// ============================================================
// STATE
// ============================================================

let bahanSemua = [];
let petaBahan = new Map();
let riwayat = [];
let bahanMuat = false;
let riwayatMuat = false;
let galatMuat = null;
let batasMuat = UKURAN_HALAMAN;
let hentiRiwayat = null;

let uid = null;
let shopId = null;
let namaPengguna = "";
let adalahOwner = false;
let koleksiBahan = null;
let koleksiStockIn = null;

const filter = { q: "", bahanId: "", periode: "bulan" };

let barisBeli = []; // [{ k, bahanId, jumlah, satuan, total }]
let penghitungBaris = 0;
let entriBatal = null; // pembelian yang sedang akan dibatalkan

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

function rpFleksibel(n) {
  return Math.abs(n - Math.round(n)) < 1e-9 ? rp(n) : "Rp " + num(n, 2);
}

function bandingNama(a, b) {
  return a.nama.localeCompare(b.nama, "id", { sensitivity: "base" });
}

function bacaAngka(el) {
  if (el.value.trim() === "") return NaN;
  return parseFloat(el.value);
}

// "2026-11-16" untuk hari ini (zona waktu perangkat)
function teksHariIni() {
  const d = new Date();
  const dua = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

// Tanggal pembelian -> Date. Hari ini = jam sekarang, selain itu jam 12 siang
// (supaya urutan dalam sehari yang sama tetap masuk akal).
function tanggalDariInput(teks) {
  if (teks === teksHariIni()) return new Date();
  const p = teks.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
}

function awalBulanIni() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function teksJumlah(jumlah, satuan) {
  return num(jumlah, Number.isInteger(jumlah) ? 0 : 2) + " " + satuan;
}

function opsiSatuan(bahan) {
  return OPSI_SATUAN[bahan ? bahan.satuan : "g"];
}

function faktorSatuan(bahan, kode) {
  const o = opsiSatuan(bahan).find((x) => x.kode === kode);
  return o ? o.faktor : 1;
}

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    kategori: String(x.kategori || ""),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    currentStock: Number(x.currentStock) || 0,
    minStock: Number(x.minStock) || 0,
    hargaPerSatuan: Number(x.hargaPerSatuan) || 0,
    aktif: x.aktif !== false,
  };
}

function bacaRiwayat(d) {
  const x = d.data();
  const tgl =
    x.tanggal && typeof x.tanggal.toDate === "function"
      ? x.tanggal.toDate()
      : null;
  return {
    id: d.id,
    notaId: String(x.notaId || ""),
    tanggal: tgl,
    bahanId: String(x.bahanId || ""),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    jumlahInput: Number(x.jumlahInput) || 0,
    satuanInput: String(x.satuanInput || x.satuan || ""),
    totalHarga:
      x.totalHarga === null || x.totalHarga === undefined
        ? null
        : Number(x.totalHarga),
    hargaPerSatuan:
      x.hargaPerSatuan === null || x.hargaPerSatuan === undefined
        ? null
        : Number(x.hargaPerSatuan),
    supplier: String(x.supplier || ""),
    catatan: String(x.catatan || ""),
    stokSebelum: Number(x.stokSebelum) || 0,
    stokSesudah: Number(x.stokSesudah) || 0,
    hargaMasterDiperbarui: x.hargaMasterDiperbarui === true,
    oleh: String(x.createdByNama || ""),
    batal: x.batal === true,
    batalAlasan: String(x.batalAlasan || ""),
  };
}

function pesanGalatFirebase(err) {
  if (err && err.code === "permission-denied") {
    return "Tidak bisa menyimpan. Akunmu belum punya izin untuk aksi ini. Muat ulang halaman lalu coba lagi.";
  }
  if (err && err.code === "unavailable") {
    return "Koneksi bermasalah. Cek internet lalu coba lagi.";
  }
  if (err && err.code === "failed-precondition") {
    return "Data sedang berubah di tempat lain. Muat ulang halaman lalu coba lagi.";
  }
  return "Gagal menyimpan. Coba lagi sebentar lagi.";
}

// ============================================================
// FILTER
// ============================================================

function batasPeriode() {
  const sekarang = new Date();
  if (filter.periode === "bulan") return awalBulanIni();
  if (filter.periode === "7") return new Date(sekarang.getTime() - 7 * 864e5);
  if (filter.periode === "30") return new Date(sekarang.getTime() - 30 * 864e5);
  return null;
}

function riwayatTerfilter() {
  const q = filter.q.trim().toLowerCase();
  const batas = batasPeriode();
  return riwayat.filter(function (r) {
    if (batas && (!r.tanggal || r.tanggal < batas)) return false;
    if (filter.bahanId && r.bahanId !== filter.bahanId) return false;
    if (
      q &&
      !(
        r.bahanNama.toLowerCase().includes(q) ||
        r.supplier.toLowerCase().includes(q) ||
        r.catatan.toLowerCase().includes(q)
      )
    )
      return false;
    return true;
  });
}

// ============================================================
// RENDER
// ============================================================

function bahanPerluDibeli() {
  return bahanSemua
    .filter((b) => b.aktif && b.minStock > 0 && b.currentStock <= b.minStock)
    .sort(
      (a, b) =>
        a.currentStock / a.minStock - b.currentStock / b.minStock ||
        bandingNama(a, b),
    );
}

function renderRingkasan() {
  const awal = awalBulanIni();
  const bulanIni = riwayat.filter(
    (r) => !r.batal && r.tanggal && r.tanggal >= awal,
  );
  const totalBelanja = bulanIni.reduce((s, r) => s + (r.totalHarga || 0), 0);
  const adaTanpaHarga = bulanIni.some((r) => r.totalHarga === null);
  const terakhir = riwayat.find((r) => !r.batal) || null;
  const perluBeli = bahanPerluDibeli().length;

  const kartu = [
    {
      ikon: "fa-wallet",
      kelas: "",
      label: "Belanja bulan ini",
      nilai: rp(totalBelanja),
    },
    {
      ikon: "fa-cart-shopping",
      kelas: "",
      label: "Item dibeli bulan ini",
      nilai: bulanIni.length + " item",
    },
    {
      ikon: "fa-triangle-exclamation",
      kelas: perluBeli ? "warn" : "",
      label: "Bahan perlu dibeli",
      nilai: perluBeli + " bahan",
    },
    {
      ikon: "fa-clock-rotate-left",
      kelas: "",
      label: "Pembelian terakhir",
      nilai:
        terakhir && terakhir.tanggal
          ? esc(terakhir.bahanNama) +
            " · " +
            terakhir.tanggal.toLocaleDateString("id-ID", {
              day: "numeric",
              month: "short",
            })
          : "–",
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

  $("catatanRingkasan").hidden = !adaTanpaHarga;
}

function renderPerluBeli() {
  const wadah = $("panelPerluBeli");
  const daftar = bahanPerluDibeli();
  if (!daftar.length || !adaBahanAktif()) {
    wadah.hidden = true;
    return;
  }
  wadah.hidden = false;
  $("chipPerluBeli").innerHTML = daftar
    .slice(0, 10)
    .map(function (b) {
      return (
        '<button type="button" class="chip-beli" data-beli="' +
        esc(b.id) +
        '"><strong>' +
        esc(b.nama) +
        "</strong><small>sisa " +
        esc(qty(b.currentStock, b.satuan)) +
        " · min " +
        esc(qty(b.minStock, b.satuan)) +
        "</small></button>"
      );
    })
    .join("");
}

function adaBahanAktif() {
  return bahanSemua.some((b) => b.aktif);
}

function renderOpsiFilterBahan() {
  const pilih = $("filterBahan");
  const dipilih = filter.bahanId;
  const set = new Map();
  bahanSemua.forEach((b) => set.set(b.id, b.nama));
  riwayat.forEach(function (r) {
    if (r.bahanId && !set.has(r.bahanId)) set.set(r.bahanId, r.bahanNama);
  });
  const urut = [...set.entries()].sort((a, b) =>
    a[1].localeCompare(b[1], "id", { sensitivity: "base" }),
  );
  pilih.innerHTML =
    '<option value="">Semua bahan</option>' +
    urut
      .map(
        (e) => '<option value="' + esc(e[0]) + '">' + esc(e[1]) + "</option>",
      )
      .join("");
  pilih.value = dipilih;
  if (pilih.value !== dipilih) filter.bahanId = "";
}

function teksTanggal(r) {
  return r.tanggal ? tanggalPanjang(r.tanggal) : "–";
}

function htmlHarga(r) {
  if (r.totalHarga === null) return '<span class="redup">–</span>';
  return (
    "<strong>" +
    rpFleksibel(bulat(r.totalHarga, 2)) +
    "</strong>" +
    (r.hargaPerSatuan !== null
      ? "<small>" +
        rpFleksibel(bulat(r.hargaPerSatuan, 4)) +
        " / " +
        esc(r.satuan) +
        "</small>"
      : "")
  );
}

function htmlStok(r) {
  return (
    esc(qty(r.stokSebelum, r.satuan)) +
    ' <i class="fa-solid fa-arrow-right-long panah"></i> <strong>' +
    esc(qty(r.stokSesudah, r.satuan)) +
    "</strong>"
  );
}

function htmlKeterangan(r) {
  const bagian = [];
  if (r.supplier) bagian.push("<strong>" + esc(r.supplier) + "</strong>");
  if (r.catatan) bagian.push(esc(r.catatan));
  if (r.batal)
    bagian.push(
      '<span class="badge badge-danger">Dibatalkan</span>' +
        (r.batalAlasan ? " " + esc(r.batalAlasan) : ""),
    );
  if (r.hargaMasterDiperbarui)
    bagian.push('<span class="badge badge-ok">Harga bahan diperbarui</span>');
  return bagian.length
    ? bagian.map((x) => '<span class="ket-baris">' + x + "</span>").join("")
    : '<span class="redup">–</span>';
}

function htmlAksi(r) {
  if (!adalahOwner || r.batal) return "";
  return (
    '<div class="aksi-baris"><button type="button" class="btn-ikon bahaya" data-aksi="batal" data-id="' +
    esc(r.id) +
    '" title="Batalkan pembelian" aria-label="Batalkan pembelian ' +
    esc(r.bahanNama) +
    '"><i class="fa-solid fa-rotate-left"></i></button></div>'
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
    $("btnMuatLagi").hidden = true;
    return;
  }

  if (!bahanMuat || !riwayatMuat) {
    area.innerHTML =
      '<div class="skeleton"><span></span><span></span><span></span><span></span><span></span></div>';
    $("infoJumlah").textContent = "";
    $("btnMuatLagi").hidden = true;
    return;
  }

  if (riwayat.length === 0) {
    const ada = adaBahanAktif();
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-cart-shopping"></i></div>' +
      "<h3>Belum ada pembelian</h3>" +
      "<p>" +
      (ada
        ? "Catat pembelian bahan baku pertama Anda. Stok bahan akan bertambah otomatis."
        : "Pembelian butuh bahan baku yang sudah terdaftar. Tambahkan bahan baku dulu, lalu kembali ke sini.") +
      "</p>" +
      '<div class="aksi">' +
      (ada
        ? '<button type="button" class="btn-utama" data-aksi="tambah"><i class="fa-solid fa-plus"></i> Catat Pembelian</button>'
        : '<a class="btn-utama" href="bahan-baku.html"><i class="fa-solid fa-box-open"></i> Ke halaman Bahan Baku</a>') +
      "</div></div>";
    $("infoJumlah").textContent = "";
    $("btnMuatLagi").hidden = true;
    return;
  }

  const daftar = riwayatTerfilter();
  const bisaMuatLagi = riwayat.length >= batasMuat;
  $("btnMuatLagi").hidden = !bisaMuatLagi;

  if (daftar.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-magnifying-glass"></i></div>' +
      "<h3>Tidak ada pembelian yang cocok</h3><p>Coba ubah kata kunci, bahan, atau periode di atas.</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const barisTabel = daftar
    .map(function (r) {
      return (
        '<tr class="' +
        (r.batal ? "batal" : "") +
        '">' +
        "<td>" +
        esc(teksTanggal(r)) +
        "</td>" +
        '<td><div class="bahan-nama"><div><strong>' +
        esc(r.bahanNama) +
        "</strong></div></div></td>" +
        '<td class="kanan"><strong>+' +
        esc(teksJumlah(r.jumlahInput, r.satuanInput)) +
        "</strong>" +
        (r.satuanInput !== r.satuan
          ? "<small>" + esc(teksJumlah(r.jumlah, r.satuan)) + "</small>"
          : "") +
        "</td>" +
        '<td class="kanan sel-dua">' +
        htmlHarga(r) +
        "</td>" +
        '<td class="kanan">' +
        htmlStok(r) +
        "</td>" +
        '<td class="sel-dua">' +
        htmlKeterangan(r) +
        "</td>" +
        "<td>" +
        (r.oleh ? esc(r.oleh) : '<span class="redup">–</span>') +
        "</td>" +
        "<td>" +
        htmlAksi(r) +
        "</td></tr>"
      );
    })
    .join("");

  const kartuHp = daftar
    .map(function (r) {
      return (
        '<article class="kartu-beli ' +
        (r.batal ? "batal" : "") +
        '">' +
        '<div class="kartu-beli-atas"><div><strong>' +
        esc(r.bahanNama) +
        "</strong><small>" +
        esc(teksTanggal(r)) +
        "</small></div>" +
        '<span class="plus">+' +
        esc(teksJumlah(r.jumlahInput, r.satuanInput)) +
        "</span></div>" +
        '<div class="kartu-beli-grid">' +
        "<div><span>Stok</span><strong>" +
        htmlStok(r) +
        "</strong></div>" +
        "<div><span>Total harga</span><strong>" +
        (r.totalHarga === null ? "–" : rpFleksibel(bulat(r.totalHarga, 2))) +
        "</strong></div></div>" +
        (r.supplier || r.catatan || r.batal
          ? '<p class="kartu-beli-ket">' +
            (r.supplier ? "<strong>" + esc(r.supplier) + "</strong> " : "") +
            esc(r.catatan) +
            (r.batal
              ? ' <span class="badge badge-danger">Dibatalkan</span>'
              : "") +
            "</p>"
          : "") +
        htmlAksi(r) +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus"><table class="tabel tabel-beli"><thead><tr>' +
    "<th>Tanggal</th><th>Bahan</th><th class='kanan'>Jumlah</th><th class='kanan'>Total harga</th><th class='kanan'>Stok</th><th>Keterangan</th><th>Dicatat oleh</th><th class='kanan'>Aksi</th>" +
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
    riwayat.length +
    " pembelian yang dimuat.";
}

function renderSemua() {
  const siap = bahanMuat && riwayatMuat && !galatMuat;
  if (siap) {
    renderRingkasan();
    renderPerluBeli();
    renderOpsiFilterBahan();
  } else {
    $("ringkasan").innerHTML = "";
    $("panelPerluBeli").hidden = true;
    $("catatanRingkasan").hidden = true;
  }
  renderDaftar();
}

// ============================================================
// FORM PEMBELIAN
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

function setGalatBaris(pesan) {
  $("galatBaris").hidden = !pesan;
  $("galatBaris").textContent = pesan || "";
  document.querySelector(".beli-editor").classList.toggle("ada-galat", !!pesan);
}

function bersihkanGalat() {
  ["tanggal", "supplier", "catatan"].forEach((k) => setGalat(k, ""));
  setGalatBaris("");
  document
    .querySelectorAll(".baris-beli.ganda")
    .forEach((el) => el.classList.remove("ganda"));
}

function barisBaru(bahanId) {
  penghitungBaris += 1;
  const bahan = bahanId ? petaBahan.get(bahanId) : null;
  return {
    k: penghitungBaris,
    bahanId: bahanId || "",
    jumlah: "",
    satuan: bahan ? opsiSatuan(bahan)[0].kode : "",
    total: "",
  };
}

function elBaris(k) {
  return document.querySelector('.baris-beli[data-k="' + k + '"]');
}

function htmlOpsiBahan() {
  const daftar = bahanSemua.filter((b) => b.aktif).sort(bandingNama);
  return (
    '<option value="">Pilih bahan...</option>' +
    daftar
      .map(
        (b) =>
          '<option value="' +
          esc(b.id) +
          '">' +
          esc(b.nama) +
          " (stok " +
          esc(qty(b.currentStock, b.satuan)) +
          ")</option>",
      )
      .join("")
  );
}

function htmlOpsiSatuan(bahan, terpilih) {
  if (!bahan) return '<option value="">–</option>';
  return opsiSatuan(bahan)
    .map(
      (o) =>
        '<option value="' +
        o.kode +
        '"' +
        (o.kode === terpilih ? " selected" : "") +
        ">" +
        esc(o.label) +
        "</option>",
    )
    .join("");
}

function renderBarisBeli() {
  const opsiBahan = htmlOpsiBahan();
  $("barisBeli").innerHTML = barisBeli
    .map(function (r) {
      return (
        '<div class="baris-beli" data-k="' +
        r.k +
        '">' +
        '<select data-f="bahan" aria-label="Bahan">' +
        opsiBahan +
        "</select>" +
        '<input type="number" data-f="jumlah" min="0" step="any" inputmode="decimal" placeholder="Jumlah" aria-label="Jumlah dibeli" value="' +
        esc(r.jumlah) +
        '" />' +
        '<select data-f="satuan" aria-label="Satuan"></select>' +
        '<div class="input-grup"><span class="awalan">Rp</span><input type="number" data-f="total" min="0" step="any" inputmode="decimal" placeholder="Total (opsional)" aria-label="Total harga (opsional)" value="' +
        esc(r.total) +
        '" /></div>' +
        '<button type="button" class="btn-ikon bahaya" data-f="hapus" title="Hapus baris" aria-label="Hapus baris"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="info-baris" data-f="info"></div>' +
        "</div>"
      );
    })
    .join("");

  barisBeli.forEach(function (r) {
    const el = elBaris(r.k);
    el.querySelector('[data-f="bahan"]').value = r.bahanId;
    perbaruiBaris(r, true);
  });
  perbaruiPreview();
}

// Perbarui satuan + info stok satu baris tanpa membangun ulang (fokus aman)
function perbaruiBaris(r, isiUlangSatuan) {
  const el = elBaris(r.k);
  if (!el) return;
  const bahan = petaBahan.get(r.bahanId) || null;

  if (isiUlangSatuan) {
    const sel = el.querySelector('[data-f="satuan"]');
    if (bahan) {
      const kode = opsiSatuan(bahan).some((o) => o.kode === r.satuan)
        ? r.satuan
        : opsiSatuan(bahan)[0].kode;
      r.satuan = kode;
      sel.innerHTML = htmlOpsiSatuan(bahan, kode);
      sel.disabled = opsiSatuan(bahan).length < 2;
    } else {
      r.satuan = "";
      sel.innerHTML = htmlOpsiSatuan(null, "");
      sel.disabled = true;
    }
  }

  const info = el.querySelector('[data-f="info"]');
  if (!bahan) {
    info.innerHTML = "";
    return;
  }
  const jumlah = parseFloat(r.jumlah);
  const dasar = jumlah > 0 ? jumlah * faktorSatuan(bahan, r.satuan) : 0;
  let html =
    "Stok sekarang <strong>" +
    esc(qty(bahan.currentStock, bahan.satuan)) +
    "</strong>";
  if (dasar > 0) {
    html +=
      " + " +
      esc(qty(dasar, bahan.satuan)) +
      " = <strong>" +
      esc(qty(bahan.currentStock + dasar, bahan.satuan)) +
      "</strong>";
    const total = parseFloat(r.total);
    if (total >= 0 && r.total !== "") {
      const perSatuan = total / dasar;
      html +=
        ' <span class="sep">·</span> ' +
        rpFleksibel(bulat(perSatuan, 4)) +
        " / " +
        esc(bahan.satuan);
      if (
        bahan.hargaPerSatuan > 0 &&
        Math.abs(perSatuan - bahan.hargaPerSatuan) > 1e-9
      ) {
        html +=
          " (harga bahan sekarang " +
          rpFleksibel(bulat(bahan.hargaPerSatuan, 4)) +
          ")";
      }
    }
  }
  info.innerHTML = html;
}

// Baris lengkap (bahan + jumlah valid) -> item pembelian
function itemDariBaris() {
  const items = [];
  barisBeli.forEach(function (r) {
    const bahan = petaBahan.get(r.bahanId);
    const jumlah = parseFloat(r.jumlah);
    if (bahan && jumlah > 0) {
      const dasar = bulat(jumlah * faktorSatuan(bahan, r.satuan), 6);
      const total = r.total.trim() === "" ? null : parseFloat(r.total);
      items.push({ bahan: bahan, jumlah: jumlah, dasar: dasar, total: total });
    }
  });
  return items;
}

function perbaruiPreview() {
  const items = itemDariBaris();
  const kotak = $("preview");
  if (items.length === 0) {
    kotak.innerHTML =
      "Pilih bahan dan isi jumlah. Setelah disimpan, stok bahan otomatis bertambah.";
    return;
  }
  const totalHarga = items.reduce(
    (s, it) => s + (it.total > 0 ? it.total : 0),
    0,
  );
  kotak.innerHTML =
    "<strong>" +
    items.length +
    " bahan</strong> akan ditambahkan ke stok." +
    (totalHarga > 0
      ? "<br><strong>Total belanja:</strong> " +
        rpFleksibel(bulat(totalHarga, 2))
      : "");
}

function bukaForm(bahanIdAwal) {
  if (!bahanMuat || !riwayatMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!adaBahanAktif()) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }
  bersihkanGalat();
  $("formBeli").reset();
  $("fTanggal").value = teksHariIni();
  $("fTanggal").max = teksHariIni();
  $("barisHarga").hidden = !adalahOwner;
  barisBeli = [
    barisBaru(bahanIdAwal && petaBahan.has(bahanIdAwal) ? bahanIdAwal : ""),
  ];
  renderBarisBeli();
  $("dlgBeli").showModal();
  if (bahanIdAwal) {
    const j = $("barisBeli").querySelector('[data-f="jumlah"]');
    if (j) j.focus();
  }
}

function validasiForm() {
  bersihkanGalat();
  let ok = true;

  const tanggal = $("fTanggal").value;
  if (!tanggal) {
    setGalat("tanggal", "Isi tanggal pembelian.");
    ok = false;
  } else if (tanggal > teksHariIni()) {
    setGalat("tanggal", "Tanggal pembelian tidak boleh di masa depan.");
    ok = false;
  }

  const supplier = $("fSupplier").value.trim();
  if (supplier.length > 80) {
    setGalat("supplier", "Nama toko / supplier maksimal 80 karakter.");
    ok = false;
  }
  const catatan = $("fCatatan").value.trim();
  if (catatan.length > 200) {
    setGalat("catatan", "Catatan maksimal 200 karakter.");
    ok = false;
  }

  const items = [];
  const dipakai = new Set();
  const ganda = [];
  let pesan = "";
  barisBeli.forEach(function (r) {
    const kosong =
      !r.bahanId && r.jumlah.trim() === "" && r.total.trim() === "";
    if (kosong) return;
    const bahan = petaBahan.get(r.bahanId);
    if (!bahan) {
      pesan = pesan || "Pilih bahan untuk setiap baris pembelian.";
      return;
    }
    if (!bahan.aktif) {
      pesan = pesan || bahan.nama + " sudah nonaktif, jadi tidak bisa dibeli.";
      return;
    }
    const jumlah = parseFloat(r.jumlah);
    if (!(jumlah > 0)) {
      pesan = pesan || "Jumlah untuk " + bahan.nama + " harus lebih dari 0.";
      return;
    }
    const dasar = bulat(jumlah * faktorSatuan(bahan, r.satuan), 6);
    if (dasar > MAKS_JUMLAH_DASAR) {
      pesan =
        pesan ||
        "Jumlah untuk " +
          bahan.nama +
          " terlalu besar. Periksa lagi angka dan satuannya.";
      return;
    }
    let total = null;
    if (r.total.trim() !== "") {
      total = parseFloat(r.total);
      if (!(total >= 0) || total > MAKS_TOTAL_HARGA) {
        pesan = pesan || "Total harga untuk " + bahan.nama + " tidak valid.";
        return;
      }
    }
    if (dipakai.has(bahan.id)) {
      ganda.push(r.k);
      pesan =
        pesan ||
        bahan.nama + " dipilih lebih dari sekali. Gabungkan jadi satu baris.";
      return;
    }
    dipakai.add(bahan.id);
    items.push({
      bahanId: bahan.id,
      bahanNama: bahan.nama,
      satuan: bahan.satuan,
      jumlah: dasar,
      jumlahInput: bulat(jumlah, 6),
      satuanInput: r.satuan,
      totalHarga: total === null ? null : bulat(total, 2),
    });
  });
  if (!pesan && items.length === 0)
    pesan = "Tambahkan minimal satu bahan yang dibeli.";
  if (items.length > MAKS_BARIS)
    pesan = "Maksimal " + MAKS_BARIS + " bahan per pembelian.";
  if (pesan) {
    setGalatBaris(pesan);
    ganda.forEach((k) => elBaris(k) && elBaris(k).classList.add("ganda"));
    ok = false;
  }

  if (!ok) {
    const pertama = document.querySelector(".ada-galat");
    if (pertama) pertama.scrollIntoView({ block: "center" });
    return null;
  }
  return {
    tanggal: tanggal,
    supplier: supplier,
    catatan: catatan,
    items: items,
    perbaruiHarga: adalahOwner && $("cekHarga").checked,
  };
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
    const tanggal = Timestamp.fromDate(tanggalDariInput(data.tanggal));
    const notaId = doc(koleksiStockIn).id;
    let hargaDiperbarui = 0;

    await runTransaction(db, async function (tx) {
      // 1) Baca SEMUA bahan dulu (aturan Firestore: baca sebelum tulis)
      const refs = data.items.map((it) => doc(koleksiBahan, it.bahanId));
      const snaps = [];
      for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

      hargaDiperbarui = 0;
      const rencana = snaps.map(function (snap, i) {
        const it = data.items[i];
        if (!snap.exists()) {
          const err = new Error("bahan-hilang");
          err.pesan = it.bahanNama + " sudah dihapus dari Bahan Baku.";
          throw err;
        }
        const x = snap.data();
        if (x.aktif === false) {
          const err = new Error("bahan-nonaktif");
          err.pesan =
            it.bahanNama + " sudah dinonaktifkan, jadi tidak bisa dibeli.";
          throw err;
        }
        const sebelum = Number(x.currentStock) || 0;
        const sesudah = bulat(sebelum + it.jumlah, 6);
        return { it: it, sebelum: sebelum, sesudah: sesudah };
      });

      // 2) Tulis: stok bahan + catatan pembelian
      rencana.forEach(function (p, i) {
        const perSatuan =
          p.it.totalHarga === null
            ? null
            : bulat(p.it.totalHarga / p.it.jumlah, 6);
        const ubahHarga =
          data.perbaruiHarga && perSatuan !== null && p.it.totalHarga > 0;

        const ubahBahan = {
          currentStock: p.sesudah,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        };
        if (ubahHarga) {
          ubahBahan.hargaPerSatuan = perSatuan;
          hargaDiperbarui += 1;
        }
        tx.update(refs[i], ubahBahan);

        tx.set(doc(koleksiStockIn), {
          notaId: notaId,
          tanggal: tanggal,
          bahanId: p.it.bahanId,
          bahanNama: p.it.bahanNama,
          satuan: p.it.satuan,
          jumlah: p.it.jumlah,
          jumlahInput: p.it.jumlahInput,
          satuanInput: p.it.satuanInput,
          totalHarga: p.it.totalHarga,
          hargaPerSatuan: perSatuan,
          stokSebelum: p.sebelum,
          stokSesudah: p.sesudah,
          supplier: data.supplier,
          catatan: data.catatan,
          hargaMasterDiperbarui: ubahHarga,
          batal: false,
          createdAt: serverTimestamp(),
          createdBy: uid,
          createdByNama: namaPengguna,
        });
      });
    });

    $("dlgBeli").close();
    tampilkanToast(
      data.items.length +
        " bahan berhasil dibeli, stok sudah bertambah" +
        (hargaDiperbarui ? " dan harga bahan diperbarui." : "."),
    );
  } catch (err) {
    console.error("Gagal menyimpan pembelian:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// BATALKAN PEMBELIAN (owner)
// ============================================================

function bukaBatal(r) {
  entriBatal = r;
  const bahan = petaBahan.get(r.bahanId);
  $("teksBatal").innerHTML =
    "Pembelian <strong>" +
    esc(r.bahanNama) +
    "</strong> sebanyak <strong>" +
    esc(teksJumlah(r.jumlah, r.satuan)) +
    "</strong> akan dibatalkan dan stok dikurangi sebesar jumlah itu." +
    (bahan
      ? " Stok sekarang " +
        esc(qty(bahan.currentStock, bahan.satuan)) +
        ", setelah dibatalkan menjadi " +
        esc(qty(Math.max(bahan.currentStock - r.jumlah, 0), bahan.satuan)) +
        "."
      : "");
  $("fAlasan").value = "";
  $("galatBatal").hidden = true;
  $("dlgBatal").showModal();
}

async function prosesBatal() {
  const r = entriBatal;
  if (!r) return;
  const btn = $("btnBatalYa");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...';
  $("galatBatal").hidden = true;

  try {
    const alasan = $("fAlasan").value.trim().slice(0, 120);
    await runTransaction(db, async function (tx) {
      const refPembelian = doc(koleksiStockIn, r.id);
      const refBahan = doc(koleksiBahan, r.bahanId);
      const sPembelian = await tx.get(refPembelian);
      const sBahan = await tx.get(refBahan);

      if (!sPembelian.exists()) {
        const e = new Error("hilang");
        e.pesan = "Catatan pembelian tidak ditemukan.";
        throw e;
      }
      if (sPembelian.data().batal === true) {
        const e = new Error("sudah");
        e.pesan = "Pembelian ini sudah dibatalkan sebelumnya.";
        throw e;
      }
      if (!sBahan.exists()) {
        const e = new Error("bahan-hilang");
        e.pesan =
          "Bahan ini sudah dihapus dari Bahan Baku, jadi stoknya tidak bisa dikurangi.";
        throw e;
      }
      const jumlah = Number(sPembelian.data().jumlah) || 0;
      const stokNow = Number(sBahan.data().currentStock) || 0;
      if (stokNow + 1e-9 < jumlah) {
        const e = new Error("stok-kurang");
        e.pesan =
          "Tidak bisa dibatalkan: stok sekarang (" +
          qty(stokNow, r.satuan) +
          ") lebih kecil dari jumlah pembelian ini (" +
          qty(jumlah, r.satuan) +
          "), artinya sebagian sudah terpakai. Koreksi stok lewat Stock Opname.";
        throw e;
      }
      tx.update(refBahan, {
        currentStock: bulat(stokNow - jumlah, 6),
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
      tx.update(refPembelian, {
        batal: true,
        batalAt: serverTimestamp(),
        batalOleh: uid,
        batalAlasan: alasan,
      });
    });
    $("dlgBatal").close();
    tampilkanToast("Pembelian dibatalkan, stok sudah dikurangi lagi.");
  } catch (err) {
    console.error("Gagal membatalkan pembelian:", err);
    const pesan = err && err.pesan ? err.pesan : pesanGalatFirebase(err);
    $("galatBatal").textContent = pesan;
    $("galatBatal").hidden = false;
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// LANGGANAN DATA
// ============================================================

function galatSnapshot(err) {
  console.error("Gagal memuat data:", err);
  bahanMuat = true;
  riwayatMuat = true;
  galatMuat =
    err && err.code === "permission-denied"
      ? "Akunmu belum punya akses ke data toko ini. Hubungi developer."
      : "Terjadi kesalahan saat memuat data. Muat ulang halaman atau cek koneksi internet.";
  renderSemua();
}

function langgananRiwayat() {
  if (hentiRiwayat) hentiRiwayat();
  hentiRiwayat = onSnapshot(
    query(koleksiStockIn, orderBy("tanggal", "desc"), limit(batasMuat)),
    function (snap) {
      riwayat = snap.docs.map(bacaRiwayat);
      riwayatMuat = true;
      galatMuat = null;
      renderSemua();
    },
    galatSnapshot,
  );
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "stock-in", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  namaPengguna =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email ||
    "";
  koleksiBahan = collection(db, "shops", shopId, "ingredients");
  koleksiStockIn = collection(db, "shops", shopId, "stockIn");

  renderSemua();

  // Bahan baku (realtime): pilihan bahan + stok terbaru
  onSnapshot(
    koleksiBahan,
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = new Map(bahanSemua.map((b) => [b.id, b]));
      bahanMuat = true;
      renderSemua();
      // Info stok di form yang sedang terbuka ikut segar
      if ($("dlgBeli").open) barisBeli.forEach((r) => perbaruiBaris(r, false));
    },
    galatSnapshot,
  );

  langgananRiwayat();

  // ---------- Toolbar ----------
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderDaftar();
  });
  $("filterBahan").addEventListener("change", function () {
    filter.bahanId = this.value;
    renderDaftar();
  });
  $("filterPeriode").addEventListener("change", function () {
    filter.periode = this.value;
    renderDaftar();
  });
  $("btnMuatLagi").addEventListener("click", function () {
    batasMuat += UKURAN_HALAMAN;
    riwayatMuat = false;
    renderDaftar();
    langgananRiwayat();
  });

  $("btnTambah").addEventListener("click", () => bukaForm(""));

  // Klik chip "perlu dibeli" -> form terisi bahan itu
  $("chipPerluBeli").addEventListener("click", function (e) {
    const t = e.target.closest("[data-beli]");
    if (t) bukaForm(t.getAttribute("data-beli"));
  });

  // Klik di daftar
  $("areaDaftar").addEventListener("click", function (e) {
    const tombol = e.target.closest("[data-aksi]");
    if (!tombol) return;
    const aksi = tombol.getAttribute("data-aksi");
    if (aksi === "tambah") return bukaForm("");
    if (aksi === "batal" && adalahOwner) {
      const r = riwayat.find((x) => x.id === tombol.getAttribute("data-id"));
      if (r) bukaBatal(r);
    }
  });

  // ---------- Form ----------
  $("formBeli").addEventListener("submit", simpanForm);
  $("btnBatalForm").addEventListener("click", () => $("dlgBeli").close());
  $("btnTutupForm").addEventListener("click", () => $("dlgBeli").close());

  $("btnTambahBaris").addEventListener("click", function () {
    if (barisBeli.length >= MAKS_BARIS) {
      tampilkanToast("Maksimal " + MAKS_BARIS + " bahan per pembelian.");
      return;
    }
    barisBeli.push(barisBaru(""));
    renderBarisBeli();
    const pilih = $("barisBeli").querySelectorAll('[data-f="bahan"]');
    pilih[pilih.length - 1].focus();
  });

  const areaBaris = $("barisBeli");
  function barisDari(el) {
    const wadah = el.closest(".baris-beli");
    if (!wadah) return null;
    const k = Number(wadah.getAttribute("data-k"));
    return barisBeli.find((r) => r.k === k) || null;
  }
  areaBaris.addEventListener("input", function (e) {
    const f = e.target.getAttribute("data-f");
    if (f !== "jumlah" && f !== "total") return;
    const r = barisDari(e.target);
    if (!r) return;
    r[f] = e.target.value;
    perbaruiBaris(r, false);
    perbaruiPreview();
  });
  areaBaris.addEventListener("change", function (e) {
    const f = e.target.getAttribute("data-f");
    const r = barisDari(e.target);
    if (!r) return;
    if (f === "bahan") {
      r.bahanId = e.target.value;
      r.satuan = "";
      perbaruiBaris(r, true);
      perbaruiPreview();
    } else if (f === "satuan") {
      r.satuan = e.target.value;
      perbaruiBaris(r, false);
      perbaruiPreview();
    }
  });
  areaBaris.addEventListener("click", function (e) {
    const tombol = e.target.closest('[data-f="hapus"]');
    if (!tombol) return;
    const r = barisDari(tombol);
    if (!r) return;
    barisBeli = barisBeli.filter((x) => x.k !== r.k);
    if (barisBeli.length === 0) barisBeli.push(barisBaru(""));
    renderBarisBeli();
  });

  // ---------- Batalkan ----------
  $("btnBatalTutup").addEventListener("click", () => $("dlgBatal").close());
  $("btnBatalYa").addEventListener("click", prosesBatal);
  $("dlgBatal").addEventListener("close", function () {
    entriBatal = null;
  });
});
