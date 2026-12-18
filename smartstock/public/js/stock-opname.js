// stock-opname.js
// ============================================================
// Halaman Stock Opname (PHASE 9): mencocokkan stok di SmartStock
// dengan stok fisik di cafe, mencatat selisih dan penyebabnya, lalu
// menyesuaikan stok sistem.
//
// Alur sesi (status):
//   draft        -> sesi dibuat, snapshot stok sistem tersimpan
//   pemeriksaan  -> stok fisik sedang diisi (otomatis saat progres disimpan)
//   menunggu     -> semua stok fisik terisi, owner mereview + memilih penyebab
//   selesai      -> disetujui: stok bahan disesuaikan, sesi dikunci
//   batal        -> dibatalkan: stok tidak berubah, sesi dikunci
//
// Data di Firestore:
//
//   shops/{shopId}/opnames/{id}          <- 1 dokumen = 1 sesi
//     tanggal            <- tanggal pemeriksaan
//     pemeriksa, catatan
//     lingkup            <- "semua" | "kategori"
//     kategoriDipilih    <- [..] (kalau lingkup = kategori)
//     status             <- lihat di atas
//     items              <- baris pemeriksaan (maks 300):
//        bahanId, nama, kategori, satuan
//        stokSistem      <- snapshot saat sesi dibuat (SATUAN DASAR)
//        hargaPerSatuan  <- harga bahan saat sesi dibuat (untuk nilai Rp)
//        fisik           <- stok fisik (SATUAN DASAR) atau null
//        fisikInput, satuanInput  <- apa yang diketik (mis. 4,8 kg)
//        alasan, keterangan       <- penyebab selisih
//        penyesuaian     <- diisi saat disetujui: { stokSebelum,
//                           stokSesudah, berubahSejakSnapshot, dijepit }
//     jumlahBahan, jumlahTerisi, jumlahSelisih,
//     nilaiKurang, nilaiLebih, nilaiBersih      <- ringkasan
//     createdAt, createdBy, createdByNama, updatedAt, updatedBy,
//     selesaiAt, selesaiOleh, selesaiOlehNama, batalAt
//
// Aturan penting:
// - Selisih = stok fisik - stok sistem. Selisih opname BUKAN otomatis
//   waste: tidak ditulis ke koleksi waste; penyebabnya dicatat di sesi.
// - Stok bahan HANYA berubah saat sesi disetujui, dalam SATU transaksi
//   (runTransaction) bersama penguncian sesi. Kalau salah satu gagal,
//   semuanya batal; menyetujui dua kali tidak mungkin (status dicek di
//   dalam transaksi).
// - Yang diterapkan ke stok terbaru adalah SELISIH, bukan angka fisik
//   mentah: stok baru = stok sekarang + (fisik - stok sistem snapshot).
//   Jadi pembelian/pemakaian/waste yang dicatat selagi kru menghitung
//   tidak tertimpa. Tanpa pergerakan stok, hasilnya = stok fisik persis.
// - Hanya satu sesi terbuka pada satu waktu.
// - Sesi tidak dihapus. Yang salah dibatalkan. Sesi selesai/batal dikunci
//   oleh Firestore Rules.
// - Hanya owner yang membuat/mengisi/menyetujui sesi. Staff hanya melihat.
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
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
import {
  STATUS,
  STATUS_TERBUKA,
  ALASAN,
  PETA_ALASAN,
  hitungSelisih,
  persenSelisih,
  nilaiSelisih,
  jenisSelisih,
  ringkasSesi,
  itemBelumDiisi,
  itemAlasanKurang,
  hitungPenyesuaian,
  ringkasPeriode,
} from "./core/opname.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];

// Satuan yang boleh diketik untuk tiap satuan dasar bahan
const OPSI_SATUAN = {
  g: [
    { kode: "g", faktor: 1 },
    { kode: "kg", faktor: 1000 },
  ],
  ml: [
    { kode: "ml", faktor: 1 },
    { kode: "L", faktor: 1000 },
  ],
  pcs: [{ kode: "pcs", faktor: 1 }],
};

const MAKS_ITEM = 300; // sama dengan batas di Firestore Rules
const MAKS_ANGKA = 1000000000;
const UKURAN_MUAT = 100;

// ============================================================
// STATE
// ============================================================

let bahanSemua = [];
let petaBahan = new Map();
let sesiSemua = [];
let bahanMuat = false;
let sesiMuat = false;
let galatMuat = null;

let uid = null;
let shopId = null;
let namaPengguna = "";
let adalahOwner = false;
let koleksiBahan = null;
let koleksiOpname = null;

const filter = { q: "", status: "", periode: "semua" };

// Ruang kerja sesi (salinan yang sedang diedit)
let kerja = null; // { id, status, meta..., items: [...] }
let kotor = false; // ada perubahan yang belum disimpan
let sedangMenyimpan = false;
const filterSesi = { q: "", tampil: "semua" };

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

function bandingNama(a, b) {
  return a.nama.localeCompare(b.nama, "id", { sensitivity: "base" });
}

// "2026-11-16" untuk hari ini (zona waktu perangkat)
function teksHariIni() {
  const d = new Date();
  const dua = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

// Tanggal pemeriksaan -> Date. Hari ini = jam sekarang, selain itu jam 12
function tanggalDariInput(teks) {
  if (teks === teksHariIni()) return new Date();
  const p = teks.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
}

function awalBulanIni() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function opsiSatuan(satuan) {
  return OPSI_SATUAN[satuan] || OPSI_SATUAN.g;
}

function faktorSatuan(satuan, kode) {
  const o = opsiSatuan(satuan).find((x) => x.kode === kode);
  return o ? o.faktor : 1;
}

function tglDari(ts) {
  return ts && typeof ts.toDate === "function" ? ts.toDate() : null;
}

// +100 g / -1,5 kg / 0 g
function teksSelisih(s, satuan) {
  if (s === 0) return "0 " + satuan;
  return (s > 0 ? "+" : "-") + qty(Math.abs(s), satuan);
}

// +Rp 1.000 / -Rp 50.000 / Rp 0
function rpBertanda(n) {
  if (n === 0) return "Rp 0";
  return (n > 0 ? "+" : "-") + rp(Math.abs(n));
}

function kelasNilai(n) {
  if (n === 0) return "nilai-nol";
  return n < 0 ? "nilai-kurang" : "nilai-lebih";
}

function pesanGalatFirebase(err) {
  if (err && err.code === "permission-denied") {
    return "Tidak bisa menyimpan. Hanya owner yang boleh mengatur sesi opname, atau sesi ini sudah dikunci. Muat ulang halaman lalu coba lagi.";
  }
  if (err && err.code === "unavailable") {
    return "Koneksi bermasalah. Cek internet lalu coba lagi.";
  }
  if (err && err.code === "failed-precondition") {
    return "Data sedang berubah di tempat lain. Muat ulang halaman lalu coba lagi.";
  }
  return "Gagal menyimpan. Coba lagi sebentar lagi.";
}

function galatPesan(pesan) {
  const err = new Error("pesan");
  err.pesan = pesan;
  return err;
}

// ============================================================
// BACA DATA
// ============================================================

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    kategori: String(x.kategori || "Lainnya"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    currentStock: Number(x.currentStock) || 0,
    hargaPerSatuan: Number(x.hargaPerSatuan) || 0,
    aktif: x.aktif !== false,
  };
}

function normalItem(x) {
  const satuan = SATUAN_VALID.includes(x && x.satuan) ? x.satuan : "g";
  const p = x && x.penyesuaian;
  return {
    bahanId: String((x && x.bahanId) || ""),
    nama: String((x && x.nama) || "(tanpa nama)"),
    kategori: String((x && x.kategori) || "Lainnya"),
    satuan: satuan,
    stokSistem: Number(x && x.stokSistem) || 0,
    hargaPerSatuan: Number(x && x.hargaPerSatuan) || 0,
    fisik: x && x.fisik != null ? Number(x.fisik) : null,
    fisikInput: x && x.fisikInput != null ? Number(x.fisikInput) : null,
    satuanInput: String((x && x.satuanInput) || satuan),
    alasan: String((x && x.alasan) || ""),
    keterangan: String((x && x.keterangan) || ""),
    penyesuaian:
      p && typeof p === "object"
        ? {
            stokSebelum: p.stokSebelum != null ? Number(p.stokSebelum) : null,
            stokSesudah: p.stokSesudah != null ? Number(p.stokSesudah) : null,
            berubahSejakSnapshot: Number(p.berubahSejakSnapshot) || 0,
            dijepit: p.dijepit === true,
            dilewati: p.dilewati ? String(p.dilewati) : "",
          }
        : null,
  };
}

function normalSesi(id, x) {
  return {
    id: id,
    tanggal: tglDari(x.tanggal),
    pemeriksa: String(x.pemeriksa || ""),
    catatan: String(x.catatan || ""),
    lingkup: x.lingkup === "kategori" ? "kategori" : "semua",
    kategoriDipilih: Array.isArray(x.kategoriDipilih)
      ? x.kategoriDipilih.map(String)
      : [],
    status: STATUS[x.status] ? x.status : "draft",
    items: Array.isArray(x.items) ? x.items.map(normalItem) : [],
    oleh: String(x.createdByNama || ""),
    snapshotAt: tglDari(x.snapshotAt) || tglDari(x.createdAt),
    selesaiAt: tglDari(x.selesaiAt),
    selesaiOlehNama: String(x.selesaiOlehNama || ""),
  };
}

