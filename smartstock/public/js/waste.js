// waste.js
// ============================================================
// Halaman Waste Management.
//
// Alur: owner/staff memilih bahan yang SUDAH terdaftar di Bahan Baku,
// mengisi jumlah yang terbuang + penyebabnya, lalu menyimpan. Stok bahan
// otomatis berkurang, kerugian dihitung dari harga bahan, dan kejadian
// tercatat di riwayat.
//
// Data di Firestore:
//
//   shops/{shopId}/waste/{id}            <- 1 dokumen = 1 kejadian waste
//     tanggal            <- tanggal kejadian
//     bahanId, bahanNama, satuan
//     jumlah             <- dalam SATUAN DASAR (g / ml / pcs)
//     jumlahInput, satuanInput  <- apa yang diketik (mis. 2 kg)
//     kategori           <- spillage | production_error | expired |
//                           damaged | storage_error | other
//     keterangan         <- penjelasan kejadian (boleh kosong, wajib
//                           untuk kategori "Lainnya")
//     hargaPerSatuan     <- harga modal bahan SAAT kejadian dicatat
//     kerugian           <- jumlah x hargaPerSatuan (Rp)
//     stokSebelum, stokSesudah
//     adaFoto            <- true kalau ada foto bukti
//     batal, batalAt, batalOleh, batalAlasan
//     createdAt, createdBy, createdByNama
//
//   shops/{shopId}/waste/{id}/foto/utama  <- { data: "data:image/jpeg;base64,...",
//                                              createdBy, createdAt }
//     Foto dipisah dari dokumen utama supaya daftar riwayat tetap ringan;
//     fotonya baru diambil saat tombol "Foto" diklik.
//
// Aturan penting:
// - Pengurangan stok dan pencatatan waste ditulis dalam SATU transaksi
//   Firestore (runTransaction). Stok dibaca ulang dari server di dalam
//   transaksi, jadi tidak salah hitung walau stok sempat berubah dari
//   tempat lain. Kalau salah satu gagal, semuanya batal.
// - Kerugian memakai harga bahan di Bahan Baku (harga modal), bukan
//   harga jual menu. Harga itu disalin ke catatan waste, jadi nilai
//   kerugian lama tidak ikut berubah kalau harga bahan diubah nanti.
// - Waste tidak dihapus. Kalau salah input, owner membatalkannya:
//   stok dikembalikan dan baris ditandai "Dibatalkan".
// - Staff boleh mencatat waste (hanya mengubah angka stok). Hanya owner
//   yang boleh membatalkan.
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
  runTransaction,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, qty, tanggalPanjang } from "./core/format.js";
import { mean } from "./core/stats.js";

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

// Kategori penyebab waste
const KATEGORI = [
  {
    kode: "spillage",
    label: "Bahan tumpah",
    en: "Spillage",
    ikon: "fa-droplet",
    warna: "#4f7cac",
  },
  {
    kode: "production_error",
    label: "Kesalahan produksi",
    en: "Production Error",
    ikon: "fa-mug-hot",
    warna: "#e9a23b",
  },
  {
    kode: "expired",
    label: "Kedaluwarsa",
    en: "Expired",
    ikon: "fa-calendar-xmark",
    warna: "#c0392b",
  },
  {
    kode: "damaged",
    label: "Bahan rusak",
    en: "Damaged",
    ikon: "fa-burst",
    warna: "#a4553d",
  },
  {
    kode: "storage_error",
    label: "Kesalahan penyimpanan",
    en: "",
    ikon: "fa-warehouse",
    warna: "#74c69d",
  },
  {
    kode: "other",
    label: "Lainnya",
    en: "",
    ikon: "fa-ellipsis",
    warna: "#8a9a92",
  },
];
const PETA_KATEGORI = new Map(KATEGORI.map((k) => [k.kode, k]));

const MAKS_KETERANGAN = 300;
const UKURAN_HALAMAN = 100;

// Foto bukti: dikecilkan dulu supaya muat di satu dokumen Firestore (maks 1 MB)
const FOTO_SISI_MAKS = 800; // piksel
const FOTO_KARAKTER_MAKS = 350000; // panjang teks base64 (~260 KB)
const FOTO_UKURAN_ASLI_MAKS = 15 * 1024 * 1024; // 15 MB file asli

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
let koleksiWaste = null;

const filter = { q: "", kategori: "", bahanId: "", periode: "bulan" };

let kategoriDipilih = "";
let fotoData = null; // data URL foto bukti yang sudah dikecilkan
let entriBatal = null;

// Grafik (Chart.js)
let daftarGrafik = [];
let rentangTren = 7; // hari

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

