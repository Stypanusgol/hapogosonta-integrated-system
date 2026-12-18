// laporan.js
// ============================================================
// Halaman Laporan (PHASE 11). Khusus owner.
//
// Alur: pilih jenis laporan -> atur periode -> lihat pratinjau ->
// unduh PDF (satu laporan, atau semua laporan dalam satu PDF).
//
// Semua isi laporan dihitung dari data nyata di Firestore:
//   shops/{shopId}/ingredients, menus, stockIn, stockUsage,
//   waste, opnames
// Pratinjau dan PDF memakai model laporan yang sama
// (core/laporan-hitung.js), jadi angkanya selalu cocok.
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { STATUS } from "./core/opname.js";
import {
  JENIS_LAPORAN,
  PILIHAN_PERIODE,
  buatPeriode,
  buatLaporan,
  tgl,
} from "./core/laporan-hitung.js";
import { buatPDF, namaFilePDF } from "./core/laporan-pdf.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];
const NAMA_TOKO_CADANGAN = "Toko Anda";
const BATAS = { stockIn: 2000, stockUsage: 3000, waste: 1000, opnames: 500 };

// Status di tabel -> warna lencana
const KELAS_STATUS = {
  Habis: "danger",
  Kritis: "danger",
  Rendah: "danger",
  "Terlalu tinggi": "danger",
  "Sangat fluktuatif": "danger",
  Menipis: "warn",
  "Segera beli": "warn",
  Cukup: "warn",
  "Cukup fluktuatif": "warn",
  "Terlalu rendah": "warn",
  "Belum ada resep": "warn",
  Dibatalkan: "danger",
  Aman: "ok",
  Sehat: "ok",
  Stabil: "ok",
  Selesai: "ok",
};

// ============================================================
// STATE
// ============================================================

let shopId = "";
let namaToko = NAMA_TOKO_CADANGAN;
let pembuat = "";
const data = {
  bahan: [],
  menus: [],
  stockIn: [],
  usage: [],
  waste: [],
  opnames: [],
};
const muat = {
  ingredients: false,
  menus: false,
  stockIn: false,
  stockUsage: false,
  waste: false,
  opnames: false,
};
let galatMuat = null;
let terpotong = false;

const pilihan = {
  jenis: "inventaris",
  periode: "bulan-ini",
  dari: "",
  sampai: "",
};
let laporanKini = null; // model laporan yang sedang dipratinjau

const $ = (id) => document.getElementById(id);

// ============================================================
// HELPER
// ============================================================