function bacaSesi(d) {
  return normalSesi(d.id, d.data());
}

// Salinan kerja: tambah teks isian (yang diketik) untuk input stok fisik
function salinKerja(sesi) {
  return Object.assign({}, sesi, {
    items: sesi.items.map(function (it) {
      return Object.assign({}, it, {
        teks: it.fisikInput != null ? String(it.fisikInput) : "",
        salah: false,
      });
    }),
  });
}

// Bentuk yang disimpan ke Firestore (tanpa field bantu layar)
function itemUntukSimpan(it) {
  const teksAngka = it.teks !== undefined ? it.teks : null;
  const input =
    teksAngka !== null
      ? teksAngka.trim() === "" || isNaN(parseFloat(teksAngka))
        ? null
        : parseFloat(teksAngka)
      : it.fisikInput;
  return {
    bahanId: it.bahanId,
    nama: it.nama,
    kategori: it.kategori,
    satuan: it.satuan,
    stokSistem: it.stokSistem,
    hargaPerSatuan: it.hargaPerSatuan,
    fisik: it.fisik === undefined ? null : it.fisik,
    fisikInput: input,
    satuanInput: it.satuanInput || it.satuan,
    alasan: it.alasan || "",
    keterangan: it.keterangan || "",
    penyesuaian: it.penyesuaian
      ? {
          stokSebelum: it.penyesuaian.stokSebelum,
          stokSesudah: it.penyesuaian.stokSesudah,
          berubahSejakSnapshot: it.penyesuaian.berubahSejakSnapshot,
          dijepit: it.penyesuaian.dijepit === true,
          dilewati: it.penyesuaian.dilewati || "",
        }
      : null,
  };
}

function sesiTerbuka() {
  return sesiSemua.find((s) => STATUS_TERBUKA.includes(s.status)) || null;
}

// ============================================================
// RINGKASAN (A) + PANEL SESI BERJALAN
// ============================================================

function renderRingkasan() {
  const awal = awalBulanIni();
  const selesaiBulanIni = sesiSemua.filter(
    (s) => s.status === "selesai" && s.tanggal && s.tanggal >= awal,
  );
  const r = ringkasPeriode(
    selesaiBulanIni.map(function (s) {
      const x = ringkasSesi(s.items);
      return {
        jumlahBahan: x.jumlah,
        jumlahSelisih: x.berselisih,
        nilaiBersih: x.nilaiBersih,
      };
    }),
  );

  const kartu = [
    {
      ikon: "fa-clipboard-check",
      kelas: "",
      label: "Total sesi bulan ini",
      nilai: r.sesi + " sesi",
    },
    {
      ikon: "fa-list-check",
      kelas: "",
      label: "Bahan diperiksa",
      nilai: r.diperiksa + " bahan",
    },
    {
      ikon: "fa-triangle-exclamation",
      kelas: r.berselisih > 0 ? "warn" : "",
      label: "Bahan berselisih",
      nilai: r.berselisih + " bahan",
    },
    {
      ikon: "fa-scale-unbalanced",
      kelas: r.nilaiBersih < 0 ? "danger" : "",
      label: "Nilai selisih bersih",
      nilai: rpBertanda(r.nilaiBersih),
    },
  ];
  $("ringkasan").innerHTML = kartu
    .map(
      (k) =>
        '<article class="kartu-dash ringkas"><div class="ringkas-ikon ' +
        k.kelas +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div><div><p class="ringkas-label">' +
        k.label +
        '</p><p class="ringkas-nilai">' +
        esc(k.nilai) +
        "</p></div></article>",
    )
    .join("");
}

// ============================================================
// GRAFIK (Chart.js)
// Hanya memakai sesi berstatus Selesai, karena sesi lain angkanya
// belum final. Tiga grafik: tren selisih, penyebab selisih, dan bahan
// yang paling sering berselisih.
// ============================================================

let daftarGrafik = [];
let jumlahSesiGrafik = 5;
let tandaGrafik = "";

const WARNA_ALASAN = {
  usage_unrecorded: "#4f7cac",
  waste_unrecorded: "#c0392b",
  measurement_error: "#e9a23b",
  purchase_error: "#8e6bbf",
  recipe_error: "#a4553d",
  unknown: "#8a9a92",
  other: "#74c69d",
  "": "#c9d0cb",
};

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
  tandaGrafik = "";
}

function gambar(idCanvas, konfigurasi) {
  const el = $(idCanvas);
  if (!el || typeof Chart === "undefined") return;
  daftarGrafik.push(new Chart(el, konfigurasi));
}

// 1.500.000 -> "1,5jt", 25.000 -> "25rb" (tanpa tanda)
function rpRingkas(n) {
  const a = Math.abs(n);
  const tanda = n < 0 ? "-" : "";
  if (a >= 1e6)
    return tanda + "Rp " + num(a / 1e6, a % 1e6 === 0 ? 0 : 1) + "jt";
  if (a >= 1e3)
    return tanda + "Rp " + num(a / 1e3, a % 1e3 === 0 ? 0 : 1) + "rb";
  return tanda + "Rp " + num(a, 0);
}

function potongNama(teks, maks) {
  return teks.length > maks ? teks.slice(0, maks - 1) + "…" : teks;
}

// N sesi selesai terbaru, diurutkan dari yang paling lama ke terbaru
function sesiUntukGrafik(n) {
  return sesiSemua
    .filter((s) => s.status === "selesai" && s.tanggal)
    .sort((a, b) => a.tanggal - b.tanggal)
    .slice(-n);
}

function renderGrafik() {
  const sesi = sesiUntukGrafik(jumlahSesiGrafik);
  const panel = $("panelGrafik");
  if (!sesi.length || typeof Chart === "undefined") {
    hancurkanGrafik();
    panel.hidden = true;
    return;
  }
  const tema = document.documentElement.getAttribute("data-tema") || "";
  const tanda =
    jumlahSesiGrafik +
    "|" +
    tema +
    "|" +
    sesi.map((s) => s.id + ":" + s.items.length).join(",");
  if (tanda === tandaGrafik && !panel.hidden) return; // tidak ada yang berubah
  hancurkanGrafik();
  tandaGrafik = tanda;
  panel.hidden = false;
  aturDefaultGrafik();

  const ringkas = sesi.map((s) => ringkasSesi(s.items));
  renderTrenSelisih(sesi, ringkas);
  renderAlasanSelisih(sesi);
  renderBahanSelisih(sesi);
}

function renderTrenSelisih(sesi, ringkas) {
  const label = sesi.map(
    (s) => s.tanggal.getDate() + "/" + (s.tanggal.getMonth() + 1),
  );
  const akurasi = ringkas.map((r) =>
    r.terisi > 0 ? bulat(((r.terisi - r.berselisih) / r.terisi) * 100, 1) : 0,
  );
  const totalKurang = ringkas.reduce((s, r) => s + r.nilaiKurang, 0);
  const totalLebih = ringkas.reduce((s, r) => s + r.nilaiLebih, 0);

  $("opSubTren").textContent = "(" + sesi.length + " sesi terakhir)";
  $("opInfo").innerHTML =
    "<div><small>Akurasi stok rata-rata</small><strong>" +
    num(mean(akurasi), 1) +
    "%</strong></div>" +
    "<div><small>Total nilai kurang</small><strong>" +
    rpBertanda(totalKurang) +
    "</strong></div>" +
    "<div><small>Total nilai lebih</small><strong>" +
    rpBertanda(totalLebih) +
    "</strong></div>";

  gambar("grafikSelisih", {
    data: {
      labels: label,
      datasets: [
        {
          type: "bar",
          label: "Kurang",
          data: ringkas.map((r) => r.nilaiKurang),
          backgroundColor: "#c0392b",
          borderRadius: 4,
          maxBarThickness: 34,
          stack: "selisih",
          yAxisID: "y",
        },
        {
          type: "bar",
          label: "Lebih",
          data: ringkas.map((r) => r.nilaiLebih),
          backgroundColor: "#3b6fb0",
          borderRadius: 4,
          maxBarThickness: 34,
          stack: "selisih",
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Akurasi stok (%)",
          data: akurasi,
          borderColor: "#2f9e5b",
          backgroundColor: "#2f9e5b",
          borderWidth: 2.2,
          tension: 0.3,
          pointRadius: 3.5,
          yAxisID: "y1",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: { usePointStyle: true, boxWidth: 8 },
        },
        tooltip: {
          callbacks: {
            title: (c) => tanggalPanjang(sesi[c[0].dataIndex].tanggal),
            label: (c) =>
              " " +
              c.dataset.label +
              ": " +
              (c.dataset.yAxisID === "y1"
                ? num(c.parsed.y, 1) + "%"
                : rpBertanda(c.parsed.y)),
            afterBody: (c) =>
              " " +
              ringkas[c[0].dataIndex].berselisih +
              " dari " +
              ringkas[c[0].dataIndex].terisi +
              " bahan berselisih",
          },
        },
      },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: {
          stacked: true,
          ticks: { callback: (v) => rpRingkas(v) },
        },
        y1: {
          position: "right",
          min: 0,
          max: 100,
          grid: { drawOnChartArea: false },
          ticks: { callback: (v) => v + "%" },
        },
      },
    },
  });
}