// "2026-11-16" untuk hari ini (zona waktu perangkat)
function teksHariIni() {
  const d = new Date();
  const dua = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

// Tanggal kejadian -> Date. Hari ini = jam sekarang, selain itu jam 12 siang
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

function infoKategori(kode) {
  return PETA_KATEGORI.get(kode) || PETA_KATEGORI.get("other");
}

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    currentStock: Number(x.currentStock) || 0,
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
    tanggal: tgl,
    bahanId: String(x.bahanId || ""),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    jumlahInput: Number(x.jumlahInput) || 0,
    satuanInput: String(x.satuanInput || x.satuan || ""),
    kategori: PETA_KATEGORI.has(x.kategori) ? x.kategori : "other",
    keterangan: String(x.keterangan || ""),
    hargaPerSatuan: Number(x.hargaPerSatuan) || 0,
    kerugian: Number(x.kerugian) || 0,
    stokSebelum: Number(x.stokSebelum) || 0,
    stokSesudah: Number(x.stokSesudah) || 0,
    adaFoto: x.adaFoto === true,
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
    if (filter.kategori && r.kategori !== filter.kategori) return false;
    if (filter.bahanId && r.bahanId !== filter.bahanId) return false;
    if (
      q &&
      !(
        r.bahanNama.toLowerCase().includes(q) ||
        r.keterangan.toLowerCase().includes(q) ||
        r.oleh.toLowerCase().includes(q) ||
        infoKategori(r.kategori).label.toLowerCase().includes(q)
      )
    )
      return false;
    return true;
  });
}

// ============================================================
// RENDER
// ============================================================

function adaBahanAktif() {
  return bahanSemua.some((b) => b.aktif);
}

// Waste bulan ini yang tidak dibatalkan
function wasteBulanIni() {
  const awal = awalBulanIni();
  return riwayat.filter((r) => !r.batal && r.tanggal && r.tanggal >= awal);
}

// Kelompokkan nilai kerugian: kunci -> { total, jumlah }
function kelompokkan(daftar, kunciDari) {
  const peta = new Map();
  daftar.forEach(function (r) {
    const k = kunciDari(r);
    const e = peta.get(k.id) || { id: k.id, nama: k.nama, total: 0, kali: 0 };
    e.total += r.kerugian;
    e.kali += 1;
    peta.set(k.id, e);
  });
  return [...peta.values()].sort(
    (a, b) => b.total - a.total || b.kali - a.kali,
  );
}