function esc(teks) {
  return String(teks === null || teks === undefined ? "" : teks)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function dua(n) {
  return String(n).padStart(2, "0");
}

function teksTanggalInput(d) {
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

function bacaTanggal(ts) {
  return ts && typeof ts.toDate === "function" ? ts.toDate() : null;
}

function angkaAtauNull(v) {
  return v === null || v === undefined ? null : Number(v);
}

// ============================================================
// NORMALISASI DATA FIRESTORE
// ============================================================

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

function bacaMenu(d) {
  const x = d.data();
  return {
    docId: d.id,
    contoh: x.contoh === true,
    nama: String(x.nama || "(tanpa nama)"),
    kategori: String(x.kategori || ""),
    hargaJual: Number(x.hargaJual) || 0,
    aktif: x.aktif !== false,
    resep: Array.isArray(x.resep)
      ? x.resep.map(function (it) {
          return {
            bahanId: String((it && it.bahanId) || ""),
            nama: String((it && it.nama) || ""),
            satuan: SATUAN_VALID.includes(it && it.satuan) ? it.satuan : "g",
            jumlah: Number(it && it.jumlah) || 0,
          };
        })
      : [],
  };
}

function bacaStockIn(d) {
  const x = d.data();
  return {
    id: d.id,
    notaId: String(x.notaId || ""),
    tanggal: bacaTanggal(x.tanggal),
    bahanId: String(x.bahanId || ""),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    totalHarga: angkaAtauNull(x.totalHarga),
    supplier: String(x.supplier || ""),
    batal: x.batal === true,
  };
}

function bacaUsage(d) {
  const x = d.data();
  return {
    id: d.id,
    jenis: x.jenis === "manual" ? "manual" : "otomatis",
    tanggal: bacaTanggal(x.tanggal),
    kategori: String(x.kategori || ""),
    alasan: String(x.alasan || ""),
    batal: x.batal === true,
    dilewati: x.dilewati === true,
    items: Array.isArray(x.items)
      ? x.items.map((it) => ({
          nama: String((it && it.nama) || "(tanpa nama)"),
          jumlah: Number(it && it.jumlah) || 0,
        }))
      : [],
    rincian: Array.isArray(x.rincian)
      ? x.rincian.map((r) => ({
          bahanId: String((r && r.bahanId) || ""),
          bahanNama: String((r && r.bahanNama) || "(tanpa nama)"),
          satuan: SATUAN_VALID.includes(r && r.satuan) ? r.satuan : "g",
          jumlah: Number(r && r.jumlah) || 0,
        }))
      : [],
  };
}

function bacaWaste(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    bahanId: String(x.bahanId || ""),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    kategori: String(x.kategori || "other"),
    kerugian: Number(x.kerugian) || 0,
    batal: x.batal === true,
  };
}

function bacaItemOpname(x) {
  const satuan = SATUAN_VALID.includes(x && x.satuan) ? x.satuan : "g";
  return {
    bahanId: String((x && x.bahanId) || ""),
    nama: String((x && x.nama) || "(tanpa nama)"),
    kategori: String((x && x.kategori) || "Lainnya"),
    satuan: satuan,
    stokSistem: Number(x && x.stokSistem) || 0,
    hargaPerSatuan: Number(x && x.hargaPerSatuan) || 0,
    fisik: x && x.fisik != null ? Number(x.fisik) : null,
    alasan: String((x && x.alasan) || ""),
    keterangan: String((x && x.keterangan) || ""),
  };
}

function bacaOpname(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    pemeriksa: String(x.pemeriksa || ""),
    status: STATUS[x.status] ? x.status : "draft",
    items: Array.isArray(x.items) ? x.items.map(bacaItemOpname) : [],
  };
}

// ============================================================
// PERIODE & LAPORAN
// ============================================================

function jenisAktif() {
  return JENIS_LAPORAN.find((j) => j.id === pilihan.jenis);
}

// Periode untuk jenis laporan yang dipilih (laporan "hari ini" memakai bulan ini)
function periodeAktif() {
  return buatPeriode(pilihan.periode, pilihan.dari, pilihan.sampai, new Date());
}

function siapSemua() {
  return Object.values(muat).every(Boolean) && !galatMuat;
}

function bangunLaporan(jenisId, p) {
  return buatLaporan(jenisId, data, p, new Date());
}

// ============================================================
// RENDER
// ============================================================

function renderJenis() {
  $("gridJenis").innerHTML = JENIS_LAPORAN.map(
    (j) =>
      '<button type="button" class="jenis-kartu" data-jenis="' +
      esc(j.id) +
      '" aria-pressed="' +
      (j.id === pilihan.jenis) +
      '"><span class="jenis-ikon"><i class="fa-solid ' +
      j.ikon +
      '"></i></span><span><strong>' +
      esc(j.judul) +
      '</strong><span class="desk">' +
      esc(j.deskripsi) +
      "</span>" +
      '<span class="tag">' +
      (j.pakaiPeriode ? "Pakai periode" : "Kondisi hari ini") +
      "</span></span></button>",
  ).join("");
}

function sel(c, rata, panjang) {
  const kelas = rata === "kanan" ? "kanan" : rata === "tengah" ? "tengah" : "";
  const lencana = KELAS_STATUS[c];
  const isi = lencana
    ? '<span class="badge badge-' + lencana + '">' + esc(c) + "</span>"
    : esc(c);
  return (
    "<td" +
    (kelas || panjang
      ? ' class="' + (kelas + (panjang ? " panjang" : "")).trim() + '"'
      : "") +
    ">" +
    isi +
    "</td>"
  );
}