function renderAlasanSelisih(sesi) {
  const peta = new Map();
  sesi.forEach(function (s) {
    s.items.forEach(function (it) {
      const sel = hitungSelisih(it);
      if (sel === null || sel === 0) return;
      const k = PETA_ALASAN.has(it.alasan) ? it.alasan : "";
      const e = peta.get(k) || { kode: k, kali: 0 };
      e.kali += 1;
      peta.set(k, e);
    });
  });
  const daftar = [...peta.values()].sort((a, b) => b.kali - a.kali);
  const total = daftar.reduce((s, d) => s + d.kali, 0);
  const namaDari = (d) =>
    d.kode ? PETA_ALASAN.get(d.kode).label : "Belum ada alasan";

  $("opSubAlasan").textContent = "(" + sesi.length + " sesi terakhir)";
  $("opDonatTengah").innerHTML = total
    ? "<small>Selisih</small><strong>" + total + " bahan</strong>"
    : "<small>Tidak ada selisih</small>";
  $("opLegenda").innerHTML = total
    ? daftar
        .map(
          (d) =>
            '<li><span class="titik" style="background:' +
            WARNA_ALASAN[d.kode] +
            '"></span><span class="nama">' +
            esc(namaDari(d)) +
            '</span><span class="nilai"><strong>' +
            d.kali +
            "x</strong><small>" +
            num((d.kali / total) * 100, 0) +
            "%</small></span></li>",
        )
        .join("")
    : '<li class="op-kosong">Semua bahan cocok. Tidak ada selisih.</li>';
  if (!total) return;

  gambar("grafikAlasan", {
    type: "doughnut",
    data: {
      labels: daftar.map(namaDari),
      datasets: [
        {
          data: daftar.map((d) => d.kali),
          backgroundColor: daftar.map((d) => WARNA_ALASAN[d.kode]),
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
            label: (c) => " " + c.label + ": " + c.parsed + " bahan",
          },
        },
      },
    },
  });
}

function renderBahanSelisih(sesi) {
  const peta = new Map();
  sesi.forEach(function (s) {
    s.items.forEach(function (it) {
      const sel = hitungSelisih(it);
      if (sel === null || sel === 0) return;
      const e = peta.get(it.bahanId) || {
        nama: it.nama,
        kali: 0,
        nilai: 0,
      };
      e.kali += 1;
      e.nilai += nilaiSelisih(it);
      peta.set(it.bahanId, e);
    });
  });
  const top = [...peta.values()]
    .sort((a, b) => b.kali - a.kali || Math.abs(b.nilai) - Math.abs(a.nilai))
    .slice(0, 5);
  $("opKosongBahan").hidden = top.length > 0;
  if (!top.length) return;

  gambar("grafikBahanSelisih", {
    type: "bar",
    data: {
      labels: top.map((d) => potongNama(d.nama, 16)),
      datasets: [
        {
          label: "Berselisih",
          data: top.map((d) => d.kali),
          backgroundColor: "#e9a23b",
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
            title: (c) => top[c[0].dataIndex].nama,
            label: (c) => " Berselisih di " + c.parsed.x + " sesi",
            afterLabel: (c) =>
              " Nilai bersih: " + rpBertanda(bulat(top[c.dataIndex].nilai, 2)),
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: { precision: 0, stepSize: 1 },
        },
        y: { grid: { display: false } },
      },
    },
  });
}

function renderPanelAktif() {
  const el = $("panelAktif");
  const s = sesiTerbuka();
  if (!s || galatMuat) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const r = ringkasSesi(s.items);
  const persen = r.jumlah ? Math.round((r.terisi / r.jumlah) * 100) : 0;
  el.hidden = false;
  el.innerHTML =
    '<div class="panel-aktif"><div class="panel-aktif-info">' +
    "<h2>Ada sesi yang belum selesai</h2>" +
    "<p>" +
    esc(s.tanggal ? tanggalPanjang(s.tanggal) : "–") +
    " · " +
    esc(s.pemeriksa) +
    ' · <span class="badge badge-' +
    STATUS[s.status].kelas +
    '">' +
    STATUS[s.status].teks +
    "</span></p>" +
    '<div class="progres" aria-label="Progres pengisian"><span style="width:' +
    persen +
    '%"></span></div>' +
    '<p style="margin-top:6px">' +
    r.terisi +
    " dari " +
    r.jumlah +
    " bahan sudah diisi stok fisiknya.</p></div>" +
    '<button type="button" class="btn-utama" data-aksi="buka" data-id="' +
    esc(s.id) +
    '"><i class="fa-solid fa-arrow-right"></i> ' +
    (adalahOwner ? "Lanjutkan" : "Lihat") +
    "</button></div>";
}

// ============================================================
// RIWAYAT (D)
// ============================================================

function sesiTerfilter() {
  const q = filter.q.trim().toLowerCase();
  let batas = null;
  if (filter.periode === "bulan") batas = awalBulanIni();
  if (filter.periode === "90") batas = new Date(Date.now() - 90 * 864e5);
  return sesiSemua.filter(function (s) {
    if (filter.status && s.status !== filter.status) return false;
    if (batas && (!s.tanggal || s.tanggal < batas)) return false;
    if (
      q &&
      !(
        s.pemeriksa.toLowerCase().includes(q) ||
        s.catatan.toLowerCase().includes(q)
      )
    )
      return false;
    return true;
  });
}