function renderRingkasan() {
  const bulanIni = wasteBulanIni();
  const totalRugi = bulanIni.reduce((s, r) => s + r.kerugian, 0);
  const perPenyebab = kelompokkan(bulanIni, (r) => ({
    id: r.kategori,
    nama: infoKategori(r.kategori).label,
  }));
  const perBahan = kelompokkan(bulanIni, (r) => ({
    id: r.bahanId,
    nama: r.bahanNama,
  }));
  const adaTanpaHarga = bulanIni.some((r) => r.hargaPerSatuan === 0);
  // Penyebab utama = kerugian terbesar; kalau semua Rp 0, pakai yang paling sering
  const penyebabUtama = perPenyebab.length
    ? perPenyebab[0].total > 0
      ? perPenyebab[0]
      : [...perPenyebab].sort((a, b) => b.kali - a.kali)[0]
    : null;

  const kartu = [
    {
      ikon: "fa-sack-xmark",
      kelas: totalRugi > 0 ? "danger" : "",
      label: "Kerugian bulan ini",
      nilai: rp(totalRugi),
    },
    {
      ikon: "fa-trash-can",
      kelas: "",
      label: "Kejadian waste bulan ini",
      nilai: bulanIni.length + " kejadian",
    },
    {
      ikon: "fa-circle-question",
      kelas: "warn",
      label: "Penyebab terbanyak",
      nilai: penyebabUtama ? esc(penyebabUtama.nama) : "–",
    },
    {
      ikon: "fa-box-open",
      kelas: "",
      label: "Bahan paling terbuang",
      nilai: perBahan.length ? esc(perBahan[0].nama) : "–",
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

// ============================================================
// GRAFIK (Chart.js)
// Tren harian, kerugian per penyebab, dan 5 bahan paling merugikan.
// Grafik dibuat ulang setiap data berubah, jadi harus dihancurkan dulu.
// ============================================================

function aturDefaultGrafik() {
  if (typeof Chart === "undefined") return;
  const gelap = document.documentElement.getAttribute("data-tema") === "gelap";
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11.5;
  Chart.defaults.color = gelap ? "#c9d8cf" : "#4d6a5d";
  Chart.defaults.borderColor = gelap
    ? "rgba(255, 255, 255, 0.1)"
    : "rgba(27, 67, 50, 0.08)";
  Chart.defaults.plugins.tooltip.backgroundColor = gelap
    ? "#0b130f"
    : "#17352a";
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
}

function hancurkanGrafik() {
  daftarGrafik.forEach((g) => g.destroy());
  daftarGrafik = [];
}

function gambar(idCanvas, konfigurasi) {
  const el = $(idCanvas);
  if (!el || typeof Chart === "undefined") return;
  daftarGrafik.push(new Chart(el, konfigurasi));
}

// 1.500.000 -> "1,5jt", 25.000 -> "25rb"
function rpRingkas(n) {
  if (n >= 1e6) return "Rp " + num(n / 1e6, n % 1e6 === 0 ? 0 : 1) + "jt";
  if (n >= 1e3) return "Rp " + num(n / 1e3, n % 1e3 === 0 ? 0 : 1) + "rb";
  return "Rp " + num(n, 0);
}

function potongNama(teks, maks) {
  return teks.length > maks ? teks.slice(0, maks - 1) + "…" : teks;
}

function kunciHari(d) {
  const dua = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

// Kerugian + jumlah kejadian per hari untuk N hari terakhir (termasuk hari ini)
function deretHarian(hari) {
  const peta = new Map();
  riwayat.forEach(function (r) {
    if (r.batal || !r.tanggal) return;
    const k = kunciHari(r.tanggal);
    const e = peta.get(k) || { rugi: 0, kali: 0 };
    e.rugi += r.kerugian;
    e.kali += 1;
    peta.set(k, e);
  });
  const hasil = [];
  const sekarang = new Date();
  for (let i = hari - 1; i >= 0; i--) {
    const d = new Date(
      sekarang.getFullYear(),
      sekarang.getMonth(),
      sekarang.getDate() - i,
    );
    const e = peta.get(kunciHari(d)) || { rugi: 0, kali: 0 };
    hasil.push({
      label: d.getDate() + "/" + (d.getMonth() + 1),
      rugi: e.rugi,
      kali: e.kali,
    });
  }
  return hasil;
}

function renderTren() {
  const deret = deretHarian(rentangTren);
  const rugi = deret.map((d) => d.rugi);
  const total = rugi.reduce((s, x) => s + x, 0);
  const hariTerparah = deret.reduce((a, b) => (b.rugi > a.rugi ? b : a));
  const adaTerparah = hariTerparah.rugi > 0;

  $("subTren").textContent = "(" + rentangTren + " hari terakhir)";
  $("infoTren").innerHTML =
    "<div><small>Total periode</small><strong>" +
    rp(total) +
    "</strong></div>" +
    "<div><small>Rata-rata per hari</small><strong>" +
    rp(Math.round(mean(rugi))) +
    "</strong></div>" +
    "<div><small>Hari terparah</small><strong>" +
    (adaTerparah
      ? esc(hariTerparah.label) + " · " + rp(hariTerparah.rugi)
      : "–") +
    "</strong></div>";

  const tebal = rentangTren <= 7;
  gambar("grafikTren", {
    type: "bar",
    data: {
      labels: deret.map((d) => d.label),
      datasets: [
        {
          label: "Kerugian",
          data: rugi,
          backgroundColor: rugi.map((v) =>
            adaTerparah && v === hariTerparah.rugi ? "#c0392b" : "#e29a91",
          ),
          borderRadius: 5,
          maxBarThickness: tebal ? 38 : 16,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (c) => " " + rp(c.parsed.y),
            afterLabel: (c) => " " + deret[c.dataIndex].kali + " kejadian",
          },
        },
      },
      scales: {
        y: { beginAtZero: true, ticks: { callback: (v) => rpRingkas(v) } },
        x: {
          grid: { display: false },
          ticks: { autoSkip: true, maxRotation: 0, maxTicksLimit: 10 },
        },
      },
    },
  });
}

function renderPenyebab(bulanIni, total) {
  const perPenyebab = kelompokkan(bulanIni, (r) => ({
    id: r.kategori,
    nama: infoKategori(r.kategori).label,
  }));
  // Kalau semua kerugian Rp 0 (harga bahan belum diisi), pakai jumlah kejadian
  const pakaiKejadian = total === 0;
  const nilaiDari = (d) => (pakaiKejadian ? d.kali : d.total);
  const jumlahNilai = perPenyebab.reduce((s, d) => s + nilaiDari(d), 0);

  $("donatTengah").innerHTML = perPenyebab.length
    ? "<small>" +
      (pakaiKejadian ? "Kejadian" : "Total rugi") +
      "</small><strong>" +
      (pakaiKejadian ? bulanIni.length : rpRingkas(total)) +
      "</strong>"
    : "<small>Belum ada data</small>";

  $("legendaPenyebab").innerHTML = perPenyebab.length
    ? perPenyebab
        .map(function (d) {
          const persen =
            jumlahNilai > 0 ? (nilaiDari(d) / jumlahNilai) * 100 : 0;
          return (
            '<li><span class="titik" style="background:' +
            infoKategori(d.id).warna +
            '"></span><span class="nama">' +
            esc(d.nama) +
            '</span><span class="nilai"><strong>' +
            (pakaiKejadian ? d.kali + "x" : rp(d.total)) +
            "</strong><small>" +
            num(persen, 0) +
            "%</small></span></li>"
          );
        })
        .join("")
    : '<li class="redup kecil-info">Belum ada waste bulan ini.</li>';

  if (!perPenyebab.length) return;
  gambar("grafikPenyebab", {
    type: "doughnut",
    data: {
      labels: perPenyebab.map((d) => d.nama),
      datasets: [
        {
          data: perPenyebab.map(nilaiDari),
          backgroundColor: perPenyebab.map((d) => infoKategori(d.id).warna),
          borderWidth: 2,
          borderColor:
            getComputedStyle(document.documentElement)
              .getPropertyValue("--card")
              .trim() || "#ffffff",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "68%",
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (c) =>
              " " +
              c.label +
              ": " +
              (pakaiKejadian ? c.parsed + " kejadian" : rp(c.parsed)),
          },
        },
      },
    },
  });
}

function renderTopBahan(bulanIni) {
  const perBahan = kelompokkan(bulanIni, (r) => ({
    id: r.bahanId,
    nama: r.bahanNama,
  })).slice(0, 5);
  $("kosongBahan").hidden = perBahan.length > 0;
  if (!perBahan.length) return;
  const pakaiKejadian = perBahan.every((d) => d.total === 0);
  gambar("grafikBahan", {
    type: "bar",
    data: {
      labels: perBahan.map((d) => potongNama(d.nama, 16)),
      datasets: [
        {
          label: pakaiKejadian ? "Kejadian" : "Kerugian",
          data: perBahan.map((d) => (pakaiKejadian ? d.kali : d.total)),
          backgroundColor: "#c0392b",
          borderRadius: 5,
          maxBarThickness: 24,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (c) => perBahan[c[0].dataIndex].nama,
            label: (c) =>
              " " + (pakaiKejadian ? c.parsed.x + " kejadian" : rp(c.parsed.x)),
            afterLabel: (c) => " " + perBahan[c.dataIndex].kali + "x tercatat",
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: { callback: (v) => (pakaiKejadian ? v : rpRingkas(v)) },
        },
        y: { grid: { display: false } },
      },
    },
  });
}

function renderAnalisis() {
  hancurkanGrafik();
  const adaData = riwayat.some((r) => !r.batal && r.tanggal);
  if (!adaData) {
    $("panelAnalisis").hidden = true;
    return;
  }
  $("panelAnalisis").hidden = false;
  aturDefaultGrafik();
  const bulanIni = wasteBulanIni();
  const total = bulanIni.reduce((s, r) => s + r.kerugian, 0);
  renderTren();
  renderPenyebab(bulanIni, total);
  renderTopBahan(bulanIni);
}

function renderOpsiFilter() {
  // Penyebab
  const pk = $("filterKategori");
  const dk = filter.kategori;
  pk.innerHTML =
    '<option value="">Semua penyebab</option>' +
    KATEGORI.map(
      (k) => '<option value="' + k.kode + '">' + esc(k.label) + "</option>",
    ).join("");
  pk.value = dk;

  // Bahan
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

function htmlPenyebab(r) {
  const k = infoKategori(r.kategori);
  return (
    '<span class="chip-penyebab" style="--w:' +
    k.warna +
    '"><i class="fa-solid ' +
    k.ikon +
    '"></i> ' +
    esc(k.label) +
    "</span>"
  );
}

function htmlKeterangan(r) {
  const bagian = [htmlPenyebab(r)];
  if (r.keterangan) bagian.push(esc(r.keterangan));
  if (r.batal)
    bagian.push(
      '<span class="badge badge-danger">Dibatalkan</span>' +
        (r.batalAlasan ? " " + esc(r.batalAlasan) : ""),
    );
  return bagian.map((x) => '<span class="ket-baris">' + x + "</span>").join("");
}

function htmlStok(r) {
  return (
    esc(qty(r.stokSebelum, r.satuan)) +
    ' <i class="fa-solid fa-arrow-right-long panah"></i> <strong>' +
    esc(qty(r.stokSesudah, r.satuan)) +
    "</strong>"
  );
}

function htmlKerugian(r) {
  if (r.hargaPerSatuan === 0)
    return '<strong class="rugi">Rp 0</strong><small>harga bahan belum diisi</small>';
  return (
    '<strong class="rugi">' +
    rpFleksibel(bulat(r.kerugian, 2)) +
    "</strong><small>" +
    rpFleksibel(bulat(r.hargaPerSatuan, 4)) +
    " / " +
    esc(r.satuan) +
    "</small>"
  );
}

function htmlAksi(r) {
  let h = "";
  if (r.adaFoto)
    h +=
      '<button type="button" class="btn-ikon" data-aksi="foto" data-id="' +
      esc(r.id) +
      '" title="Lihat foto bukti" aria-label="Lihat foto bukti ' +
      esc(r.bahanNama) +
      '"><i class="fa-solid fa-image"></i></button>';
  if (adalahOwner && !r.batal)
    h +=
      '<button type="button" class="btn-ikon bahaya" data-aksi="batal" data-id="' +
      esc(r.id) +
      '" title="Batalkan catatan waste" aria-label="Batalkan waste ' +
      esc(r.bahanNama) +
      '"><i class="fa-solid fa-rotate-left"></i></button>';
  return h ? '<div class="aksi-baris">' + h + "</div>" : "";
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
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-trash-can"></i></div>' +
      "<h3>Belum ada catatan waste</h3>" +
      "<p>" +
      (ada
        ? "Catat bahan yang tumpah, rusak, atau kedaluwarsa. Stok berkurang otomatis dan kerugiannya dihitung."
        : "Waste butuh bahan baku yang sudah terdaftar. Tambahkan bahan baku dulu, lalu kembali ke sini.") +
      "</p>" +
      '<div class="aksi">' +
      (ada
        ? '<button type="button" class="btn-utama" data-aksi="tambah"><i class="fa-solid fa-plus"></i> Catat Waste</button>'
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
      "<h3>Tidak ada catatan yang cocok</h3><p>Coba ubah kata kunci, penyebab, bahan, atau periode di atas.</p></div>";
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
        '<td class="kanan"><strong class="minus">&minus;' +
        esc(teksJumlah(r.jumlahInput, r.satuanInput)) +
        "</strong>" +
        (r.satuanInput !== r.satuan
          ? "<small>" + esc(teksJumlah(r.jumlah, r.satuan)) + "</small>"
          : "") +
        "</td>" +
        '<td class="sel-dua">' +
        htmlKeterangan(r) +
        "</td>" +
        '<td class="kanan sel-dua">' +
        htmlKerugian(r) +
        "</td>" +
        '<td class="kanan">' +
        htmlStok(r) +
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
        '<span class="plus minus-pil">&minus;' +
        esc(teksJumlah(r.jumlahInput, r.satuanInput)) +
        "</span></div>" +
        '<div class="kartu-beli-grid">' +
        '<div><span>Kerugian</span><strong class="rugi">' +
        (r.hargaPerSatuan === 0 ? "Rp 0" : rpFleksibel(bulat(r.kerugian, 2))) +
        "</strong></div>" +
        "<div><span>Stok</span><strong>" +
        htmlStok(r) +
        "</strong></div></div>" +
        '<p class="kartu-beli-ket">' +
        htmlPenyebab(r) +
        (r.keterangan ? " " + esc(r.keterangan) : "") +
        (r.batal ? ' <span class="badge badge-danger">Dibatalkan</span>' : "") +
        "</p>" +
        (r.oleh
          ? '<p class="kartu-beli-ket redup">Dicatat oleh ' +
            esc(r.oleh) +
            "</p>"
          : "") +
        htmlAksi(r) +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus"><table class="tabel tabel-beli tabel-waste"><thead><tr>' +
    "<th>Tanggal</th><th>Bahan</th><th class='kanan'>Jumlah</th><th>Penyebab</th><th class='kanan'>Kerugian</th><th class='kanan'>Stok</th><th>Dicatat oleh</th><th class='kanan'>Aksi</th>" +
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
    " catatan waste yang dimuat.";
}

function renderSemua() {
  const siap = bahanMuat && riwayatMuat && !galatMuat;
  if (siap) {
    renderRingkasan();
    renderAnalisis();
    renderOpsiFilter();
  } else {
    $("ringkasan").innerHTML = "";
    hancurkanGrafik();
    $("panelAnalisis").hidden = true;
    $("catatanRingkasan").hidden = true;
  }
  renderDaftar();
}

// ============================================================
// FORM CATAT WASTE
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
  ["bahan", "jumlah", "kategori", "keterangan", "tanggal", "foto"].forEach(
    (k) => setGalat(k, ""),
  );
}

function htmlOpsiBahan() {
  const daftar = bahanSemua.filter((b) => b.aktif).sort(bandingNama);
  return (
    '<option value="">Pilih bahan baku...</option>' +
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

function renderKategoriForm() {
  $("gridKategori").innerHTML = KATEGORI.map(function (k) {
    const aktif = k.kode === kategoriDipilih;
    return (
      '<button type="button" class="kat-pilih' +
      (aktif ? " aktif" : "") +
      '" role="radio" aria-checked="' +
      aktif +
      '" data-kat="' +
      k.kode +
      '" style="--w:' +
      k.warna +
      '"><i class="fa-solid ' +
      k.ikon +
      '"></i><span>' +
      esc(k.label) +
      (k.en ? "<small>" + esc(k.en) + "</small>" : "") +
      "</span></button>"
    );
  }).join("");
  $("tandaKet").innerHTML =
    kategoriDipilih === "other"
      ? "<b>*</b>"
      : '<span class="redup">(opsional)</span>';
}

function bahanTerpilih() {
  return petaBahan.get($("fBahan").value) || null;
}

// Satuan input mengikuti bahan yang dipilih
function isiSatuanForm() {
  const bahan = bahanTerpilih();
  const sel = $("fSatuan");
  if (!bahan) {
    sel.innerHTML = '<option value="">–</option>';
    sel.disabled = true;
    return;
  }
  const lama = sel.value;
  const opsi = opsiSatuan(bahan);
  const kode = opsi.some((o) => o.kode === lama) ? lama : opsi[0].kode;
  sel.innerHTML = opsi
    .map(
      (o) =>
        '<option value="' +
        o.kode +
        '"' +
        (o.kode === kode ? " selected" : "") +
        ">" +
        esc(o.label) +
        "</option>",
    )
    .join("");
  sel.disabled = opsi.length < 2;
}

// Jumlah yang diketik -> satuan dasar (atau 0 kalau belum valid)
function jumlahDasarForm() {
  const bahan = bahanTerpilih();
  const jumlah = parseFloat($("fJumlah").value);
  if (!bahan || !(jumlah > 0)) return 0;
  return bulat(jumlah * faktorSatuan(bahan, $("fSatuan").value), 6);
}

function perbaruiKerugian() {
  const bahan = bahanTerpilih();
  $("fStok").value = bahan ? qty(bahan.currentStock, bahan.satuan) : "–";
  const kotak = $("kotakKerugian");

  if (!bahan) {
    kotak.innerHTML =
      '<p class="bantuan-rugi">Pilih bahan dan isi jumlah. Kerugian dihitung otomatis dari harga bahan di Bahan Baku.</p>';
    return;
  }

  const dasar = jumlahDasarForm();
  const harga = bahan.hargaPerSatuan;
  const rugi = bulat(dasar * harga, 2);
  let html =
    '<div class="rugi-baris"><span>Harga modal per ' +
    esc(bahan.satuan) +
    "</span><strong>" +
    (harga > 0 ? rpFleksibel(bulat(harga, 4)) : "belum diisi") +
    "</strong></div>" +
    '<div class="rugi-baris"><span>Jumlah waste</span><strong>' +
    (dasar > 0 ? esc(qty(dasar, bahan.satuan)) : "–") +
    "</strong></div>" +
    '<div class="rugi-baris total"><span>Estimasi kerugian</span><strong>' +
    (dasar > 0 ? rpFleksibel(rugi) : "Rp 0") +
    "</strong></div>";

  if (dasar > 0) {
    const sisa = bulat(bahan.currentStock - dasar, 6);
    html +=
      '<p class="bantuan-rugi">Stok ' +
      esc(bahan.nama) +
      ": " +
      esc(qty(bahan.currentStock, bahan.satuan)) +
      " &rarr; <strong>" +
      (sisa >= 0
        ? esc(qty(sisa, bahan.satuan))
        : '<span class="rugi">kurang dari 0</span>') +
      "</strong>.</p>";
  }
  if (harga === 0) {
    html +=
      '<p class="peringatan-rugi"><i class="fa-solid fa-triangle-exclamation"></i> Harga bahan ini belum diisi di Bahan Baku, jadi kerugian tercatat Rp 0. Isi harga bahan dulu supaya kerugiannya akurat.</p>';
  }
  kotak.innerHTML = html;
}

function aturFotoPratinjau() {
  $("fotoPratinjau").hidden = !fotoData;
  if (fotoData) $("fotoImg").src = fotoData;
  else $("fotoImg").removeAttribute("src");
}

function resetIsiForm() {
  bersihkanGalat();
  $("formWaste").reset();
  $("fBahan").innerHTML = htmlOpsiBahan();
  $("fTanggal").value = teksHariIni();
  $("fTanggal").max = teksHariIni();
  $("fOleh").value = namaPengguna;
  kategoriDipilih = "";
  fotoData = null;
  aturFotoPratinjau();
  renderKategoriForm();
  isiSatuanForm();
  perbaruiKerugian();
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
  resetIsiForm();
  if (bahanIdAwal && petaBahan.has(bahanIdAwal)) {
    $("fBahan").value = bahanIdAwal;
    isiSatuanForm();
    perbaruiKerugian();
  }
  $("dlgWaste").showModal();
}

// ---------- Foto bukti ----------

function bacaFile(file) {
  return new Promise(function (ok, gagal) {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => gagal(new Error("baca-gagal"));
    r.readAsDataURL(file);
  });
}

function muatGambar(src) {
  return new Promise(function (ok, gagal) {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => gagal(new Error("gambar-rusak"));
    img.src = src;
  });
}

// Kecilkan foto: sisi terpanjang <= 800 px, JPEG. Kualitas diturunkan
// bertahap sampai ukurannya aman untuk disimpan.
async function kecilkanFoto(file) {
  const img = await muatGambar(await bacaFile(file));
  const skala = Math.min(
    1,
    FOTO_SISI_MAKS / Math.max(img.naturalWidth, img.naturalHeight),
  );
  const lebar = Math.max(1, Math.round(img.naturalWidth * skala));
  const tinggi = Math.max(1, Math.round(img.naturalHeight * skala));
  const kanvas = document.createElement("canvas");
  kanvas.width = lebar;
  kanvas.height = tinggi;
  const ctx = kanvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, lebar, tinggi);
  ctx.drawImage(img, 0, 0, lebar, tinggi);

  let kualitas = 0.7;
  let hasil = kanvas.toDataURL("image/jpeg", kualitas);
  while (hasil.length > FOTO_KARAKTER_MAKS && kualitas > 0.3) {
    kualitas -= 0.1;
    hasil = kanvas.toDataURL("image/jpeg", kualitas);
  }
  if (hasil.length > FOTO_KARAKTER_MAKS) throw new Error("foto-besar");
  return hasil;
}

async function pilihFoto(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  setGalat("foto", "");
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    setGalat("foto", "File harus berupa gambar.");
    return;
  }
  if (file.size > FOTO_UKURAN_ASLI_MAKS) {
    setGalat("foto", "Foto terlalu besar (maksimal 15 MB).");
    return;
  }
  try {
    fotoData = await kecilkanFoto(file);
    aturFotoPratinjau();
  } catch (err) {
    console.error("Gagal memproses foto:", err);
    fotoData = null;
    aturFotoPratinjau();
    setGalat("foto", "Foto tidak bisa diproses. Coba foto lain.");
  }
}

// ---------- Validasi & simpan ----------

function validasiForm() {
  bersihkanGalat();
  let ok = true;

  const bahan = bahanTerpilih();
  if (!bahan) {
    setGalat("bahan", "Pilih bahan baku yang terbuang.");
    ok = false;
  } else if (!bahan.aktif) {
    setGalat("bahan", bahan.nama + " sudah nonaktif.");
    ok = false;
  }

  let dasar = 0;
  const jumlah = parseFloat($("fJumlah").value);
  if (!(jumlah > 0)) {
    setGalat("jumlah", "Isi jumlah waste, harus lebih dari 0.");
    ok = false;
  } else if (bahan) {
    dasar = bulat(jumlah * faktorSatuan(bahan, $("fSatuan").value), 6);
    if (dasar > bahan.currentStock + 1e-9) {
      setGalat(
        "jumlah",
        "Jumlah melebihi stok yang ada (" +
          qty(bahan.currentStock, bahan.satuan) +
          "). Periksa angka dan satuannya.",
      );
      ok = false;
    }
  }

  if (!kategoriDipilih) {
    setGalat("kategori", "Pilih penyebab waste.");
    ok = false;
  }

  const keterangan = $("fKeterangan").value.trim();
  if (keterangan.length > MAKS_KETERANGAN) {
    setGalat(
      "keterangan",
      "Keterangan maksimal " + MAKS_KETERANGAN + " karakter.",
    );
    ok = false;
  } else if (kategoriDipilih === "other" && keterangan.length < 3) {
    setGalat(
      "keterangan",
      'Jelaskan kejadiannya, karena penyebabnya "Lainnya".',
    );
    ok = false;
  }

  const tanggal = $("fTanggal").value;
  if (!tanggal) {
    setGalat("tanggal", "Isi tanggal kejadian.");
    ok = false;
  } else if (tanggal > teksHariIni()) {
    setGalat("tanggal", "Tanggal kejadian tidak boleh di masa depan.");
    ok = false;
  }

  if (!ok) {
    const pertama = document.querySelector("#dlgWaste .ada-galat");
    if (pertama) pertama.scrollIntoView({ block: "center" });
    return null;
  }
  return {
    bahan: bahan,
    dasar: dasar,
    jumlahInput: bulat(jumlah, 6),
    satuanInput: $("fSatuan").value,
    kategori: kategoriDipilih,
    keterangan: keterangan,
    tanggal: tanggal,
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
    const refBahan = doc(koleksiBahan, data.bahan.id);
    const refWaste = doc(koleksiWaste);
    let hasil = null;

    await runTransaction(db, async function (tx) {
      // 1) Baca bahan dulu (aturan Firestore: baca sebelum tulis)
      const snap = await tx.get(refBahan);
      if (!snap.exists()) {
        const err = new Error("bahan-hilang");
        err.pesan = data.bahan.nama + " sudah dihapus dari Bahan Baku.";
        throw err;
      }
      const x = snap.data();
      if (x.aktif === false) {
        const err = new Error("bahan-nonaktif");
        err.pesan = data.bahan.nama + " sudah dinonaktifkan.";
        throw err;
      }

      // Stok & harga diambil dari server, bukan dari layar
      const sebelum = Number(x.currentStock) || 0;
      if (data.dasar > sebelum + 1e-9) {
        const err = new Error("stok-kurang");
        err.pesan =
          "Stok " +
          data.bahan.nama +
          " sekarang " +
          qty(sebelum, data.bahan.satuan) +
          ", lebih kecil dari jumlah waste. Periksa lagi jumlahnya.";
        throw err;
      }
      const sesudah = Math.max(bulat(sebelum - data.dasar, 6), 0);
      const harga = Number(x.hargaPerSatuan) || 0;
      const kerugian = bulat(data.dasar * harga, 2);

      // 2) Tulis: stok bahan berkurang + catatan waste (+ foto)
      tx.update(refBahan, {
        currentStock: sesudah,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
      tx.set(refWaste, {
        tanggal: tanggal,
        bahanId: data.bahan.id,
        bahanNama: data.bahan.nama,
        satuan: data.bahan.satuan,
        jumlah: data.dasar,
        jumlahInput: data.jumlahInput,
        satuanInput: data.satuanInput,
        kategori: data.kategori,
        keterangan: data.keterangan,
        hargaPerSatuan: harga,
        kerugian: kerugian,
        stokSebelum: sebelum,
        stokSesudah: sesudah,
        adaFoto: !!fotoData,
        batal: false,
        createdAt: serverTimestamp(),
        createdBy: uid,
        createdByNama: namaPengguna,
      });
      if (fotoData) {
        tx.set(doc(refWaste, "foto", "utama"), {
          data: fotoData,
          createdAt: serverTimestamp(),
          createdBy: uid,
        });
      }
      hasil = { kerugian: kerugian, harga: harga };
    });

    $("dlgWaste").close();
    tampilkanToast(
      "Waste tercatat, stok berkurang" +
        (hasil && hasil.harga > 0
          ? " dan kerugian " + rpFleksibel(hasil.kerugian) + "."
          : ". Harga bahan belum diisi, jadi kerugian Rp 0."),
    );
  } catch (err) {
    console.error("Gagal menyimpan waste:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// FOTO BUKTI (lihat)
// ============================================================

async function lihatFoto(r) {
  const isi = $("isiFoto");
  $("judulFoto").textContent = "Foto bukti · " + r.bahanNama;
  isi.innerHTML =
    '<p class="redup"><i class="fa-solid fa-spinner fa-spin"></i> Memuat foto...</p>';
  $("dlgFoto").showModal();
  try {
    const snap = await getDoc(doc(koleksiWaste, r.id, "foto", "utama"));
    const src = snap.exists() ? String(snap.data().data || "") : "";
    if (!src.startsWith("data:image/")) {
      isi.innerHTML = '<p class="redup">Foto tidak ditemukan.</p>';
      return;
    }
    isi.innerHTML = '<img alt="Foto bukti waste ' + esc(r.bahanNama) + '" />';
    isi.querySelector("img").src = src;
  } catch (err) {
    console.error("Gagal memuat foto:", err);
    isi.innerHTML = '<p class="redup">Foto belum bisa dimuat. Coba lagi.</p>';
  }
}

// ============================================================
// BATALKAN WASTE (owner)
// ============================================================

function bukaBatal(r) {
  entriBatal = r;
  const bahan = petaBahan.get(r.bahanId);
  $("teksBatal").innerHTML =
    "Catatan waste <strong>" +
    esc(r.bahanNama) +
    "</strong> sebanyak <strong>" +
    esc(teksJumlah(r.jumlah, r.satuan)) +
    "</strong> akan dibatalkan dan stok dikembalikan sebesar jumlah itu." +
    (bahan
      ? " Stok sekarang " +
        esc(qty(bahan.currentStock, bahan.satuan)) +
        ", setelah dibatalkan menjadi " +
        esc(qty(bahan.currentStock + r.jumlah, bahan.satuan)) +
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
      const refWaste = doc(koleksiWaste, r.id);
      const refBahan = doc(koleksiBahan, r.bahanId);
      const sWaste = await tx.get(refWaste);
      const sBahan = await tx.get(refBahan);

      if (!sWaste.exists()) {
        const e = new Error("hilang");
        e.pesan = "Catatan waste tidak ditemukan.";
        throw e;
      }
      if (sWaste.data().batal === true) {
        const e = new Error("sudah");
        e.pesan = "Catatan waste ini sudah dibatalkan sebelumnya.";
        throw e;
      }
      if (!sBahan.exists()) {
        const e = new Error("bahan-hilang");
        e.pesan =
          "Bahan ini sudah dihapus dari Bahan Baku, jadi stoknya tidak bisa dikembalikan.";
        throw e;
      }
      const jumlah = Number(sWaste.data().jumlah) || 0;
      const stokNow = Number(sBahan.data().currentStock) || 0;
      tx.update(refBahan, {
        currentStock: bulat(stokNow + jumlah, 6),
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
      tx.update(refWaste, {
        batal: true,
        batalAt: serverTimestamp(),
        batalOleh: uid,
        batalAlasan: alasan,
      });
    });
    $("dlgBatal").close();
    tampilkanToast("Catatan waste dibatalkan, stok sudah dikembalikan.");
  } catch (err) {
    console.error("Gagal membatalkan waste:", err);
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
    query(koleksiWaste, orderBy("tanggal", "desc"), limit(batasMuat)),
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
  renderShell({ aktif: "waste", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  namaPengguna =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email ||
    "";
  koleksiBahan = collection(db, "shops", shopId, "ingredients");
  koleksiWaste = collection(db, "shops", shopId, "waste");

  renderSemua();

  // Bahan baku (realtime): pilihan bahan + stok & harga terbaru
  onSnapshot(
    koleksiBahan,
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = new Map(bahanSemua.map((b) => [b.id, b]));
      bahanMuat = true;
      renderSemua();
      // Form yang sedang terbuka ikut segar tanpa menghapus isian
      if ($("dlgWaste").open) {
        const dipilih = $("fBahan").value;
        $("fBahan").innerHTML = htmlOpsiBahan();
        $("fBahan").value = petaBahan.has(dipilih) ? dipilih : "";
        isiSatuanForm();
        perbaruiKerugian();
      }
    },
    galatSnapshot,
  );

  langgananRiwayat();

  // ---------- Toolbar ----------
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderDaftar();
  });
  $("filterKategori").addEventListener("change", function () {
    filter.kategori = this.value;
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

  $("toggleTren").addEventListener("click", function (e) {
    const btn = e.target.closest("button[data-hari]");
    if (!btn) return;
    rentangTren = Number(btn.getAttribute("data-hari")) || 7;
    this.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("aktif", b === btn),
    );
    renderSemua();
  });

  // Klik di daftar
  $("areaDaftar").addEventListener("click", function (e) {
    const tombol = e.target.closest("[data-aksi]");
    if (!tombol) return;
    const aksi = tombol.getAttribute("data-aksi");
    if (aksi === "tambah") return bukaForm("");
    const r = riwayat.find((x) => x.id === tombol.getAttribute("data-id"));
    if (!r) return;
    if (aksi === "foto") lihatFoto(r);
    if (aksi === "batal" && adalahOwner) bukaBatal(r);
  });

  // ---------- Form ----------
  $("formWaste").addEventListener("submit", simpanForm);
  $("btnTutupForm").addEventListener("click", () => $("dlgWaste").close());
  $("btnReset").addEventListener("click", resetIsiForm);

  $("fBahan").addEventListener("change", function () {
    $("fSatuan").innerHTML = "";
    isiSatuanForm();
    setGalat("bahan", "");
    perbaruiKerugian();
  });
  $("fJumlah").addEventListener("input", perbaruiKerugian);
  $("fSatuan").addEventListener("change", perbaruiKerugian);

  $("gridKategori").addEventListener("click", function (e) {
    const t = e.target.closest("[data-kat]");
    if (!t) return;
    kategoriDipilih = t.getAttribute("data-kat");
    setGalat("kategori", "");
    renderKategoriForm();
  });

  $("fFoto").addEventListener("change", pilihFoto);
  $("btnHapusFoto").addEventListener("click", function () {
    fotoData = null;
    aturFotoPratinjau();
  });

  // ---------- Foto ----------
  $("btnTutupFoto").addEventListener("click", () => $("dlgFoto").close());

  // ---------- Batalkan ----------
  $("btnBatalTutup").addEventListener("click", () => $("dlgBatal").close());
  $("btnBatalYa").addEventListener("click", prosesBatal);
  $("dlgBatal").addEventListener("close", function () {
    entriBatal = null;
  });
});