function htmlTabel(b) {
  if (!b.baris.length) return "";
  const rata = b.kolom.map((k) => k.rata);
  // Kolom teks bebas (mis. alasan, bahan dipakai) boleh turun baris
  const panjang = b.kolom.map((k) =>
    /Alasan|Bahan dipakai|Penyebab|Keterangan/.test(k.judul),
  );
  return (
    '<div class="gulir-tabel"><table class="tabel-laporan"><thead><tr>' +
    b.kolom
      .map(
        (k) =>
          "<th" +
          (k.rata === "kanan"
            ? ' class="kanan"'
            : k.rata === "tengah"
              ? ' class="tengah"'
              : "") +
          ">" +
          esc(k.judul) +
          "</th>",
      )
      .join("") +
    "</tr></thead><tbody>" +
    b.baris
      .map(function (r) {
        const isi = Array.isArray(r) ? r : r.sel;
        const tebal = !Array.isArray(r) && r.tebal;
        return (
          "<tr" +
          (tebal ? ' class="tebal"' : "") +
          ">" +
          isi
            .map((c, i) =>
              tebal
                ? "<td" +
                  (rata[i] === "kanan" ? ' class="kanan"' : "") +
                  ">" +
                  esc(c) +
                  "</td>"
                : sel(c, rata[i], panjang[i]),
            )
            .join("") +
          "</tr>"
        );
      })
      .join("") +
    "</tbody></table></div>"
  );
}

function renderPratinjau(m) {
  const el = $("pratinjau");
  const info = jenisAktif();
  let h =
    '<header class="pratinjau-kepala"><div><h2>' +
    esc(m.judul) +
    "</h2><p>" +
    esc(m.periodeTeks) +
    '</p></div><span class="tag-pratinjau"><i class="fa-solid fa-eye"></i> Pratinjau</span></header>';

  if (m.kosong) {
    h +=
      '<div class="kosong-laporan"><i class="fa-solid fa-folder-open"></i><strong>Belum ada data untuk laporan ini.</strong><br />' +
      esc(m.catatan.join(" ")) +
      "<br />Coba ubah periode, atau catat data dulu di halaman terkait.</div>";
    el.innerHTML = h;
    return;
  }

  h +=
    '<div class="grid-ringkasan">' +
    m.ringkasan
      .map(
        (r) =>
          '<div class="kotak-ringkas"><span>' +
          esc(r.label) +
          "</span><strong>" +
          esc(r.nilai) +
          "</strong></div>",
      )
      .join("") +
    "</div>";

  m.bagian.forEach(function (b) {
    h += '<section class="bagian-laporan"><h3>' + esc(b.judul) + "</h3>";
    h += htmlTabel(b);
    if (b.catatan) h += '<p class="catatan-bagian">' + esc(b.catatan) + "</p>";
    h += "</section>";
  });

  if (m.catatan.length || terpotong) {
    h +=
      '<div class="catatan-laporan"><strong>Catatan</strong><ul>' +
      m.catatan.map((c) => "<li>" + esc(c) + "</li>").join("") +
      (terpotong
        ? "<li>Data sangat banyak, hanya catatan terbaru yang dimuat untuk laporan ini.</li>"
        : "") +
      "</ul></div>";
  }
  el.innerHTML = h;
  void info;
}

function perbaruiTombol(m, galatPeriode) {
  const siap = siapSemua() && !galatPeriode;
  const punyaData = !!m && !m.kosong;
  $("btnUnduh").disabled = !(siap && punyaData);
  $("teksUnduh").textContent =
    "Unduh PDF " + jenisAktif().judul.replace("Laporan ", "").toLowerCase();
  $("btnUnduhSemua").disabled = !siap;
  $("infoUnduh").textContent = galatPeriode
    ? ""
    : !siapSemua()
      ? "Menunggu data selesai dimuat..."
      : !punyaData
        ? "Belum ada data untuk laporan ini, jadi belum bisa diunduh."
        : "PDF berisi ringkasan, tabel lengkap, dan catatan seperti pratinjau di bawah.";
}