function htmlStatus(status) {
  const st = STATUS[status];
  return '<span class="badge badge-' + st.kelas + '">' + st.teks + "</span>";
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
  if (!bahanMuat || !sesiMuat) {
    area.innerHTML =
      '<div class="skeleton"><span></span><span></span><span></span><span></span></div>';
    $("infoJumlah").textContent = "";
    return;
  }
  if (sesiSemua.length === 0) {
    const bisaBuat = adalahOwner && bahanSemua.some((b) => b.aktif);
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-clipboard-check"></i></div>' +
      "<h3>Belum ada sesi stock opname</h3><p>" +
      (adalahOwner
        ? bahanSemua.some((b) => b.aktif)
          ? "Buat sesi pertama untuk mencocokkan stok sistem dengan stok fisik di cafe."
          : "Tambahkan bahan baku dulu di halaman Bahan Baku, lalu kembali ke sini."
        : "Owner belum membuat sesi stock opname.") +
      "</p>" +
      (bisaBuat
        ? '<div class="aksi"><button type="button" class="btn-utama" data-aksi="buat"><i class="fa-solid fa-plus"></i> Buat Sesi Baru</button></div>'
        : "") +
      "</div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const daftar = sesiTerfilter();
  if (daftar.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-magnifying-glass"></i></div>' +
      "<h3>Tidak ada sesi yang cocok</h3><p>Coba ubah kata kunci atau filter di atas.</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const barisTabel = daftar
    .map(function (s) {
      const r = ringkasSesi(s.items);
      const terbuka = STATUS_TERBUKA.includes(s.status);
      const batal = s.status === "batal";
      return (
        '<tr data-id="' +
        esc(s.id) +
        '">' +
        "<td><strong>" +
        esc(s.tanggal ? tanggalPanjang(s.tanggal) : "–") +
        "</strong>" +
        (s.catatan
          ? '<div class="sel-dua"><small>' + esc(s.catatan) + "</small></div>"
          : "") +
        "</td>" +
        "<td>" +
        esc(s.pemeriksa) +
        "</td>" +
        '<td class="kanan">' +
        (terbuka ? r.terisi + " dari " + r.jumlah + " terisi" : r.jumlah) +
        "</td>" +
        '<td class="kanan">' +
        (batal ? "–" : r.berselisih) +
        "</td>" +
        '<td class="kanan">' +
        (batal || r.terisi === 0
          ? "–"
          : '<strong class="' +
            kelasNilai(r.nilaiBersih) +
            '">' +
            rpBertanda(r.nilaiBersih) +
            "</strong>") +
        "</td>" +
        "<td>" +
        htmlStatus(s.status) +
        "</td>" +
        '<td class="kanan"><div class="aksi-riwayat"><button type="button" class="btn-garis kecil" data-aksi="buka" data-id="' +
        esc(s.id) +
        '">' +
        (terbuka && adalahOwner ? "Lanjutkan" : "Lihat") +
        "</button>" +
        htmlTombolHapus(s) +
        "</div></td></tr>"
      );
    })
    .join("");

  const kartuHp = daftar
    .map(function (s) {
      const r = ringkasSesi(s.items);
      const terbuka = STATUS_TERBUKA.includes(s.status);
      const batal = s.status === "batal";
      return (
        '<article class="kartu-opname" data-id="' +
        esc(s.id) +
        '"><div class="kartu-opname-atas"><div><strong>' +
        esc(s.tanggal ? tanggalPanjang(s.tanggal) : "–") +
        "</strong><small>" +
        esc(s.pemeriksa) +
        "</small></div>" +
        htmlStatus(s.status) +
        "</div>" +
        '<div class="kartu-opname-grid">' +
        "<div><span>Diperiksa</span><strong>" +
        (terbuka ? r.terisi + "/" + r.jumlah : r.jumlah) +
        "</strong></div>" +
        "<div><span>Berselisih</span><strong>" +
        (batal ? "–" : r.berselisih) +
        "</strong></div>" +
        "<div><span>Nilai bersih</span><strong>" +
        (batal || r.terisi === 0 ? "–" : rpBertanda(r.nilaiBersih)) +
        "</strong></div></div>" +
        (adalahOwner
          ? '<div class="aksi-riwayat kartu-aksi">' +
            htmlTombolHapus(s) +
            "</div>"
          : "") +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus tabel-opname-bungkus"><table class="tabel tabel-opname"><thead><tr>' +
    "<th>Tanggal</th><th>Pemeriksa</th><th class='kanan'>Bahan diperiksa</th><th class='kanan'>Berselisih</th><th class='kanan'>Nilai selisih bersih</th><th>Status</th><th class='kanan'>Aksi</th>" +
    "</tr></thead><tbody>" +
    barisTabel +
    "</tbody></table></div>" +
    '<div class="daftar-kartu">' +
    kartuHp +
    "</div>";

  $("infoJumlah").textContent =
    "Menampilkan " + daftar.length + " dari " + sesiSemua.length + " sesi.";
}

// Tombol Hapus di riwayat (hanya owner)
function htmlTombolHapus(s) {
  if (!adalahOwner) return "";
  return (
    '<button type="button" class="btn-garis kecil merah" data-aksi="hapus" data-id="' +
    esc(s.id) +
    '" aria-label="Hapus sesi"><i class="fa-solid fa-trash-can"></i> Hapus</button>'
  );
}

// Hapus satu sesi dari Firestore (semua status). dariSesi = true kalau
// dipanggil dari pop-up sesi, supaya pop-up ikut ditutup.
async function aksiHapus(id, dariSesi) {
  if (!adalahOwner) return;
  const s = sesiSemua.find((x) => x.id === id);
  if (!s) return;
  const tgl = s.tanggal ? tanggalPanjang(s.tanggal) : "tanpa tanggal";
  let pesan;
  if (s.status === "selesai") {
    pesan =
      "Sesi " +
      tgl +
      " akan dihapus permanen dari Firebase. Stok bahan TIDAK dikembalikan ke angka sebelum opname, karena penyesuaiannya sudah terjadi. Yang hilang hanya catatan riwayat dan penyebab selisihnya. Tindakan ini tidak bisa dibatalkan.";
  } else if (STATUS_TERBUKA.includes(s.status)) {
    pesan =
      "Sesi " +
      tgl +
      " belum selesai dan akan dihapus permanen dari Firebase beserta hasil hitung yang sudah diisi. Stok bahan tidak berubah. Tindakan ini tidak bisa dibatalkan.";
  } else {
    pesan =
      "Sesi " +
      tgl +
      " yang dibatalkan akan dihapus permanen dari Firebase. Stok bahan tidak berubah. Tindakan ini tidak bisa dibatalkan.";
  }
  const ya = await konfirmasi({
    judul: "Hapus sesi ini?",
    pesan: pesan,
    tombol: "Hapus sesi",
    bahaya: true,
  });
  if (!ya) return;
  try {
    await deleteDoc(doc(koleksiOpname, id));
    if (dariSesi) {
      kotor = false;
      if ($("dlgSesi").open) $("dlgSesi").close();
    }
    tampilkanToast("Sesi dihapus.");
  } catch (err) {
    tampilkanToast(pesanGalatFirebase(err));
  }
}

// Panduan cepat: tandai langkah yang sedang dikerjakan dan beri tahu
// apa yang harus dilakukan sekarang.
function renderLangkah() {
  const info = $("langkahSekarang");
  const daftar = document.querySelectorAll("#langkahDaftar .langkah");
  if (!info || !bahanMuat || !sesiMuat || galatMuat) return;
  const s = sesiTerbuka();
  let aktif = 1;
  let teks = "";
  if (!s) {
    teks = adalahOwner
      ? "Sekarang: tekan tombol Buat Sesi Baru di kanan atas."
      : "Belum ada sesi yang berjalan. Sesi dibuat oleh owner.";
  } else if (s.status === "menunggu") {
    aktif = 3;
    teks = adalahOwner
      ? "Sekarang: buka sesi, pilih penyebab untuk bahan yang berselisih, lalu tekan Setujui & sesuaikan stok."
      : "Sesi sedang menunggu persetujuan owner.";
  } else {
    aktif = 2;
    const r = ringkasSesi(s.items);
    teks = adalahOwner
      ? "Sekarang: isi stok fisik (" +
        r.terisi +
        " dari " +
        r.jumlah +
        " bahan sudah terisi). Tekan Lanjutkan di panel Ada sesi yang belum selesai."
      : "Sesi sedang diperiksa oleh owner.";
  }
  daftar.forEach(function (li) {
    const n = Number(li.getAttribute("data-langkah"));
    li.classList.toggle("selesai", n < aktif);
    li.classList.toggle("sekarang", n === aktif);
  });
  info.textContent = teks;
}

function renderSemua() {
  const siap = bahanMuat && sesiMuat && !galatMuat;
  if (siap) {
    renderRingkasan();
    renderGrafik();
  } else {
    $("ringkasan").innerHTML = "";
    hancurkanGrafik();
    $("panelGrafik").hidden = true;
  }
  renderLangkah();
  renderPanelAktif();
  renderDaftar();
  $("btnBuat").hidden = !adalahOwner;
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
// BUAT SESI BARU
// ============================================================

function setGalat(kunci, pesan) {
  const f = document.querySelector(
    '#formBuat .field[data-field="' + kunci + '"]',
  );
  if (!f) return;
  const p = f.querySelector(".galat");
  f.classList.toggle("ada-galat", !!pesan);
  if (p) {
    p.hidden = !pesan;
    p.textContent = pesan || "";
  }
}

function bahanAktifUrut() {
  return bahanSemua
    .filter((b) => b.aktif)
    .sort(
      (a, b) =>
        a.kategori.localeCompare(b.kategori, "id", { sensitivity: "base" }) ||
        bandingNama(a, b),
    );
}

function lingkupDipilih() {
  const r = document.querySelector('#formBuat input[name="lingkup"]:checked');
  return r ? r.value : "semua";
}

function kategoriTercentang() {
  return [...document.querySelectorAll("#daftarKategori input:checked")].map(
    (el) => el.value,
  );
}

function aturLingkupForm() {
  $("daftarKategori").hidden = lingkupDipilih() !== "kategori";
  setGalat("lingkup", "");
}

function bukaBuat() {
  if (!adalahOwner) return;
  if (!bahanMuat || !sesiMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  const terbuka = sesiTerbuka();
  if (terbuka) {
    tampilkanToast(
      "Masih ada sesi yang belum selesai. Selesaikan atau batalkan dulu sebelum membuat sesi baru.",
    );
    bukaSesi(terbuka.id);
    return;
  }
  const aktif = bahanAktifUrut();
  if (aktif.length === 0) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }

  $("formBuat").reset();
  ["tanggal", "pemeriksa", "lingkup"].forEach((k) => setGalat(k, ""));
  $("fTanggal").value = teksHariIni();
  $("fTanggal").max = teksHariIni();
  $("fPemeriksa").value = namaPengguna;
  $("infoSemua").textContent = aktif.length + " bahan aktif";

  const kategori = [...new Set(aktif.map((b) => b.kategori))];
  $("daftarKategori").innerHTML = kategori
    .map(function (k) {
      const n = aktif.filter((b) => b.kategori === k).length;
      return (
        '<label><input type="checkbox" value="' +
        esc(k) +
        '" /> ' +
        esc(k) +
        " (" +
        n +
        ")</label>"
      );
    })
    .join("");
  aturLingkupForm();
  $("dlgBuat").showModal();
  $("fPemeriksa").focus();
}

async function simpanBuat(e) {
  e.preventDefault();
  ["tanggal", "pemeriksa", "lingkup"].forEach((k) => setGalat(k, ""));
  let ok = true;

  const tanggal = $("fTanggal").value;
  if (!tanggal) {
    setGalat("tanggal", "Pilih tanggal pemeriksaan.");
    ok = false;
  } else if (tanggal > teksHariIni()) {
    setGalat("tanggal", "Tanggal tidak boleh di masa depan.");
    ok = false;
  }

  const pemeriksa = $("fPemeriksa").value.trim();
  if (pemeriksa.length < 2 || pemeriksa.length > 80) {
    setGalat("pemeriksa", "Nama pemeriksa 2 sampai 80 karakter.");
    ok = false;
  }

  const lingkup = lingkupDipilih();
  const kategori = kategoriTercentang();
  if (lingkup === "kategori" && kategori.length === 0) {
    setGalat("lingkup", "Pilih minimal satu kategori.");
    ok = false;
  }
  if (!ok) return;

  if (sesiTerbuka()) {
    tampilkanToast("Masih ada sesi yang belum selesai.");
    return;
  }

  const btn = $("btnSimpanBuat");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Membuat...';

  try {
    // Ambil stok terbaru langsung dari Firestore: inilah snapshot-nya
    const snap = await getDocs(koleksiBahan);
    const segar = snap.docs
      .map(bacaBahan)
      .filter((b) => b.aktif)
      .filter((b) => lingkup === "semua" || kategori.includes(b.kategori))
      .sort(
        (a, b) =>
          a.kategori.localeCompare(b.kategori, "id", { sensitivity: "base" }) ||
          bandingNama(a, b),
      );

    if (segar.length === 0) {
      setGalat("lingkup", "Tidak ada bahan aktif pada pilihan ini.");
      return;
    }
    if (segar.length > MAKS_ITEM) {
      setGalat(
        "lingkup",
        "Maksimal " +
          MAKS_ITEM +
          " bahan per sesi. Pilih kategori tertentu saja.",
      );
      return;
    }

    const items = segar.map((b) => ({
      bahanId: b.id,
      nama: b.nama,
      kategori: b.kategori,
      satuan: b.satuan,
      stokSistem: b.currentStock,
      hargaPerSatuan: b.hargaPerSatuan,
      fisik: null,
      fisikInput: null,
      satuanInput: b.satuan,
      alasan: "",
      keterangan: "",
      penyesuaian: null,
    }));

    const data = {
      tanggal: Timestamp.fromDate(tanggalDariInput(tanggal)),
      pemeriksa: pemeriksa,
      catatan: $("fCatatanBuat").value.trim().slice(0, 500),
      lingkup: lingkup,
      kategoriDipilih: lingkup === "kategori" ? kategori : [],
      status: "draft",
      items: items,
      jumlahBahan: items.length,
      jumlahTerisi: 0,
      snapshotAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      createdBy: uid,
      createdByNama: namaPengguna,
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    const ref = await addDoc(koleksiOpname, data);

    $("dlgBuat").close();
    tampilkanToast("Sesi dibuat. Stok sistem tersimpan sebagai acuan.");
    // Buka ruang kerja langsung dari data yang baru dibuat
    kerja = salinKerja(
      normalSesi(
        ref.id,
        Object.assign({}, data, {
          tanggal: Timestamp.fromDate(tanggalDariInput(tanggal)),
          snapshotAt: Timestamp.fromDate(new Date()),
        }),
      ),
    );
    tampilkanRuangKerja();
  } catch (err) {
    console.error("Gagal membuat sesi:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// RUANG KERJA SESI
// ============================================================

function bisaIsiFisik() {
  return (
    adalahOwner &&
    kerja &&
    (kerja.status === "draft" || kerja.status === "pemeriksaan")
  );
}
function tampilAlasan() {
  return kerja && (kerja.status === "menunggu" || kerja.status === "selesai");
}
function bisaIsiAlasan() {
  return adalahOwner && kerja && kerja.status === "menunggu";
}

function labelLingkup(s) {
  return s.lingkup === "kategori"
    ? "Kategori: " + s.kategoriDipilih.join(", ")
    : "Semua bahan aktif";
}

// Bahan yang stoknya sudah berubah sejak snapshot (hanya sesi terbuka)
function itemBerubahSejakSnapshot() {
  if (!kerja || !STATUS_TERBUKA.includes(kerja.status)) return [];
  return kerja.items.filter(function (it) {
    const b = petaBahan.get(it.bahanId);
    return b && Math.abs(b.currentStock - it.stokSistem) > 1e-6;
  });
}

function htmlSelisih(it) {
  const jenis = jenisSelisih(it);
  if (jenis === "kosong") return '<span class="redup">–</span>';
  const s = hitungSelisih(it);
  const n = nilaiSelisih(it);
  const p = persenSelisih(it);
  return (
    '<strong class="' +
    kelasNilai(s) +
    '">' +
    esc(teksSelisih(s, it.satuan)) +
    "</strong>" +
    (s !== 0
      ? "<small>" +
        (p !== null ? esc(num(p, 1)) + "% · " : "") +
        esc(rpBertanda(n)) +
        "</small>"
      : "")
  );
}

function htmlFisikEdit(it) {
  const opsi = opsiSatuan(it.satuan);
  const akhiran =
    opsi.length > 1
      ? '<select data-f="satuan" aria-label="Satuan stok fisik">' +
        opsi
          .map(
            (o) =>
              '<option value="' +
              o.kode +
              '"' +
              (o.kode === it.satuanInput ? " selected" : "") +
              ">" +
              o.kode +
              "</option>",
          )
          .join("") +
        "</select>"
      : '<span class="akhiran-tetap">' + esc(it.satuan) + "</span>";
  return (
    '<div class="fisik-grup"><input type="number" data-f="fisik" min="0" step="any" inputmode="decimal" placeholder="0" aria-label="Stok fisik ' +
    esc(it.nama) +
    '" value="' +
    esc(it.teks) +
    '" />' +
    akhiran +
    "</div>"
  );
}

function htmlAlasanSel(it) {
  const jenis = jenisSelisih(it);
  if (jenis === "kosong" || jenis === "nol") {
    return '<span class="redup">–</span>';
  }
  let h = "";
  if (bisaIsiAlasan()) {
    h +=
      '<select data-f="alasan" aria-label="Penyebab selisih ' +
      esc(it.nama) +
      '"><option value="">Pilih penyebab...</option>' +
      ALASAN.map(
        (a) =>
          '<option value="' +
          a.kode +
          '"' +
          (a.kode === it.alasan ? " selected" : "") +
          ">" +
          esc(a.label) +
          "</option>",
      ).join("") +
      "</select>";
    if (it.alasan === "other") {
      h +=
        '<input type="text" data-f="ket" maxlength="200" placeholder="Jelaskan penyebabnya" value="' +
        esc(it.keterangan) +
        '" aria-label="Keterangan" />';
    }
  } else {
    const a = PETA_ALASAN.get(it.alasan);
    h +=
      '<div class="ket-alasan">' + esc(a ? a.label : "Belum diisi") + "</div>";
    if (it.keterangan)
      h += '<div class="ket-alasan">' + esc(it.keterangan) + "</div>";
  }
  return h;
}

function htmlPenyesuaian(it) {
  const p = it.penyesuaian;
  if (!p) return "";
  if (p.dilewati) {
    return (
      '<span class="o-penyesuaian">Tidak disesuaikan: ' +
      esc(p.dilewati) +
      "</span>"
    );
  }
  return (
    '<span class="o-penyesuaian">Stok bahan: ' +
    esc(qty(p.stokSebelum, it.satuan)) +
    " → " +
    esc(qty(p.stokSesudah, it.satuan)) +
    (p.dijepit ? " (dijepit ke 0)" : "") +
    "</span>"
  );
}

function htmlBaris(it) {
  const jenis = jenisSelisih(it);
  const berselisih = jenis === "kurang" || jenis === "lebih";
  const b = petaBahan.get(it.bahanId);
  const berubah =
    kerja &&
    STATUS_TERBUKA.includes(kerja.status) &&
    b &&
    Math.abs(b.currentStock - it.stokSistem) > 1e-6;

  let h =
    '<div class="baris-opname' +
    (berselisih ? " berselisih" : "") +
    '" data-id="' +
    esc(it.bahanId) +
    '">' +
    '<div class="o-bahan"><strong>' +
    esc(it.nama) +
    "</strong><small>" +
    esc(it.kategori) +
    "</small></div>" +
    '<div class="o-sistem" data-label="Stok sistem">' +
    esc(qty(it.stokSistem, it.satuan)) +
    (berubah
      ? "<small>stok sekarang " +
        esc(qty(b.currentStock, it.satuan)) +
        "</small>"
      : "") +
    "</div>" +
    '<div class="o-fisik" data-label="Stok fisik">' +
    (bisaIsiFisik()
      ? htmlFisikEdit(it)
      : it.fisik === null
        ? '<span class="redup">–</span>'
        : esc(qty(it.fisik, it.satuan))) +
    "</div>" +
    '<div class="o-selisih" data-label="Selisih">' +
    htmlSelisih(it) +
    "</div>";

  if (tampilAlasan()) {
    h +=
      '<div class="o-alasan" data-label="Penyebab selisih">' +
      htmlAlasanSel(it) +
      (kerja.status === "selesai" ? htmlPenyesuaian(it) : "") +
      "</div>";
  }
  return h + "</div>";
}

function itemTampil() {
  const q = filterSesi.q.trim().toLowerCase();
  return kerja.items.filter(function (it) {
    if (
      q &&
      !(
        it.nama.toLowerCase().includes(q) ||
        it.kategori.toLowerCase().includes(q)
      )
    )
      return false;
    const jenis = jenisSelisih(it);
    if (filterSesi.tampil === "kosong" && jenis !== "kosong") return false;
    if (
      filterSesi.tampil === "selisih" &&
      jenis !== "kurang" &&
      jenis !== "lebih"
    )
      return false;
    return true;
  });
}

function renderGridSesi() {
  const el = $("gridSesi");
  if (!el || !kerja) return;
  const daftar = itemTampil();
  const kepala =
    '<div class="opname-kepala"><div>Bahan</div><div>Stok sistem</div><div>Stok fisik</div><div>Selisih</div>' +
    (tampilAlasan() ? "<div>Penyebab selisih</div>" : "") +
    "</div>";
  el.className = "grid-opname" + (tampilAlasan() ? " dengan-alasan" : "");
  el.innerHTML =
    kepala +
    (daftar.length
      ? daftar.map(htmlBaris).join("")
      : '<div class="kosong-grid">Tidak ada bahan yang cocok dengan filter.</div>');
}

function renderRingkasSesi() {
  const el = $("ringkasSesi");
  if (!el || !kerja) return;
  const r = ringkasSesi(kerja.items);
  el.innerHTML =
    "<span>Terisi<strong>" +
    r.terisi +
    " dari " +
    r.jumlah +
    "</strong></span>" +
    "<span>Berselisih<strong>" +
    r.berselisih +
    " bahan</strong></span>" +
    '<span>Kurang<strong class="' +
    (r.nilaiKurang < 0 ? "nilai-kurang" : "") +
    '">' +
    esc(rpBertanda(r.nilaiKurang)) +
    "</strong></span>" +
    '<span>Lebih<strong class="' +
    (r.nilaiLebih > 0 ? "nilai-lebih" : "") +
    '">' +
    esc(rpBertanda(r.nilaiLebih)) +
    "</strong></span>" +
    '<span>Nilai selisih bersih<strong class="' +
    kelasNilai(r.nilaiBersih) +
    '">' +
    esc(rpBertanda(r.nilaiBersih)) +
    "</strong></span>";
}

function htmlBanner() {
  let h = "";
  const st = kerja.status;
  if (st === "draft" || st === "pemeriksaan") {
    const r = ringkasSesi(kerja.items);
    h +=
      '<div class="banner info"><i class="fa-solid fa-scale-balanced"></i><div>' +
      (adalahOwner
        ? "<strong>Langkah 2 dari 4: isi stok fisik.</strong> Timbang atau hitung tiap bahan, lalu ketik hasilnya (" +
          r.terisi +
          " dari " +
          r.jumlah +
          " bahan sudah terisi). Selisih dihitung otomatis. Tekan Enter untuk pindah ke bahan berikutnya. Kalau semua sudah terisi, tekan <strong>Lanjut ke review</strong>. Stok di sistem belum berubah sampai sesi disetujui."
        : "Sesi ini sedang diperiksa oleh owner. Kamu hanya bisa melihat.") +
      "</div></div>";
  } else if (st === "menunggu") {
    h +=
      '<div class="banner info"><i class="fa-solid fa-hourglass-half"></i><div>' +
      (adalahOwner
        ? "<strong>Langkah 3 dari 4: pilih penyebab.</strong> Untuk tiap bahan yang berselisih, pilih penyebabnya. Setelah itu tekan <strong>Setujui &amp; sesuaikan stok</strong>. Selisih tidak otomatis dianggap waste."
        : "Sesi ini menunggu persetujuan owner.") +
      "</div></div>";
  } else if (st === "selesai") {
    const n = kerja.items.filter(
      (it) => it.penyesuaian && it.penyesuaian.stokSesudah != null,
    ).length;
    h +=
      '<div class="banner ok"><i class="fa-solid fa-circle-check"></i><div>Sesi disetujui' +
      (kerja.selesaiAt ? " pada " + esc(tanggalPanjang(kerja.selesaiAt)) : "") +
      (kerja.selesaiOlehNama ? " oleh " + esc(kerja.selesaiOlehNama) : "") +
      ". " +
      n +
      " stok bahan disesuaikan. Sesi ini sudah dikunci.</div></div>";
    if (kerja.items.some((it) => it.penyesuaian && it.penyesuaian.dijepit)) {
      h +=
        '<div class="banner warn"><i class="fa-solid fa-triangle-exclamation"></i><div>Ada bahan yang stok barunya jadi negatif sehingga dijepit ke 0. Periksa pencatatan pemakaian bahan itu.</div></div>';
    }
  } else if (st === "batal") {
    h +=
      '<div class="banner warn"><i class="fa-solid fa-ban"></i><div>Sesi ini dibatalkan. Stok bahan tidak diubah.</div></div>';
  }

  const berubah = itemBerubahSejakSnapshot();
  if (berubah.length > 0) {
    h +=
      '<div class="banner warn"><i class="fa-solid fa-arrows-rotate"></i><div><strong>' +
      berubah.length +
      " bahan berubah stoknya sejak sesi dimulai</strong> (ada pembelian, pemakaian, atau waste yang dicatat). Saat disetujui, SmartStock hanya menerapkan selisih (stok fisik − stok sistem awal) ke stok terbaru, jadi pencatatan baru tidak tertimpa.</div></div>";
  }
  return h;
}

function renderRuangKerja() {
  if (!kerja) return;
  const sesi = kerja;
  $("judulSesi").textContent =
    "Sesi Stock Opname" +
    (sesi.tanggal ? " · " + tanggalPanjang(sesi.tanggal) : "");
  $("subSesi").textContent =
    "Pemeriksa: " +
    sesi.pemeriksa +
    " · " +
    labelLingkup(sesi) +
    (sesi.snapshotAt
      ? " · Snapshot stok: " + tanggalPanjang(sesi.snapshotAt)
      : "");
  const st = STATUS[sesi.status];
  $("badgeSesi").className = "badge badge-" + st.kelas;
  $("badgeSesi").textContent = st.teks;

  $("isiSesi").innerHTML =
    (sesi.catatan
      ? '<p class="sub-modal" style="margin:0 0 8px">Catatan: ' +
        esc(sesi.catatan) +
        "</p>"
      : "") +
    '<div id="bannerSesi">' +
    htmlBanner() +
    "</div>" +
    '<div class="alat-sesi">' +
    '<label class="cari-lokal"><i class="fa-solid fa-magnifying-glass"></i>' +
    '<input type="search" id="cariSesi" placeholder="Cari bahan atau kategori..." autocomplete="off" value="' +
    esc(filterSesi.q) +
    '" /></label>' +
    '<select class="pilih" id="tampilSesi" aria-label="Tampilkan">' +
    '<option value="semua">Semua bahan</option>' +
    '<option value="kosong">Belum diisi</option>' +
    '<option value="selisih">Yang berselisih</option></select></div>' +
    '<div id="gridSesi" class="grid-opname"></div>' +
    '<div class="ringkas-sesi" id="ringkasSesi"></div>';
  $("tampilSesi").value = filterSesi.tampil;
  renderGridSesi();
  renderRingkasSesi();
  renderKaki();
}

function renderKaki() {
  const el = $("kakiSesi");
  if (!kerja) return;
  const st = kerja.status;
  let h = "";
  if (adalahOwner && STATUS_TERBUKA.includes(st)) {
    h +=
      '<button type="button" class="btn-garis merah" data-aksi="batalkan"><i class="fa-solid fa-ban"></i> Batalkan sesi</button>' +
      '<button type="button" class="btn-garis merah" data-aksi="hapus-sesi"><i class="fa-solid fa-trash-can"></i> Hapus sesi ini</button>';
    h += '<span style="flex:1"></span>';
    if (st === "menunggu") {
      h +=
        '<button type="button" class="btn-garis" data-aksi="kembali"><i class="fa-solid fa-arrow-left"></i> Kembali ke pemeriksaan</button>' +
        '<button type="button" class="btn-garis" data-aksi="simpan"><i class="fa-solid fa-floppy-disk"></i> Simpan penyebab</button>' +
        '<button type="button" class="btn-utama" data-aksi="setujui"><i class="fa-solid fa-circle-check"></i> Setujui &amp; sesuaikan stok</button>';
    } else {
      h +=
        '<button type="button" class="btn-garis" data-aksi="simpan"><i class="fa-solid fa-floppy-disk"></i> Simpan progres</button>' +
        '<button type="button" class="btn-utama" data-aksi="review"><i class="fa-solid fa-list-check"></i> Lanjut ke review</button>';
    }
  } else {
    if (adalahOwner) {
      h +=
        '<button type="button" class="btn-garis merah" data-aksi="hapus-sesi"><i class="fa-solid fa-trash-can"></i> Hapus sesi ini</button>' +
        '<span style="flex:1"></span>';
    }
    h +=
      '<button type="button" class="btn-garis" data-aksi="tutup">Tutup</button>';
  }
  el.innerHTML = h;
}

function tampilkanRuangKerja() {
  kotor = false;
  filterSesi.q = "";
  filterSesi.tampil = "semua";
  renderRuangKerja();
  if (!$("dlgSesi").open) $("dlgSesi").showModal();
}

function bukaSesi(id) {
  const s = sesiSemua.find((x) => x.id === id);
  if (!s) return;
  kerja = salinKerja(s);
  tampilkanRuangKerja();
}

async function tutupSesi() {
  if (kotor) {
    const ya = await konfirmasi({
      judul: "Tutup tanpa menyimpan?",
      pesan:
        "Ada perubahan yang belum disimpan. Kalau ditutup sekarang, perubahan itu hilang.",
      tombol: "Tutup tanpa menyimpan",
      bahaya: true,
    });
    if (!ya) return;
  }
  kotor = false;
  if ($("dlgSesi").open) $("dlgSesi").close();
}

// ---------- Input di ruang kerja ----------

// Elemen baris di grid (dicari lewat atribut, aman untuk ID bahan apa pun)
function elBaris(id) {
  return (
    [...document.querySelectorAll("#gridSesi .baris-opname")].find(
      (el) => el.getAttribute("data-id") === id,
    ) || null
  );
}

function itemById(id) {
  return kerja ? kerja.items.find((i) => i.bahanId === id) : null;
}

// Terapkan isian (teks + satuan) ke it.fisik (satuan dasar)
function terapkanFisik(it) {
  const t = (it.teks || "").trim();
  if (t === "") {
    it.fisik = null;
    it.fisikInput = null;
    it.salah = false;
    return;
  }
  const v = parseFloat(t);
  if (!isFinite(v) || v < 0 || v > MAKS_ANGKA) {
    it.fisik = null;
    it.fisikInput = null;
    it.salah = true;
    return;
  }
  it.salah = false;
  it.fisikInput = v;
  it.fisik = bulat(v * faktorSatuan(it.satuan, it.satuanInput), 4);
}

function perbaruiBarisSelisih(it) {
  const baris = elBaris(it.bahanId);
  if (!baris) return;
  const jenis = jenisSelisih(it);
  baris.classList.toggle("berselisih", jenis === "kurang" || jenis === "lebih");
  baris.classList.remove("ada-galat");
  baris.querySelector(".o-selisih").innerHTML = htmlSelisih(it);
  renderRingkasSesi();
}

// ---------- Simpan / pindah status ----------

async function tulisSesi(statusBaru) {
  const r = ringkasSesi(kerja.items);
  await updateDoc(doc(koleksiOpname, kerja.id), {
    items: kerja.items.map(itemUntukSimpan),
    status: statusBaru,
    jumlahTerisi: r.terisi,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  });
}

function setMenyimpan(nilai) {
  sedangMenyimpan = nilai;
  $("kakiSesi")
    .querySelectorAll("button")
    .forEach((b) => (b.disabled = nilai));
}

async function jalankan(fungsi, pesanSukses) {
  if (sedangMenyimpan) return;
  setMenyimpan(true);
  try {
    await fungsi();
    if (pesanSukses) tampilkanToast(pesanSukses);
  } catch (err) {
    console.error("Opname:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    setMenyimpan(false);
  }
}

async function aksiSimpan() {
  await jalankan(
    async function () {
      const status =
        kerja.status === "draft" && ringkasSesi(kerja.items).terisi > 0
          ? "pemeriksaan"
          : kerja.status;
      await tulisSesi(status);
      kerja.status = status;
      kotor = false;
      renderRuangKerja();
    },
    kerja.status === "menunggu"
      ? "Penyebab selisih disimpan."
      : "Progres disimpan.",
  );
}

function tandaiBelumDiisi() {
  const kosong = itemBelumDiisi(kerja.items);
  kosong.forEach(function (it) {
    const baris = elBaris(it.bahanId);
    if (baris) baris.classList.add("ada-galat");
  });
  const pertama = document.querySelector(
    "#gridSesi .baris-opname.ada-galat input",
  );
  if (pertama) pertama.focus();
}

async function aksiReview() {
  if (kerja.items.some((it) => it.salah)) {
    tampilkanToast(
      "Ada angka stok fisik yang tidak valid. Isi dengan angka 0 atau lebih.",
    );
    return;
  }
  const kosong = itemBelumDiisi(kerja.items);
  if (kosong.length > 0) {
    // pastikan baris yang belum diisi terlihat
    filterSesi.tampil = "kosong";
    renderRuangKerja();
    tandaiBelumDiisi();
    tampilkanToast(
      kosong.length +
        " bahan belum diisi stok fisiknya. Isi semua dulu sebelum review.",
    );
    return;
  }
  await jalankan(async function () {
    await tulisSesi("menunggu");
    kerja.status = "menunggu";
    kotor = false;
    filterSesi.tampil = "semua";
    renderRuangKerja();
  }, "Stok fisik lengkap. Silakan review dan pilih penyebab selisih.");
}

async function aksiKembali() {
  await jalankan(async function () {
    await tulisSesi("pemeriksaan");
    kerja.status = "pemeriksaan";
    kotor = false;
    renderRuangKerja();
  }, "Kembali ke pemeriksaan.");
}

async function aksiBatalkan() {
  const ya = await konfirmasi({
    judul: "Batalkan sesi ini?",
    pesan:
      "Sesi dibatalkan dan dikunci. Stok bahan tidak diubah. Hasil hitung yang sudah diisi tetap tersimpan sebagai arsip.",
    tombol: "Batalkan sesi",
    bahaya: true,
  });
  if (!ya) return;
  await jalankan(async function () {
    await updateDoc(doc(koleksiOpname, kerja.id), {
      items: kerja.items.map(itemUntukSimpan),
      status: "batal",
      batalAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    });
    kerja.status = "batal";
    kotor = false;
    renderRuangKerja();
  }, "Sesi dibatalkan. Stok tidak berubah.");
}

// ---------- Setujui + sesuaikan stok (satu transaksi) ----------

async function aksiSetujui() {
  const kosong = itemBelumDiisi(kerja.items);
  if (kosong.length > 0) {
    tampilkanToast("Masih ada bahan yang belum diisi stok fisiknya.");
    return;
  }
  const kurang = itemAlasanKurang(kerja.items);
  if (kurang.length > 0) {
    filterSesi.tampil = "selisih";
    renderRuangKerja();
    kurang.forEach(function (it) {
      const baris = elBaris(it.bahanId);
      if (baris) baris.classList.add("ada-galat");
    });
    tampilkanToast(
      kurang.length +
        ' bahan belum punya penyebab selisih (untuk "Lainnya", keterangan wajib diisi).',
    );
    return;
  }

  const r = ringkasSesi(kerja.items);
  const ya = await konfirmasi({
    judul: "Setujui dan sesuaikan stok?",
    pesan:
      r.berselisih === 0
        ? "Semua stok fisik sama dengan stok sistem. Sesi akan ditandai selesai dan dikunci."
        : r.berselisih +
          " bahan akan disesuaikan stoknya (selisih bersih " +
          rpBertanda(r.nilaiBersih) +
          "). Setelah disetujui, sesi dikunci dan tidak bisa diubah lagi.",
    tombol: "Setujui",
    bahaya: false,
  });
  if (!ya) return;

  await jalankan(async function () {
    const refSesi = doc(koleksiOpname, kerja.id);
    const lokal = new Map(kerja.items.map((i) => [i.bahanId, i]));
    let dijepit = 0;
    let disesuaikan = 0;

    await runTransaction(db, async function (tx) {
      // 1) Baca sesi dari server: harus masih 'menunggu'
      const sSnap = await tx.get(refSesi);
      if (!sSnap.exists()) throw galatPesan("Sesi tidak ditemukan.");
      const server = bacaSesi(sSnap);
      if (server.status !== "menunggu") {
        throw galatPesan(
          "Sesi ini sudah berstatus " +
            STATUS[server.status].teks +
            ". Muat ulang halaman untuk melihat hasilnya.",
        );
      }

      // Stok fisik dari server; penyebab dari layar
      const items = server.items.map(function (si) {
        const l = lokal.get(si.bahanId);
        return Object.assign({}, si, {
          alasan: l ? l.alasan : si.alasan,
          keterangan: l ? l.keterangan : si.keterangan,
        });
      });
      if (
        itemBelumDiisi(items).length > 0 ||
        itemAlasanKurang(items).length > 0
      ) {
        throw galatPesan(
          "Data sesi belum lengkap. Periksa stok fisik dan penyebab selisih.",
        );
      }

      // 2) Baca stok terbaru semua bahan yang berselisih (baca dulu, baru tulis)
      const perluTulis = items.filter((it) => hitungSelisih(it) !== 0);
      const snaps = await Promise.all(
        perluTulis.map((it) => tx.get(doc(koleksiBahan, it.bahanId))),
      );

      // 3) Hitung penyesuaian dan tulis stok bahan
      const akhir = items.map((it) =>
        Object.assign({}, it, { penyesuaian: null }),
      );
      perluTulis.forEach(function (it, i) {
        const target = akhir.find((a) => a.bahanId === it.bahanId);
        const bs = snaps[i];
        if (!bs.exists()) {
          target.penyesuaian = {
            stokSebelum: null,
            stokSesudah: null,
            berubahSejakSnapshot: 0,
            dijepit: false,
            dilewati: "bahan sudah dihapus dari Bahan Baku",
          };
          return;
        }
        const stokNow = Number(bs.data().currentStock) || 0;
        const p = hitungPenyesuaian(it, stokNow);
        target.penyesuaian = {
          stokSebelum: p.stokSebelum,
          stokSesudah: p.stokSesudah,
          berubahSejakSnapshot: p.berubahSejakSnapshot,
          dijepit: p.dijepit,
          dilewati: "",
        };
        if (p.dijepit) dijepit += 1;
        disesuaikan += 1;
        tx.update(doc(koleksiBahan, it.bahanId), {
          currentStock: p.stokSesudah,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      });

      // 4) Kunci sesi + ringkasan hasil
      const ring = ringkasSesi(akhir);
      tx.update(refSesi, {
        items: akhir.map(itemUntukSimpan),
        status: "selesai",
        jumlahBahan: ring.jumlah,
        jumlahTerisi: ring.terisi,
        jumlahSelisih: ring.berselisih,
        nilaiKurang: ring.nilaiKurang,
        nilaiLebih: ring.nilaiLebih,
        nilaiBersih: ring.nilaiBersih,
        selesaiAt: serverTimestamp(),
        selesaiOleh: uid,
        selesaiOlehNama: namaPengguna,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    });

    kotor = false;
    tampilkanToast(
      "Sesi disetujui. " +
        disesuaikan +
        " stok bahan disesuaikan" +
        (dijepit ? " (" + dijepit + " dijepit ke 0)." : "."),
    );
  });
}

// ============================================================
// REALTIME
// ============================================================

function galatSnapshot(err) {
  console.error("Gagal memuat data:", err);
  bahanMuat = true;
  sesiMuat = true;
  galatMuat =
    err && err.code === "permission-denied"
      ? "Akunmu belum punya akses ke data toko ini. Hubungi developer."
      : "Terjadi kesalahan saat memuat data. Muat ulang halaman atau cek koneksi internet.";
  renderSemua();
}

// Ruang kerja yang terbuka ikut mengikuti perubahan status dari server
// (mis. setelah disetujui), tanpa menimpa isian yang sedang diketik.
function sinkronKerja() {
  if (!kerja || !$("dlgSesi").open) return;
  const baru = sesiSemua.find((s) => s.id === kerja.id);
  if (!baru) return;
  if (baru.status !== kerja.status) {
    kerja = salinKerja(baru);
    kotor = false;
    renderRuangKerja();
  }
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "stock-opname", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  namaPengguna =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email ||
    "";
  koleksiBahan = collection(db, "shops", shopId, "ingredients");
  koleksiOpname = collection(db, "shops", shopId, "opnames");

  $("chipMode").hidden = adalahOwner;
  renderSemua();

  onSnapshot(
    koleksiBahan,
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = new Map(bahanSemua.map((b) => [b.id, b]));
      bahanMuat = true;
      renderSemua();
      // Catatan "stok sekarang" di ruang kerja ikut segar (tanpa menghapus isian)
      if (kerja && $("dlgSesi").open) {
        // Banner "bahan berubah sejak sesi dimulai" ikut segar
        const banner = $("bannerSesi");
        if (banner) banner.innerHTML = htmlBanner();
        document
          .querySelectorAll("#gridSesi .baris-opname")
          .forEach(function (el) {
            const it = itemById(el.getAttribute("data-id"));
            const b = it && petaBahan.get(it.bahanId);
            const sel = el.querySelector(".o-sistem");
            if (!it || !sel) return;
            const teksDasar = qty(it.stokSistem, it.satuan);
            const berubah =
              STATUS_TERBUKA.includes(kerja.status) &&
              b &&
              Math.abs(b.currentStock - it.stokSistem) > 1e-6;
            sel.innerHTML =
              esc(teksDasar) +
              (berubah
                ? "<small>stok sekarang " +
                  esc(qty(b.currentStock, it.satuan)) +
                  "</small>"
                : "");
          });
      }
    },
    galatSnapshot,
  );

  onSnapshot(
    query(koleksiOpname, orderBy("tanggal", "desc"), limit(UKURAN_MUAT)),
    function (snap) {
      sesiSemua = snap.docs.map(bacaSesi);
      sesiMuat = true;
      galatMuat = null;
      renderSemua();
      sinkronKerja();
    },
    galatSnapshot,
  );

  // ---------- Panduan ----------
  const dlgPanduan = $("dlgPanduan");
  const bukaPanduan = () => dlgPanduan.showModal();
  const tutupPanduan = () => dlgPanduan.close();
  $("btnPanduanLengkap").addEventListener("click", bukaPanduan);
  $("btnPanduanSesi").addEventListener("click", bukaPanduan);
  $("btnTutupPanduan").addEventListener("click", tutupPanduan);
  $("btnPahamPanduan").addEventListener("click", tutupPanduan);

  const kotakPanduan = $("panduan");
  const tombolLipat = $("btnLipatPanduan");
  function aturLipatPanduan(lipat) {
    kotakPanduan.classList.toggle("terlipat", lipat);
    tombolLipat.setAttribute("aria-expanded", String(!lipat));
    tombolLipat.setAttribute(
      "aria-label",
      lipat ? "Tampilkan panduan cepat" : "Sembunyikan panduan cepat",
    );
    tombolLipat.firstElementChild.className =
      "fa-solid " + (lipat ? "fa-chevron-down" : "fa-chevron-up");
  }
  try {
    aturLipatPanduan(localStorage.getItem("ss_opname_panduan_lipat") === "1");
  } catch (_) {}
  tombolLipat.addEventListener("click", function () {
    const lipat = !kotakPanduan.classList.contains("terlipat");
    aturLipatPanduan(lipat);
    try {
      localStorage.setItem("ss_opname_panduan_lipat", lipat ? "1" : "0");
    } catch (_) {}
  });

  // ---------- Toolbar + daftar ----------
  $("btnBuat").addEventListener("click", bukaBuat);
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderDaftar();
  });
  $("filterStatus").addEventListener("change", function () {
    filter.status = this.value;
    renderDaftar();
  });
  $("filterPeriode").addEventListener("change", function () {
    filter.periode = this.value;
    renderDaftar();
  });

  function klikKartu(e) {
    const tombol = e.target.closest("[data-aksi]");
    if (tombol) {
      const aksi = tombol.getAttribute("data-aksi");
      if (aksi === "buat") return bukaBuat();
      if (aksi === "buka") return bukaSesi(tombol.getAttribute("data-id"));
      if (aksi === "hapus") return aksiHapus(tombol.getAttribute("data-id"));
      return;
    }
    const baris = e.target.closest("[data-id]");
    if (baris) bukaSesi(baris.getAttribute("data-id"));
  }
  $("areaDaftar").addEventListener("click", klikKartu);
  $("panelAktif").addEventListener("click", klikKartu);

  $("opToggle").addEventListener("click", function (e) {
    const btn = e.target.closest("button[data-n]");
    if (!btn) return;
    jumlahSesiGrafik = Number(btn.getAttribute("data-n")) || 5;
    this.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("aktif", b === btn),
    );
    renderGrafik();
  });

  // ---------- Form buat ----------
  $("formBuat").addEventListener("submit", simpanBuat);
  $("btnBatalBuat").addEventListener("click", () => $("dlgBuat").close());
  $("btnTutupBuat").addEventListener("click", () => $("dlgBuat").close());
  document
    .querySelectorAll('#formBuat input[name="lingkup"]')
    .forEach((r) => r.addEventListener("change", aturLingkupForm));
  $("daftarKategori").addEventListener("change", () => setGalat("lingkup", ""));

  // ---------- Ruang kerja ----------
  $("btnTutupSesi").addEventListener("click", tutupSesi);
  $("dlgSesi").addEventListener("cancel", function (e) {
    if (kotor) {
      e.preventDefault();
      tutupSesi();
    }
  });
  $("dlgSesi").addEventListener("close", function () {
    kerja = null;
    kotor = false;
  });

  const isi = $("isiSesi");
  isi.addEventListener("input", function (e) {
    const f = e.target.getAttribute("data-f");
    if (e.target.id === "cariSesi") {
      filterSesi.q = e.target.value;
      renderGridSesi();
      return;
    }
    const baris = e.target.closest(".baris-opname");
    if (!baris || !kerja) return;
    const it = itemById(baris.getAttribute("data-id"));
    if (!it) return;
    if (f === "fisik") {
      it.teks = e.target.value;
      terapkanFisik(it);
      kotor = true;
      perbaruiBarisSelisih(it);
    } else if (f === "ket") {
      it.keterangan = e.target.value;
      kotor = true;
      baris.classList.remove("ada-galat");
    }
  });
  isi.addEventListener("change", function (e) {
    if (e.target.id === "tampilSesi") {
      filterSesi.tampil = e.target.value;
      renderGridSesi();
      return;
    }
    const f = e.target.getAttribute("data-f");
    const baris = e.target.closest(".baris-opname");
    if (!baris || !kerja) return;
    const it = itemById(baris.getAttribute("data-id"));
    if (!it) return;
    if (f === "satuan") {
      it.satuanInput = e.target.value;
      terapkanFisik(it);
      kotor = true;
      perbaruiBarisSelisih(it);
    } else if (f === "alasan") {
      it.alasan = e.target.value;
      if (it.alasan !== "other") it.keterangan = "";
      kotor = true;
      baris.classList.remove("ada-galat");
      baris.querySelector(".o-alasan").innerHTML = htmlAlasanSel(it);
      if (it.alasan === "other") {
        const k = baris.querySelector('[data-f="ket"]');
        if (k) k.focus();
      }
    }
  });
  isi.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.target.getAttribute("data-f") !== "fisik")
      return;
    e.preventDefault();
    const semua = [...document.querySelectorAll('#gridSesi [data-f="fisik"]')];
    const i = semua.indexOf(e.target);
    if (i >= 0 && semua[i + 1]) semua[i + 1].focus();
  });

  $("kakiSesi").addEventListener("click", function (e) {
    const tombol = e.target.closest("[data-aksi]");
    if (!tombol || !kerja) return;
    const aksi = tombol.getAttribute("data-aksi");
    if (aksi === "tutup") return tutupSesi();
    if (!adalahOwner) return;
    if (aksi === "hapus-sesi") return aksiHapus(kerja.id, true);
    if (aksi === "simpan") return aksiSimpan();
    if (aksi === "review") return aksiReview();
    if (aksi === "kembali") return aksiKembali();
    if (aksi === "setujui") return aksiSetujui();
    if (aksi === "batalkan") return aksiBatalkan();
  });
});