function render() {
  const info = jenisAktif();
  renderJenis();

  // Periode
  const pakai = info.pakaiPeriode;
  $("alatPeriode").classList.toggle("nonaktif", !pakai);
  $("boxDari").hidden = !(pakai && pilihan.periode === "kustom");
  $("boxSampai").hidden = !(pakai && pilihan.periode === "kustom");

  const p = periodeAktif();
  const infoP = $("infoPeriode");
  if (!pakai) {
    infoP.className = "info-periode";
    infoP.textContent =
      "Laporan ini menampilkan kondisi hari ini, jadi periode tidak perlu diatur.";
  } else if (p.galat) {
    infoP.className = "info-periode galat";
    infoP.textContent = p.galat;
  } else {
    infoP.className = "info-periode";
    infoP.textContent = "Laporan mencakup " + p.teks + ".";
  }

  // Pratinjau
  if (galatMuat) {
    $("pratinjau").innerHTML =
      '<div class="status-muat"><i class="fa-solid fa-triangle-exclamation" style="color:var(--danger)"></i> ' +
      esc(galatMuat) +
      "</div>";
    laporanKini = null;
    perbaruiTombol(null, true);
    return;
  }
  if (!siapSemua()) {
    $("pratinjau").innerHTML =
      '<div class="status-muat"><i class="fa-solid fa-spinner fa-spin"></i> Memuat data...</div>';
    laporanKini = null;
    perbaruiTombol(null, false);
    return;
  }
  if (pakai && p.galat) {
    $("pratinjau").innerHTML =
      '<div class="kosong-laporan"><i class="fa-solid fa-calendar-xmark"></i>' +
      esc(p.galat) +
      "</div>";
    laporanKini = null;
    perbaruiTombol(null, true);
    return;
  }

  let m;
  try {
    m = bangunLaporan(pilihan.jenis, p);
  } catch (err) {
    console.error("Gagal menyusun laporan:", err);
    $("pratinjau").innerHTML =
      '<div class="status-muat"><i class="fa-solid fa-triangle-exclamation" style="color:var(--danger)"></i> Laporan gagal disusun. Muat ulang halaman lalu coba lagi.</div>';
    laporanKini = null;
    perbaruiTombol(null, true);
    return;
  }
  laporanKini = m;
  renderPratinjau(m);
  perbaruiTombol(m, false);
}

// ============================================================
// UNDUH PDF
// ============================================================

function infoCetak() {
  const sekarang = new Date();
  return {
    namaToko: namaToko,
    pembuat: pembuat,
    waktuCetak:
      sekarang.toLocaleDateString("id-ID", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }) +
      " " +
      dua(sekarang.getHours()) +
      "." +
      dua(sekarang.getMinutes()),
  };
}

function simpanPDF(daftar, namaFile) {
  try {
    const pdf = buatPDF(daftar, infoCetak());
    pdf.save(namaFile);
    tampilkanToast("PDF diunduh: " + namaFile);
  } catch (err) {
    console.error("Gagal membuat PDF:", err);
    tampilkanToast(
      /belum termuat/.test(String(err && err.message))
        ? "Pustaka PDF belum termuat. Periksa koneksi internet lalu muat ulang halaman."
        : "PDF gagal dibuat. Muat ulang halaman lalu coba lagi.",
    );
  }
}

function unduhSatu() {
  if (!laporanKini || laporanKini.kosong) return;
  simpanPDF([laporanKini], namaFilePDF(laporanKini.judul));
}

function unduhSemua() {
  const p = periodeAktif();
  // Laporan yang tidak memakai periode tetap bisa dibuat walau periode tidak valid
  const semua = JENIS_LAPORAN.filter((j) => !j.pakaiPeriode || !p.galat).map(
    (j) => bangunLaporan(j.id, p),
  );
  const berisi = semua.filter((m) => !m.kosong);
  const dilewati = semua.length - berisi.length;
  if (!berisi.length) {
    tampilkanToast(
      "Belum ada data di semua laporan, jadi belum ada yang bisa diunduh.",
    );
    return;
  }
  simpanPDF(berisi, namaFilePDF("Laporan Lengkap"));
  if (dilewati > 0)
    setTimeout(
      () =>
        tampilkanToast(
          dilewati + " laporan dilewati karena belum ada datanya.",
        ),
      1800,
    );
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "laporan", user: user, profil: profil });

  if (profil.role !== "owner") {
    $("bukanOwner").hidden = false;
    $("isiLaporan").hidden = true;
    return;
  }
  $("isiLaporan").hidden = false;

  shopId = profil.shopId;
  pembuat =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    (user && user.email) ||
    "";

  // Nama toko untuk kop PDF (kalau tidak terbaca, pakai nama cadangan)
  getDoc(doc(db, "shops", shopId))
    .then(function (s) {
      if (!s.exists()) return;
      const x = s.data();
      const n = x.nama || x.namaToko || x.namaUsaha;
      if (n) namaToko = String(n);
    })
    .catch(function () {});

  // Isi pilihan periode & tanggal awal
  $("selPeriode").innerHTML = PILIHAN_PERIODE.map(
    (o) => '<option value="' + o.kode + '">' + esc(o.label) + "</option>",
  ).join("");
  $("selPeriode").value = pilihan.periode;
  const hariIni = new Date();
  pilihan.dari = teksTanggalInput(
    new Date(hariIni.getFullYear(), hariIni.getMonth(), 1),
  );
  pilihan.sampai = teksTanggalInput(hariIni);
  $("tglDari").value = pilihan.dari;
  $("tglSampai").value = pilihan.sampai;
  $("tglDari").max = pilihan.sampai;
  $("tglSampai").max = pilihan.sampai;

  const koleksi = (nama) => collection(db, "shops", shopId, nama);

  function galat(err) {
    console.error("Gagal memuat data laporan:", err);
    galatMuat =
      err && err.code === "permission-denied"
        ? "Tidak punya izin membaca data. Muat ulang halaman atau login ulang."
        : "Gagal memuat data. Periksa koneksi internet lalu muat ulang halaman.";
    render();
  }

  function dengar(nama, q, pembaca, simpan) {
    onSnapshot(
      q,
      function (snap) {
        simpan(snap.docs.map(pembaca));
        if (BATAS[nama] && snap.docs.length >= BATAS[nama]) terpotong = true;
        muat[nama] = true;
        render();
      },
      galat,
    );
  }

  dengar(
    "ingredients",
    koleksi("ingredients"),
    bacaBahan,
    (v) => (data.bahan = v),
  );
  dengar("menus", koleksi("menus"), bacaMenu, (v) => (data.menus = v));
  dengar(
    "stockIn",
    query(koleksi("stockIn"), orderBy("tanggal", "desc"), limit(BATAS.stockIn)),
    bacaStockIn,
    (v) => (data.stockIn = v),
  );
  dengar(
    "stockUsage",
    query(
      koleksi("stockUsage"),
      orderBy("tanggal", "desc"),
      limit(BATAS.stockUsage),
    ),
    bacaUsage,
    (v) => (data.usage = v),
  );
  dengar(
    "waste",
    query(koleksi("waste"), orderBy("tanggal", "desc"), limit(BATAS.waste)),
    bacaWaste,
    (v) => (data.waste = v),
  );
  dengar(
    "opnames",
    query(koleksi("opnames"), orderBy("tanggal", "desc"), limit(BATAS.opnames)),
    bacaOpname,
    (v) => (data.opnames = v),
  );

  // ---------- Interaksi ----------
  $("gridJenis").addEventListener("click", function (e) {
    const k = e.target.closest("[data-jenis]");
    if (!k) return;
    pilihan.jenis = k.getAttribute("data-jenis");
    render();
  });
  $("selPeriode").addEventListener("change", function () {
    pilihan.periode = this.value;
    render();
  });
  $("tglDari").addEventListener("change", function () {
    pilihan.dari = this.value;
    render();
  });
  $("tglSampai").addEventListener("change", function () {
    pilihan.sampai = this.value;
    render();
  });
  $("btnUnduh").addEventListener("click", unduhSatu);
  $("btnUnduhSemua").addEventListener("click", unduhSemua);

  render();
});
