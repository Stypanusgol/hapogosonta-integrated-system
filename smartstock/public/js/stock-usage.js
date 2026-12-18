// stock-usage.js
// ============================================================
// Halaman Penggunaan Bahan Baku (PHASE 8 — Stock Usage).
//
// Dua sumber pencatatan:
//
//  A. OTOMATIS — dari pesanan Roadside Angkringan.
//     Pesanan yang sudah masuk tahap produksi dihitung berdasarkan
//     resep menu (jumlah pesanan x takaran resep), lalu stok bahan
//     dikurangi. Satu pesanan = satu catatan.
//
//  B. MANUAL — pemakaian di luar pesanan pelanggan (sampel produk,
//     testing resep, konsumsi internal, dll). Wajib ada keperluan,
//     alasan, dan identitas pencatat (diambil dari akun yang login).
//
// Data di Firestore:
//
//   shops/{shopId}/stockUsage/{id}
//     jenis            <- "otomatis" | "manual"
//     tanggal          <- waktu pesanan (otomatis) / tanggal pemakaian (manual)
//     -- khusus otomatis --
//     orderId, sumberPesanan, labelPesanan
//     items[]          <- { menuId, nama, jumlah, suhu, versi, bahan[] }  (snapshot resep
//                         saat diproses, jadi perubahan resep nanti tidak
//                         mengubah catatan lama)
//     dilewati         <- true kalau owner melewati pesanan ini (tanpa potong stok)
//     hilang[]         <- nama bahan di resep yang sudah dihapus dari Bahan Baku
//     adaKurang        <- true kalau stok tidak cukup (stok dikunci di 0)
//     -- khusus manual --
//     kategori, alasan
//     -- umum --
//     rincian[]        <- { bahanId, bahanNama, satuan, jumlah, stokSebelum, stokSesudah, kurang,
//                           hargaPerSatuan }
//                         hargaPerSatuan = harga modal bahan SAAT catatan dibuat (Rp per
//                         satuan dasar). Dasar HPP di halaman Keuangan, jadi laba kotor
//                         lama tidak berubah kalau harga bahan diedit. Catatan lama tidak
//                         punya field ini (dibaca sebagai null -> laba kotornya "perkiraan").
//     batal, batalAt, batalOleh, batalAlasan
//     createdAt, createdBy, createdByNama
//
//   shops/{shopId}/settings/roadsideSync
//     mulaiSinkron     <- pesanan sebelum waktu ini tidak pernah diproses
//     orderDihapus[]   <- ID pesanan Roadside yang catatannya dihapus owner;
//                         tidak diproses ulang oleh sinkronisasi
//
// SCAN FOTO CATATAN (manual, lewat kamera):
//   Foto kertas catatan -> dibaca Gemini (core/baca-foto.js) -> dicocokkan
//   dengan menu/bahan (core/foto-catatan.js) -> hasilnya DIPERIKSA dulu
//   di dialog, lalu mengisi form "Catat Penggunaan Manual". Jadi simpan,
//   cek stok, dan transaksinya memakai alur manual yang sama (kategori
//   "catatan"). Foto tidak disimpan, hanya dikirim untuk dibaca.
//   Dua jenis tulisan: "americano 2x" (menu x resep) dan "kopi 30g" (bahan).
//
// PESANAN MANUAL (tombol "Catat Pesanan Manual"):
//   Untuk pesanan yang sudah dibayar tetapi tidak lewat Roadside. Owner
//   memilih menu (dari Resep & Menu yang punya resep) + jumlah, harga
//   terisi otomatis dari menu. Saat disimpan, bahan baku dikurangi sesuai
//   resep dengan alur yang sama seperti pesanan otomatis (transaksi, stok
//   dibaca ulang). Disimpan sebagai jenis "manual", kategori "pesanan",
//   dengan tambahan field: namaPelanggan, totalHarga, dan items[].harga /
//   items[].subtotal (snapshot harga saat dicatat). Catatan ini TIDAK
//   dihitung sebagai pendapatan di Keuangan (pendapatan hanya dari pesanan
//   Roadside yang selesai).
//
// Aturan penting:
// - IDEMPOTEN: catatan otomatis memakai ID tetap "order_{idPesanan}".
//   Di dalam transaksi, kalau dokumen itu sudah ada, pesanan dilewati.
//   Jadi dua orang membuka halaman bersamaan, atau halaman dimuat
//   berulang, tidak akan memotong stok dua kali. Rules Firestore ikut
//   menegakkan format ID ini.
// - Stok dibaca ulang di dalam runTransaction, lalu stok + catatan
//   ditulis bersamaan. Kalau salah satu gagal, semuanya batal.
// - Pesanan batal tidak pernah memotong stok. Pesanan yang dibatalkan
//   SETELAH tercatat tidak mengembalikan stok (minumannya sudah dibuat).
//   Koreksi hanya lewat "Batalkan catatan" oleh owner.
// - Pesanan dengan menu tanpa resep ditunda (tidak setengah-setengah)
//   dan otomatis diproses begitu resepnya dilengkapi.
// - HAPUS CATATAN (owner, satu per satu atau banyak sekaligus): dokumen
//   catatan dihapus permanen dari SmartStock. Pilihan di dialog: stok
//   bahan dikembalikan (hanya untuk catatan yang belum dibatalkan) atau
//   dibiarkan. Untuk catatan otomatis, ID pesanannya dicatat di
//   settings/roadsideSync.orderDihapus dalam transaksi yang sama, supaya
//   pesanan itu tidak dipotong stok dua kali oleh sinkronisasi. Roadside
//   tidak disentuh.
// - SUHU: pesanan Roadside membawa suhu per item (Panas / Dingin). Panas =
//   resep dasar, Dingin = resep dasar + tambahan Dingin (mis. es batu).
//   Menu yang sama dengan suhu berbeda menjadi dua baris di catatan.
// - Sinkronisasi berjalan di browser. Selain di halaman ini, core/
//   sinkron-latar.js menjalankannya di semua halaman SmartStock yang
//   terbuka dan menetapkan titik mulai otomatis (= saat pertama dibuka
//   owner) kalau belum diatur. Untuk sinkronisasi 24 jam tanpa halaman
//   terbuka perlu Cloud Function.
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
  setDoc,
  arrayUnion,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { num, qty, rp, tanggalPanjang } from "./core/format.js";
import { bulat, rencanaPesanan, ringkasPerBahan } from "./core/penggunaan.js";
import { KONFIG_PESANAN, langgananPesanan } from "./core/roadside-pesanan.js";
import {
  bukaHubungkanRoadside,
  putuskanRoadside,
} from "./core/roadside-auth.js";
import { authRoadside } from "./core/firebase-config.js";
import { susunHasil } from "./core/foto-catatan.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];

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

const LABEL_KATEGORI = {
  pesanan: "Pesanan manual",
  sampel: "Sampel produk",
  testing: "Testing resep",
  internal: "Konsumsi internal",
  catatan: "Catatan tertulis (foto)",
  lainnya: "Operasional lainnya",
};

const MAKS_BARIS = 20;
const MAKS_JUMLAH_DASAR = 10000000;
const UKURAN_HALAMAN = 150;
const TAMPIL_AWAL_BAHAN = 8;

// ============================================================
// STATE
// ============================================================

let bahanSemua = [];
let petaBahan = new Map();
let menuSemua = []; // menu SmartStock + resepnya
let riwayat = [];
let pesanan = []; // pesanan Roadside (sudah dirapikan)

let bahanMuat = false;
let menuMuat = false;
let riwayatMuat = false;
let pesananMuat = false;
let pengaturanMuat = false;
let galatMuat = null;
let galatPesanan = null;
let batasMuat = UKURAN_HALAMAN;
let hentiRiwayat = null;

let uid = null;
let shopId = null;
let namaPengguna = "";
let adalahOwner = false;
let koleksiBahan = null;
let koleksiMenu = null;
let koleksiUsage = null;
let refPengaturan = null;

const pengaturan = { mulai: null };

// Sinkronisasi
const sudahDiproses = new Set(); // id pesanan yang sudah punya catatan
let tertunda = new Map(); // id -> { o, rc }  (menu tanpa resep, dsb)
const gagal = new Map(); // id -> { o, pesan }
let sedangSinkron = false;
let perluUlang = false; // ada pemicu baru saat sinkronisasi sedang berjalan
let jumlahSesi = 0;
let terakhirSinkron = null;

const filter = { q: "", jenis: "", bahanId: "", periode: "bulan" };
let tampilSemuaBahan = false;

let barisPakai = []; // [{ k, bahanId, jumlah, satuan }]
let penghitungBaris = 0;
let barisPesanan = []; // [{ k, menuId, jumlah }]  (pesanan manual)
let penghitungPesanan = 0;
let entriBatal = null;
let entriLewati = null; // pesanan yang akan dilewati
const terpilih = new Set(); // ID catatan yang dicentang (owner)
let idHapus = []; // ID catatan yang sedang akan dihapus
let sedangHapus = false;
let sedangSimpanPesanan = false;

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

function bandingNama(a, b) {
  return a.nama.localeCompare(b.nama, "id", { sensitivity: "base" });
}

function teksHariIni() {
  const d = new Date();
  const dua = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

// Hari ini = jam sekarang, tanggal lain = jam 12 siang
function tanggalDariInput(teks) {
  if (teks === teksHariIni()) return new Date();
  const p = teks.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12, 0, 0);
}

function awalHariDariInput(teks) {
  const p = teks.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 0, 0, 0);
}

function awalBulanIni() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function teksJam(d) {
  return d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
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
    aktif: x.aktif !== false,
  };
}

// Menu SmartStock + resepnya
function bacaMenu(d) {
  const x = d.data();
  return {
    docId: d.id,
    roadsideId: String(x.roadsideId || ""),
    contoh: x.contoh === true,
    nama: String(x.nama || "(tanpa nama)"),
    aktif: x.aktif !== false,
    versi: Number(x.versi) || 1,
    hargaJual: Number(x.hargaJual) || 0,
    resep: bacaItemResep(x.resep),
    // Tambahan khusus Dingin (mis. es batu); dipakai penggunaan.js untuk
    // pesanan bersuhu Dingin
    resepDingin: bacaItemResep(x.resepDingin),
    // true = resepDingin adalah resep LENGKAP Dingin (bukan tambahan)
    resepTerpisah: x.resepTerpisah === true,
  };
}

function bacaItemResep(daftar) {
  return Array.isArray(daftar)
    ? daftar.map(function (it) {
        return {
          bahanId: String((it && it.bahanId) || ""),
          nama: String((it && it.nama) || ""),
          satuan: SATUAN_VALID.includes(it && it.satuan) ? it.satuan : "g",
          jumlah: Number(it && it.jumlah) || 0,
        };
      })
    : [];
}

// Label suhu untuk tampilan: hanya untuk catatan yang menyimpan suhu
function labelSuhu(it) {
  return it.suhu === "Dingin" || it.suhu === "Panas"
    ? " (" + it.suhu + ")"
    : "";
}

function bacaUsage(d) {
  const x = d.data();
  const tgl =
    x.tanggal && typeof x.tanggal.toDate === "function"
      ? x.tanggal.toDate()
      : null;
  return {
    id: d.id,
    jenis: x.jenis === "manual" ? "manual" : "otomatis",
    orderId: String(x.orderId || ""),
    sumberPesanan: String(x.sumberPesanan || ""),
    labelPesanan: String(x.labelPesanan || ""),
    tanggal: tgl,
    kategori: String(x.kategori || ""),
    alasan: String(x.alasan || ""),
    namaPelanggan: String(x.namaPelanggan || ""),
    totalHarga: Number(x.totalHarga) || 0,
    items: Array.isArray(x.items)
      ? x.items.map(function (it) {
          return {
            menuId: String((it && it.menuId) || ""),
            nama: String((it && it.nama) || "(tanpa nama)"),
            jumlah: Number(it && it.jumlah) || 0,
            suhu: String((it && it.suhu) || ""),
            versi: Number(it && it.versi) || 1,
            harga: Number(it && it.harga) || 0,
            subtotal: Number(it && it.subtotal) || 0,
            bahan: Array.isArray(it && it.bahan)
              ? it.bahan.map((b) => ({
                  bahanNama: String(b.bahanNama || ""),
                  satuan: SATUAN_VALID.includes(b.satuan) ? b.satuan : "g",
                  perPorsi: Number(b.perPorsi) || 0,
                  total: Number(b.total) || 0,
                }))
              : [],
          };
        })
      : [],
    rincian: Array.isArray(x.rincian)
      ? x.rincian.map(function (r) {
          return {
            bahanId: String(r.bahanId || ""),
            bahanNama: String(r.bahanNama || "(tanpa nama)"),
            satuan: SATUAN_VALID.includes(r.satuan) ? r.satuan : "g",
            jumlah: Number(r.jumlah) || 0,
            stokSebelum: Number(r.stokSebelum) || 0,
            stokSesudah: Number(r.stokSesudah) || 0,
            kurang: Number(r.kurang) || 0,
            // null = catatan lama (sebelum harga ikut disimpan)
            hargaPerSatuan:
              r.hargaPerSatuan === null || r.hargaPerSatuan === undefined
                ? null
                : Number(r.hargaPerSatuan),
          };
        })
      : [],
    hilang: Array.isArray(x.hilang) ? x.hilang.map(String) : [],
    dilewati: x.dilewati === true,
    adaKurang: x.adaKurang === true,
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

function galat(pesan) {
  const e = new Error(pesan);
  e.pesan = pesan;
  return e;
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

function riwayatDalamPeriode() {
  const batas = batasPeriode();
  return riwayat.filter((r) => !batas || (r.tanggal && r.tanggal >= batas));
}

function teksCari(r) {
  const bagian = [
    r.alasan,
    r.labelPesanan,
    r.namaPelanggan,
    r.oleh,
    LABEL_KATEGORI[r.kategori] || "",
  ];
  r.items.forEach((it) => bagian.push(it.nama, it.suhu));
  r.rincian.forEach((x) => bagian.push(x.bahanNama));
  return bagian.join(" ").toLowerCase();
}

function riwayatTerfilter() {
  const q = filter.q.trim().toLowerCase();
  return riwayatDalamPeriode().filter(function (r) {
    if (filter.jenis && r.jenis !== filter.jenis) return false;
    if (filter.bahanId && !r.rincian.some((x) => x.bahanId === filter.bahanId))
      return false;
    if (q && !teksCari(r).includes(q)) return false;
    return true;
  });
}

// ============================================================
// RENDER: ringkasan
// ============================================================

function renderRingkasan() {
  const awal = awalBulanIni();
  const bulanIni = riwayat.filter(
    (r) => !r.batal && r.tanggal && r.tanggal >= awal,
  );
  const oto = bulanIni.filter((r) => r.jenis === "otomatis" && !r.dilewati);
  const menuTerjual = oto.reduce(
    (s, r) => s + r.items.reduce((a, i) => a + i.jumlah, 0),
    0,
  );
  const manual = bulanIni.filter((r) => r.jenis === "manual").length;
  const perhatian = tertunda.size + gagal.size;

  const kartu = [
    {
      ikon: "fa-receipt",
      kelas: "",
      label: "Pesanan tercatat bulan ini",
      nilai: oto.length + " pesanan",
    },
    {
      ikon: "fa-mug-hot",
      kelas: "",
      label: "Menu diproduksi bulan ini",
      nilai: num(menuTerjual, 0) + " porsi",
    },
    {
      ikon: "fa-pen-to-square",
      kelas: "",
      label: "Penggunaan manual bulan ini",
      nilai: manual + " catatan",
    },
    {
      ikon: "fa-triangle-exclamation",
      kelas: perhatian ? "warn" : "",
      label: "Pesanan perlu perhatian",
      nilai: perhatian + " pesanan",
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

  const cat = $("catatanRingkasan");
  cat.hidden = riwayat.length < batasMuat;
}

// ============================================================
// RENDER: panel sinkronisasi Roadside
// ============================================================

function ringkasStatusPesanan() {
  const peta = new Map();
  pesanan.forEach(function (o) {
    const k = o.statusAsli || "(tanpa status)";
    peta.set(k, (peta.get(k) || 0) + 1);
  });
  return [...peta.entries()].sort((a, b) => b[1] - a[1]);
}

function jumlahMenungguStatus() {
  const mulai = pengaturan.mulai;
  if (!mulai) return 0;
  return pesanan.filter(
    (o) =>
      o.waktu &&
      o.waktu >= mulai &&
      !o.batal &&
      !o.produksi &&
      !sudahDiproses.has(o.id),
  ).length;
}

function renderSinkron() {
  const el = $("panelSinkron");
  if (!el) return;

  let badge;
  let teks;
  if (galatPesanan) {
    badge = '<span class="badge badge-danger">Tidak terhubung</span>';
    teks = esc(galatPesanan);
  } else if (!pesananMuat || !pengaturanMuat || !menuMuat) {
    badge = '<span class="badge badge-warn">Menghubungkan...</span>';
    teks = "Memuat pesanan dari Roadside Angkringan.";
  } else if (!pengaturan.mulai) {
    badge = '<span class="badge badge-warn">Belum aktif</span>';
    teks = adalahOwner
      ? "Tentukan dulu dari tanggal berapa pesanan Roadside mulai mengurangi stok. Pesanan sebelum tanggal itu tidak akan dihitung."
      : "Owner perlu menentukan titik mulai sinkronisasi dulu sebelum pesanan Roadside mulai mengurangi stok.";
  } else {
    badge = sedangSinkron
      ? '<span class="badge badge-warn">Memproses...</span>'
      : '<span class="badge badge-ok">Terhubung</span>';
    teks =
      "Memproses pesanan sejak <strong>" +
      esc(tanggalPanjang(pengaturan.mulai)) +
      "</strong>. " +
      (terakhirSinkron
        ? "Terakhir dicek pukul " + esc(teksJam(terakhirSinkron)) + "."
        : "");
  }

  const aktif = !!pengaturan.mulai && !galatPesanan;
  const tombol =
    (galatPesanan
      ? '<button type="button" class="btn-garis kecil" data-aksi="hubungkan"><i class="fa-solid fa-link"></i> Hubungkan Roadside</button>'
      : authRoadside.currentUser
        ? '<button type="button" class="btn-garis kecil" data-aksi="putuskan"><i class="fa-solid fa-link-slash"></i> Putuskan Roadside</button>'
        : "") +
    (aktif
      ? '<button type="button" class="btn-garis kecil" data-aksi="sinkron"' +
        (sedangSinkron ? " disabled" : "") +
        '><i class="fa-solid fa-rotate"></i> Sinkronkan sekarang</button>'
      : "") +
    (adalahOwner && pesananMuat && pengaturanMuat
      ? '<button type="button" class="btn-garis kecil" data-aksi="mulai"><i class="fa-solid fa-calendar-day"></i> ' +
        (pengaturan.mulai ? "Ubah titik mulai" : "Atur titik mulai") +
        "</button>"
      : "");

  const statistik =
    pesananMuat && !galatPesanan
      ? '<div class="sinkron-statistik">' +
        "<div><span>Pesanan terbaca</span><strong>" +
        pesanan.length +
        " dari koleksi “" +
        esc(KONFIG_PESANAN.koleksi) +
        "”</strong></div>" +
        "<div><span>Diproses sesi ini</span><strong>" +
        jumlahSesi +
        " pesanan</strong></div>" +
        "<div><span>Menunggu status produksi</span><strong>" +
        jumlahMenungguStatus() +
        " pesanan</strong></div>" +
        '<div class="' +
        (tertunda.size + gagal.size ? "perlu" : "") +
        '"><span>Perlu perhatian</span><strong>' +
        (tertunda.size + gagal.size) +
        " pesanan</strong></div></div>"
      : "";

  let daftar = "";
  if (tertunda.size) {
    daftar +=
      '<div class="daftar-tertunda"><h3>Belum bisa diproses (menunggu resep)</h3>' +
      [...tertunda.values()]
        .slice(0, 8)
        .map(function (t) {
          return (
            '<div class="item-tertunda"><div><strong>' +
            esc(t.o.label) +
            "</strong> · " +
            esc(
              t.o.waktu
                ? tanggalPanjang(t.o.waktu) + " " + teksJam(t.o.waktu)
                : "–",
            ) +
            "<small>" +
            esc(t.rc.alasan) +
            ' Lengkapi di <a href="resep-menu.html">Resep &amp; Menu</a>, nanti diproses otomatis.</small></div>' +
            (adalahOwner
              ? '<button type="button" class="btn-garis kecil" data-aksi="lewati" data-id="' +
                esc(t.o.id) +
                '"><i class="fa-solid fa-forward"></i> Lewati</button>'
              : "") +
            "</div>"
          );
        })
        .join("") +
      (tertunda.size > 8
        ? '<p class="redup">+' + (tertunda.size - 8) + " pesanan lain.</p>"
        : "") +
      "</div>";
  }
  if (gagal.size) {
    daftar +=
      '<div class="daftar-tertunda"><h3>Gagal diproses</h3>' +
      [...gagal.values()]
        .slice(0, 5)
        .map(
          (g) =>
            '<div class="item-tertunda gagal"><div><strong>' +
            esc(g.o.label) +
            "</strong><small>" +
            esc(g.pesan) +
            "</small></div></div>",
        )
        .join("") +
      '<p class="redup">Klik “Sinkronkan sekarang” untuk mencoba lagi.</p></div>';
  }

  const status = ringkasStatusPesanan();
  const rincian =
    pesananMuat && !galatPesanan
      ? '<details class="rincian-status"><summary>Cara pesanan dibaca</summary><p>' +
        "Stok dikurangi saat status pesanan: " +
        KONFIG_PESANAN.statusProduksi
          .map((s) => "<code>" + esc(s) + "</code>")
          .join(" ") +
        (KONFIG_PESANAN.anggapProduksiTanpaStatus
          ? " (atau pesanan tanpa status)"
          : "") +
        ". Pesanan berstatus " +
        KONFIG_PESANAN.statusBatal
          .map((s) => "<code>" + esc(s) + "</code>")
          .join(" ") +
        " tidak pernah mengurangi stok.</p><p>Status yang terbaca di pesanan terbaru: " +
        (status.length
          ? status
              .map((s) => "<code>" + esc(s[0]) + "</code> (" + s[1] + ")")
              .join(" ")
          : "belum ada pesanan") +
        ".</p></details>"
      : "";

  el.innerHTML =
    '<div class="sinkron-kepala"><div><h2><i class="fa-solid fa-plug"></i> Sinkronisasi pesanan Roadside ' +
    badge +
    '</h2><p class="sinkron-teks">' +
    teks +
    '</p></div><div class="sinkron-aksi">' +
    tombol +
    "</div></div>" +
    statistik +
    daftar +
    rincian;
}

// ============================================================
// RENDER: total per bahan
// ============================================================

function renderPerBahan() {
  const panel = $("panelBahan");
  const ringkas = ringkasPerBahan(riwayatDalamPeriode());
  if (!ringkas.length) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const namaPeriode = {
    bulan: "bulan ini",
    7: "7 hari terakhir",
    30: "30 hari terakhir",
    semua: "semua catatan yang dimuat",
  };
  $("teksPeriodeBahan").textContent =
    "Dihitung dari catatan yang tidak dibatalkan, " +
    namaPeriode[filter.periode] +
    ".";

  const tampil = tampilSemuaBahan
    ? ringkas
    : ringkas.slice(0, TAMPIL_AWAL_BAHAN);
  $("daftarBahanPakai").innerHTML = tampil
    .map(function (b) {
      const bahan = petaBahan.get(b.bahanId);
      return (
        '<div class="bahan-pakai"><strong>' +
        esc(bahan ? bahan.nama : b.nama) +
        '</strong><p class="jumlah">' +
        esc(qty(b.total, b.satuan)) +
        "</p><small>Otomatis " +
        esc(qty(b.otomatis, b.satuan)) +
        " · Manual " +
        esc(qty(b.manual, b.satuan)) +
        "</small>" +
        (bahan
          ? "<small>Stok sekarang " +
            esc(qty(bahan.currentStock, bahan.satuan)) +
            "</small>"
          : "") +
        "</div>"
      );
    })
    .join("");

  const btn = $("btnSemuaBahan");
  btn.hidden = ringkas.length <= TAMPIL_AWAL_BAHAN;
  btn.textContent = tampilSemuaBahan
    ? "Tampilkan lebih sedikit"
    : "Lihat semua (" + ringkas.length + ")";
}

// ============================================================
// RENDER: riwayat
// ============================================================

function renderOpsiFilterBahan() {
  const pilih = $("filterBahan");
  const dipilih = filter.bahanId;
  const set = new Map();
  bahanSemua.forEach((b) => set.set(b.id, b.nama));
  riwayat.forEach((r) =>
    r.rincian.forEach(function (x) {
      if (x.bahanId && !set.has(x.bahanId)) set.set(x.bahanId, x.bahanNama);
    }),
  );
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

function htmlJenis(r) {
  if (r.jenis === "manual") {
    return (
      '<span class="badge badge-abu">Manual</span><small>' +
      esc(LABEL_KATEGORI[r.kategori] || "") +
      "</small>"
    );
  }
  return (
    '<span class="badge badge-info">Otomatis</span>' +
    (r.sumberPesanan
      ? "<small>Pesanan " + esc(r.sumberPesanan) + "</small>"
      : "")
  );
}

function ringkasMenu(r) {
  return r.items
    .map((it) => num(it.jumlah, 0) + "× " + it.nama + labelSuhu(it))
    .join(", ");
}

function htmlKeterangan(r) {
  const bagian = [];
  if (r.jenis === "manual" && r.kategori === "pesanan" && r.items.length) {
    bagian.push("<strong>" + esc(ringkasMenu(r)) + "</strong>");
    bagian.push(
      esc(
        "Pesanan manual" +
          (r.namaPelanggan ? " · " + r.namaPelanggan : "") +
          (r.totalHarga > 0 ? " · " + rp(r.totalHarga) : ""),
      ),
    );
  } else if (r.jenis === "manual") {
    bagian.push("<strong>" + esc(r.alasan || "–") + "</strong>");
  } else if (r.dilewati) {
    bagian.push(
      "<strong>" +
        esc(r.labelPesanan || "Pesanan") +
        "</strong> dilewati" +
        (r.alasan ? " · " + esc(r.alasan) : ""),
    );
  } else {
    bagian.push("<strong>" + esc(ringkasMenu(r) || "–") + "</strong>");
    if (r.labelPesanan) bagian.push(esc(r.labelPesanan));
  }
  const badge = [];
  if (r.adaKurang)
    badge.push('<span class="badge badge-warn">Stok kurang</span>');
  if (r.dilewati) badge.push('<span class="badge badge-abu">Dilewati</span>');
  if (r.batal)
    badge.push(
      '<span class="badge badge-danger">Dibatalkan</span>' +
        (r.batalAlasan ? " " + esc(r.batalAlasan) : ""),
    );
  if (badge.length) bagian.push(badge.join(""));
  return bagian.map((x) => '<span class="ket-baris">' + x + "</span>").join("");
}

function htmlBahan(r) {
  if (!r.rincian.length) return '<span class="redup">–</span>';
  const awal = r.rincian
    .slice(0, 2)
    .map(
      (x) =>
        '<span class="ket-baris"><strong>−' +
        esc(qty(x.jumlah, x.satuan)) +
        "</strong> " +
        esc(x.bahanNama) +
        "</span>",
    )
    .join("");
  const sisa = r.rincian.length - 2;
  return awal + (sisa > 0 ? "<small>+" + sisa + " bahan lagi</small>" : "");
}

function htmlOleh(r) {
  if (r.jenis === "otomatis")
    return (
      "Sistem Roadside" +
      (r.oleh ? "<small>disinkronkan " + esc(r.oleh) + "</small>" : "")
    );
  return r.oleh ? esc(r.oleh) : '<span class="redup">–</span>';
}

function htmlAksi(r) {
  const detail =
    '<button type="button" class="btn-ikon" data-aksi="detail" data-id="' +
    esc(r.id) +
    '" title="Lihat detail" aria-label="Lihat detail"><i class="fa-solid fa-eye"></i></button>';
  const batal =
    adalahOwner && !r.batal && !r.dilewati
      ? '<button type="button" class="btn-ikon bahaya" data-aksi="batal" data-id="' +
        esc(r.id) +
        '" title="Batalkan catatan" aria-label="Batalkan catatan"><i class="fa-solid fa-rotate-left"></i></button>'
      : "";
  const hapus = adalahOwner
    ? '<button type="button" class="btn-ikon bahaya" data-aksi="hapus" data-id="' +
      esc(r.id) +
      '" title="Hapus catatan" aria-label="Hapus catatan"><i class="fa-solid fa-trash-can"></i></button>'
    : "";
  return '<div class="aksi-baris">' + detail + batal + hapus + "</div>";
}

function htmlCekBaris(r) {
  return (
    '<input type="checkbox" class="cek-pilih" data-pilih="' +
    esc(r.id) +
    '" aria-label="Pilih catatan"' +
    (terpilih.has(r.id) ? " checked" : "") +
    " />"
  );
}

// Bar aksi untuk catatan yang dicentang
function renderBarPilih() {
  const bar = $("barPilih");
  if (!bar) return;
  const n = terpilih.size;
  bar.hidden = !adalahOwner || n === 0;
  $("jumlahPilih").textContent = n + " catatan dipilih";
}

function perbaruiCekSemua() {
  const cs = $("cekSemua");
  if (!cs) return;
  const daftar = riwayatTerfilter();
  const n = daftar.filter((r) => terpilih.has(r.id)).length;
  cs.checked = daftar.length > 0 && n === daftar.length;
  cs.indeterminate = n > 0 && n < daftar.length;
}

function renderDaftar() {
  const area = $("areaDaftar");
  renderBarPilih();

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
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-mug-hot"></i></div>' +
      "<h3>Belum ada catatan penggunaan</h3>" +
      "<p>Pesanan Roadside yang sudah diproduksi akan tercatat otomatis di sini setelah sinkronisasi aktif. Pemakaian lain bisa dicatat manual.</p>" +
      '<div class="aksi"><button type="button" class="btn-utama" data-aksi="tambah"><i class="fa-solid fa-pen-to-square"></i> Catat Penggunaan Manual</button></div></div>';
    $("infoJumlah").textContent = "";
    $("btnMuatLagi").hidden = true;
    return;
  }

  const daftar = riwayatTerfilter();
  $("btnMuatLagi").hidden = riwayat.length < batasMuat;

  if (daftar.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-magnifying-glass"></i></div>' +
      "<h3>Tidak ada catatan yang cocok</h3><p>Coba ubah kata kunci, jenis, bahan, atau periode di atas.</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const barisTabel = daftar
    .map(
      (r) =>
        '<tr class="' +
        (r.batal ? "batal" : "") +
        '">' +
        (adalahOwner
          ? '<td class="kol-pilih">' + htmlCekBaris(r) + "</td>"
          : "") +
        "<td>" +
        esc(teksTanggal(r)) +
        (r.tanggal ? "<small>" + esc(teksJam(r.tanggal)) + "</small>" : "") +
        '</td><td class="sel-dua">' +
        htmlJenis(r) +
        '</td><td class="sel-dua">' +
        htmlKeterangan(r) +
        "</td><td>" +
        htmlBahan(r) +
        "</td><td>" +
        htmlOleh(r) +
        "</td><td>" +
        htmlAksi(r) +
        "</td></tr>",
    )
    .join("");

  const kartuHp = daftar
    .map(function (r) {
      const judul =
        r.jenis === "manual"
          ? LABEL_KATEGORI[r.kategori] || "Penggunaan manual"
          : r.dilewati
            ? "Pesanan dilewati"
            : ringkasMenu(r) || "Pesanan";
      return (
        '<article class="kartu-pakai ' +
        (r.batal ? "batal" : "") +
        '"><div class="kartu-pakai-atas">' +
        (adalahOwner
          ? '<span class="kol-pilih">' + htmlCekBaris(r) + "</span>"
          : "") +
        "<div><strong>" +
        esc(judul) +
        "</strong><small>" +
        esc(teksTanggal(r)) +
        (r.tanggal ? " · " + esc(teksJam(r.tanggal)) : "") +
        "</small></div>" +
        (r.rincian.length
          ? '<span class="minus">−' +
            esc(
              r.rincian.length === 1
                ? qty(r.rincian[0].jumlah, r.rincian[0].satuan)
                : r.rincian.length + " bahan",
            ) +
            "</span>"
          : "") +
        '</div><p class="kartu-pakai-ket">' +
        htmlJenis(r) +
        (r.jenis === "manual" && r.alasan ? " " + esc(r.alasan) : "") +
        (r.batal ? ' <span class="badge badge-danger">Dibatalkan</span>' : "") +
        (r.adaKurang
          ? ' <span class="badge badge-warn">Stok kurang</span>'
          : "") +
        "</p>" +
        htmlAksi(r) +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus"><table class="tabel tabel-pakai"><thead><tr>' +
    (adalahOwner
      ? '<th class="kol-pilih"><input type="checkbox" id="cekSemua" class="cek-pilih" aria-label="Pilih semua yang tampil" /></th>'
      : "") +
    "<th>Tanggal</th><th>Jenis</th><th>Keterangan</th><th>Bahan terpakai</th><th>Dicatat oleh</th><th class='kanan'>Aksi</th>" +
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
    " catatan yang dimuat.";
  perbaruiCekSemua();
}

function renderSemua() {
  const siap = bahanMuat && riwayatMuat && !galatMuat;
  if (siap) {
    renderRingkasan();
    renderPerBahan();
    renderOpsiFilterBahan();
  } else {
    $("ringkasan").innerHTML = "";
    $("panelBahan").hidden = true;
    $("catatanRingkasan").hidden = true;
  }
  renderSinkron();
  renderDaftar();
}

// ============================================================
// DETAIL
// ============================================================

function bukaDetail(r) {
  const meta = [];
  meta.push([
    "Tanggal",
    r.tanggal ? tanggalPanjang(r.tanggal) + ", " + teksJam(r.tanggal) : "–",
  ]);
  meta.push([
    "Jenis",
    r.jenis === "manual"
      ? "Manual · " + (LABEL_KATEGORI[r.kategori] || "–")
      : "Otomatis · pesanan " + (r.labelPesanan || r.orderId),
  ]);
  meta.push([
    r.jenis === "manual" ? "Dicatat oleh" : "Disinkronkan oleh",
    r.oleh || "–",
  ]);
  if (r.jenis === "manual" && r.kategori === "pesanan") {
    if (r.namaPelanggan) meta.push(["Atas nama", r.namaPelanggan]);
    if (r.totalHarga > 0) meta.push(["Total pesanan", rp(r.totalHarga)]);
  } else if (r.jenis === "manual") {
    meta.push(["Alasan", r.alasan || "–"]);
  }
  if (r.jenis === "otomatis" && r.sumberPesanan)
    meta.push(["Sumber pesanan", r.sumberPesanan]);

  let html =
    '<div class="detail-meta">' +
    meta
      .map(
        (m) =>
          "<div><span>" +
          esc(m[0]) +
          "</span><strong>" +
          esc(m[1]) +
          "</strong></div>",
      )
      .join("") +
    "</div>";

  if (r.batal) {
    html +=
      '<div class="detail-peringatan merah"><strong>Dibatalkan.</strong> ' +
      (r.batalAlasan ? esc(r.batalAlasan) : "Stok sudah dikembalikan.") +
      "</div>";
  }
  if (r.dilewati) {
    html +=
      '<div class="detail-peringatan">Pesanan ini dilewati oleh owner' +
      (r.alasan ? ": " + esc(r.alasan) : "") +
      ". Stok tidak dikurangi.</div>";
  }

  if (r.items.length) {
    html +=
      '<div class="detail-blok"><h3>Perhitungan per menu</h3>' +
      r.items
        .map(
          (it) =>
            '<div class="detail-menu"><strong>' +
            esc(num(it.jumlah, 0) + "× " + it.nama + labelSuhu(it)) +
            ' <span class="redup">(resep v' +
            it.versi +
            ")" +
            (it.subtotal > 0
              ? " · " +
                esc(
                  rp(it.harga) +
                    " × " +
                    num(it.jumlah, 0) +
                    " = " +
                    rp(it.subtotal),
                )
              : "") +
            "</span></strong><ul>" +
            it.bahan
              .map(
                (b) =>
                  "<li>" +
                  esc(b.bahanNama) +
                  ": " +
                  esc(num(it.jumlah, 0)) +
                  " × " +
                  esc(teksJumlah(b.perPorsi, b.satuan)) +
                  " = <strong>" +
                  esc(qty(b.total, b.satuan)) +
                  "</strong></li>",
              )
              .join("") +
            "</ul></div>",
        )
        .join("") +
      "</div>";
  }

  if (r.rincian.length) {
    html +=
      '<div class="detail-blok"><h3>Total bahan terpakai</h3>' +
      '<div class="tabel-bungkus"><table class="tabel"><thead><tr><th>Bahan</th><th class="kanan">Terpakai</th><th class="kanan">Stok</th></tr></thead><tbody>' +
      r.rincian
        .map(
          (x) =>
            "<tr><td>" +
            esc(x.bahanNama) +
            '</td><td class="kanan"><strong>−' +
            esc(qty(x.jumlah, x.satuan)) +
            '</strong></td><td class="kanan">' +
            esc(qty(x.stokSebelum, x.satuan)) +
            ' <i class="fa-solid fa-arrow-right-long panah"></i> <strong>' +
            esc(qty(x.stokSesudah, x.satuan)) +
            "</strong>" +
            (x.kurang > 0
              ? '<small class="salah" style="color:var(--danger)">stok kurang ' +
                esc(qty(x.kurang, x.satuan)) +
                "</small>"
              : "") +
            "</td></tr>",
        )
        .join("") +
      "</tbody></table></div></div>";
  }

  if (r.adaKurang) {
    html +=
      '<div class="detail-peringatan">Stok tercatat lebih kecil dari pemakaian, jadi stok dikunci di 0. Cek lewat Stock Opname supaya stok sesuai kondisi fisik.</div>';
  }
  if (r.hilang.length) {
    html +=
      '<div class="detail-peringatan">Bahan ini ada di resep tetapi sudah dihapus dari Bahan Baku, jadi tidak dikurangi: ' +
      esc(r.hilang.join(", ")) +
      ".</div>";
  }

  $("isiDetail").innerHTML = html;
  $("dlgDetail").showModal();
}

// ============================================================
// FORM PENGGUNAAN MANUAL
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
  ["tanggal", "kategori", "alasan"].forEach((k) => setGalat(k, ""));
  setGalatBaris("");
  document
    .querySelectorAll(".baris-pakai.ganda, .baris-pakai.lebih")
    .forEach((el) => el.classList.remove("ganda", "lebih"));
}

function barisBaru() {
  penghitungBaris += 1;
  return { k: penghitungBaris, bahanId: "", jumlah: "", satuan: "" };
}

function elBaris(k) {
  return document.querySelector('.baris-pakai[data-k="' + k + '"]');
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

function renderBarisPakai() {
  const opsiBahan = htmlOpsiBahan();
  $("barisPakai").innerHTML = barisPakai
    .map(
      (r) =>
        '<div class="baris-pakai" data-k="' +
        r.k +
        '"><select data-f="bahan" aria-label="Bahan">' +
        opsiBahan +
        "</select>" +
        '<input type="number" data-f="jumlah" min="0" step="any" inputmode="decimal" placeholder="Jumlah" aria-label="Jumlah dipakai" value="' +
        esc(r.jumlah) +
        '" />' +
        '<select data-f="satuan" aria-label="Satuan"></select>' +
        '<button type="button" class="btn-ikon bahaya" data-f="hapus" title="Hapus baris" aria-label="Hapus baris"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="info-baris" data-f="info"></div></div>',
    )
    .join("");

  barisPakai.forEach(function (r) {
    elBaris(r.k).querySelector('[data-f="bahan"]').value = r.bahanId;
    perbaruiBaris(r, true);
  });
  perbaruiPreview();
}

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
  el.classList.remove("lebih");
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
    if (dasar > bahan.currentStock + 1e-9) {
      el.classList.add("lebih");
      html +=
        ' <span class="salah">· melebihi stok. Periksa jumlah/satuan, atau koreksi stok lewat Stock Opname.</span>';
    } else {
      html +=
        " − " +
        esc(qty(dasar, bahan.satuan)) +
        " = <strong>" +
        esc(qty(bahan.currentStock - dasar, bahan.satuan)) +
        "</strong>";
    }
  }
  info.innerHTML = html;
}

function itemDariBaris() {
  const items = [];
  barisPakai.forEach(function (r) {
    const bahan = petaBahan.get(r.bahanId);
    const jumlah = parseFloat(r.jumlah);
    if (bahan && jumlah > 0) items.push({ bahan: bahan, jumlah: jumlah });
  });
  return items;
}

function perbaruiPreview() {
  const n = itemDariBaris().length;
  $("preview").innerHTML = n
    ? "<strong>" + n + " bahan</strong> akan dikurangi dari stok."
    : "Pilih bahan dan isi jumlah. Setelah disimpan, stok bahan otomatis berkurang.";
}

function bukaForm() {
  if (!bahanMuat || !riwayatMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!bahanSemua.some((b) => b.aktif)) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }
  bersihkanGalat();
  $("formPakai").reset();
  $("fTanggal").value = teksHariIni();
  $("fTanggal").max = teksHariIni();
  $("infoPencatat").innerHTML =
    '<i class="fa-solid fa-user-check"></i> Dicatat atas nama <strong>' +
    esc(namaPengguna) +
    "</strong>. Nama ini tersimpan otomatis di catatan.";
  barisPakai = [barisBaru()];
  renderBarisPakai();
  $("dlgPakai").showModal();
}

function validasiForm() {
  bersihkanGalat();
  let ok = true;

  const tanggal = $("fTanggal").value;
  if (!tanggal) {
    setGalat("tanggal", "Isi tanggal penggunaan.");
    ok = false;
  } else if (tanggal > teksHariIni()) {
    setGalat("tanggal", "Tanggal penggunaan tidak boleh di masa depan.");
    ok = false;
  }

  const kategori = $("fKategori").value;
  if (!LABEL_KATEGORI[kategori]) {
    setGalat("kategori", "Pilih keperluan penggunaan.");
    ok = false;
  }

  const alasan = $("fAlasan").value.trim();
  if (alasan.length < 3) {
    setGalat("alasan", "Alasan wajib diisi (minimal 3 karakter).");
    ok = false;
  } else if (alasan.length > 200) {
    setGalat("alasan", "Alasan maksimal 200 karakter.");
    ok = false;
  }

  const items = [];
  const dipakai = new Set();
  const ganda = [];
  const lebih = [];
  let pesan = "";
  barisPakai.forEach(function (r) {
    if (!r.bahanId && r.jumlah.trim() === "") return;
    const bahan = petaBahan.get(r.bahanId);
    if (!bahan) {
      pesan = pesan || "Pilih bahan untuk setiap baris.";
      return;
    }
    if (!bahan.aktif) {
      pesan = pesan || bahan.nama + " sudah nonaktif, jadi tidak bisa dipakai.";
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
          " terlalu besar. Periksa angka dan satuannya.";
      return;
    }
    if (dasar > bahan.currentStock + 1e-9) {
      lebih.push(r.k);
      pesan =
        pesan ||
        "Jumlah " +
          bahan.nama +
          " melebihi stok (" +
          qty(bahan.currentStock, bahan.satuan) +
          ").";
      return;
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
    });
  });
  if (!pesan && items.length === 0)
    pesan = "Tambahkan minimal satu bahan yang dipakai.";
  if (items.length > MAKS_BARIS)
    pesan = "Maksimal " + MAKS_BARIS + " bahan per catatan.";
  if (pesan) {
    setGalatBaris(pesan);
    ganda.forEach((k) => elBaris(k) && elBaris(k).classList.add("ganda"));
    lebih.forEach((k) => elBaris(k) && elBaris(k).classList.add("lebih"));
    ok = false;
  }

  if (!ok) {
    const pertama = document.querySelector(".ada-galat");
    if (pertama) pertama.scrollIntoView({ block: "center" });
    return null;
  }
  return { tanggal: tanggal, kategori: kategori, alasan: alasan, items: items };
}

async function simpanManual(e) {
  e.preventDefault();
  const data = validasiForm();
  if (!data) return;

  const btn = $("btnSimpan");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

  try {
    const tanggal = Timestamp.fromDate(tanggalDariInput(data.tanggal));
    await runTransaction(db, async function (tx) {
      // 1) Baca semua bahan dulu (aturan Firestore: baca sebelum tulis)
      const refs = data.items.map((it) => doc(koleksiBahan, it.bahanId));
      const snaps = [];
      for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

      const rincian = [];
      const tulis = [];
      snaps.forEach(function (snap, i) {
        const it = data.items[i];
        if (!snap.exists())
          throw galat(it.bahanNama + " sudah dihapus dari Bahan Baku.");
        const x = snap.data();
        if (x.aktif === false)
          throw galat(
            it.bahanNama + " sudah dinonaktifkan, jadi tidak bisa dipakai.",
          );
        const sebelum = Number(x.currentStock) || 0;
        if (sebelum + 1e-9 < it.jumlah)
          throw galat(
            "Stok " +
              it.bahanNama +
              " sekarang " +
              qty(sebelum, it.satuan) +
              ", tidak cukup untuk " +
              qty(it.jumlah, it.satuan) +
              ". Koreksi stok lewat Stock Opname.",
          );
        const sesudah = Math.max(0, bulat(sebelum - it.jumlah, 6));
        rincian.push({
          bahanId: it.bahanId,
          bahanNama: it.bahanNama,
          satuan: it.satuan,
          jumlah: it.jumlah,
          stokSebelum: sebelum,
          stokSesudah: sesudah,
          kurang: 0,
          hargaPerSatuan: hargaModalBahan(x),
        });
        tulis.push({ ref: refs[i], sesudah: sesudah });
      });

      // 2) Tulis: stok bahan + catatan
      tulis.forEach((t) =>
        tx.update(t.ref, {
          currentStock: t.sesudah,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        }),
      );
      tx.set(doc(koleksiUsage), {
        jenis: "manual",
        tanggal: tanggal,
        kategori: data.kategori,
        alasan: data.alasan,
        items: [],
        rincian: rincian,
        hilang: [],
        dilewati: false,
        adaKurang: false,
        batal: false,
        createdAt: serverTimestamp(),
        createdBy: uid,
        createdByNama: namaPengguna,
      });
    });

    $("dlgPakai").close();
    tampilkanToast(
      data.items.length + " bahan berhasil dicatat, stok sudah berkurang.",
    );
  } catch (err) {
    console.error("Gagal menyimpan penggunaan:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// PESANAN MANUAL (pilih menu -> harga otomatis -> stok berkurang)
// ============================================================

function menuUntukPesanan() {
  return menuSemua
    .filter(
      (m) =>
        !m.contoh && m.aktif && m.resep.some((r) => r.bahanId && r.jumlah > 0),
    )
    .sort(bandingNama);
}

function cariMenuPesanan(docId) {
  return menuSemua.find((m) => m.docId === docId) || null;
}

function jumlahPesananBulat(teks) {
  const n = Number(teks);
  return isFinite(n) && n >= 1 && n <= 1000 && Number.isInteger(n) ? n : 0;
}

function barisPesananBaru() {
  penghitungPesanan += 1;
  return { k: penghitungPesanan, menuId: "", jumlah: "1" };
}

function elBarisPesanan(k) {
  return document.querySelector('.baris-pesanan[data-k="' + k + '"]');
}

function setGalatBarisPesanan(pesan) {
  $("galatBarisPesanan").hidden = !pesan;
  $("galatBarisPesanan").textContent = pesan || "";
}

function bersihkanGalatPesanan() {
  setGalat("tanggalPesanan", "");
  setGalat("namaPesanan", "");
  setGalatBarisPesanan("");
  document
    .querySelectorAll(".baris-pesanan.ganda, .baris-pesanan.salah-jumlah")
    .forEach((el) => el.classList.remove("ganda", "salah-jumlah"));
}

function renderBarisPesanan() {
  const daftar = menuUntukPesanan();
  const opsi =
    '<option value="">Pilih menu...</option>' +
    daftar
      .map(
        (m) =>
          '<option value="' +
          esc(m.docId) +
          '">' +
          esc(m.nama) +
          " — " +
          esc(rp(m.hargaJual)) +
          "</option>",
      )
      .join("");

  $("barisPesanan").innerHTML = barisPesanan
    .map(
      (r) =>
        '<div class="baris-pesanan" data-k="' +
        r.k +
        '"><select data-f="menu" aria-label="Menu">' +
        opsi +
        "</select>" +
        '<input type="number" data-f="jumlah" min="1" max="1000" step="1" inputmode="numeric" placeholder="Jumlah" aria-label="Jumlah porsi" value="' +
        esc(r.jumlah) +
        '" />' +
        '<button type="button" class="btn-ikon bahaya" data-f="hapus" title="Hapus baris" aria-label="Hapus baris"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="info-baris" data-f="info"></div></div>',
    )
    .join("");

  barisPesanan.forEach(function (r) {
    const el = elBarisPesanan(r.k);
    if (!el) return;
    el.querySelector('[data-f="menu"]').value = r.menuId;
    // menu yang tadinya dipilih lalu hilang/nonaktif -> kosongkan pilihan
    if (el.querySelector('[data-f="menu"]').value !== r.menuId) r.menuId = "";
    perbaruiBarisPesanan(r);
  });
  perbaruiRingkasPesanan();
}

function perbaruiBarisPesanan(r) {
  const el = elBarisPesanan(r.k);
  if (!el) return;
  const info = el.querySelector('[data-f="info"]');
  const m = r.menuId ? cariMenuPesanan(r.menuId) : null;
  if (!m) {
    info.innerHTML = "";
    return;
  }
  const jml = jumlahPesananBulat(r.jumlah);
  let html = "Harga <strong>" + esc(rp(m.hargaJual)) + "</strong> per porsi";
  if (jml > 0)
    html +=
      " × " +
      esc(num(jml, 0)) +
      " = <strong>" +
      esc(rp(m.hargaJual * jml)) +
      "</strong>";
  if (!(m.hargaJual > 0))
    html +=
      ' <span class="salah">· harga menu masih Rp 0. Cek di Resep &amp; Menu.</span>';
  info.innerHTML = html;
}

// Baris yang sudah lengkap -> [{ menuId, nama, jumlah }]
function itemPesananDariBaris() {
  const items = [];
  barisPesanan.forEach(function (r) {
    const m = r.menuId ? cariMenuPesanan(r.menuId) : null;
    const jml = jumlahPesananBulat(r.jumlah);
    if (m && jml > 0)
      items.push({ menuId: m.docId, nama: m.nama, jumlah: jml });
  });
  return items;
}

function totalHargaPesanan(items) {
  let total = 0;
  items.forEach(function (it) {
    const m = cariMenuPesanan(it.menuId);
    total += (m ? m.hargaJual : 0) * it.jumlah;
  });
  return bulat(total, 2);
}

function perbaruiRingkasPesanan() {
  const box = $("ringkasPesanan");
  const items = itemPesananDariBaris();
  if (!items.length) {
    box.innerHTML =
      "Pilih menu dan jumlah. Setelah disimpan, bahan baku otomatis berkurang sesuai resep.";
    return;
  }
  const rc = rencanaPesanan(
    { id: "manual", items: items },
    menuSemua,
    petaBahan,
  );
  let html =
    '<div class="ringkas-pesanan-total"><span>Total pesanan</span><strong>' +
    esc(rp(totalHargaPesanan(items))) +
    "</strong></div>";
  if (!rc.ok) {
    html += '<span class="salah">' + esc(rc.alasan) + "</span>";
    box.innerHTML = html;
    return;
  }
  html +=
    "<strong>Bahan yang akan dikurangi:</strong>" +
    '<ul class="ringkas-pesanan-bahan">';
  rc.total.forEach(function (jumlah, bahanId) {
    const b = petaBahan.get(bahanId);
    if (!b) {
      html +=
        '<li><span class="salah">Bahan sudah dihapus dari Bahan Baku, dilewati.</span></li>';
      return;
    }
    const sesudah = bulat(b.currentStock - jumlah, 6);
    html +=
      "<li>" +
      esc(b.nama) +
      ": −" +
      esc(qty(jumlah, b.satuan)) +
      " (stok " +
      esc(qty(b.currentStock, b.satuan)) +
      " → " +
      (sesudah < 0
        ? '<span class="salah">kurang ' +
          esc(qty(-sesudah, b.satuan)) +
          ", stok jadi 0</span>"
        : "<strong>" + esc(qty(sesudah, b.satuan)) + "</strong>") +
      ")</li>";
  });
  html += "</ul>";
  box.innerHTML = html;
}

function bukaPesanan() {
  if (!bahanMuat || !menuMuat || !riwayatMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!menuUntukPesanan().length) {
    tampilkanToast(
      "Belum ada menu yang punya resep. Lengkapi dulu di halaman Resep & Menu.",
    );
    return;
  }
  bersihkanGalatPesanan();
  $("formPesanan").reset();
  $("fTanggalPesanan").value = teksHariIni();
  $("fTanggalPesanan").max = teksHariIni();
  $("infoPencatatPesanan").innerHTML =
    '<i class="fa-solid fa-user-check"></i> Dicatat atas nama <strong>' +
    esc(namaPengguna) +
    "</strong>. Nama ini tersimpan otomatis di catatan.";
  barisPesanan = [barisPesananBaru()];
  renderBarisPesanan();
  $("dlgPesanan").showModal();
}

function validasiPesanan() {
  bersihkanGalatPesanan();
  let ok = true;

  const tgl = $("fTanggalPesanan").value;
  if (!tgl) {
    setGalat("tanggalPesanan", "Tanggal wajib diisi.");
    ok = false;
  } else if (tgl > teksHariIni()) {
    setGalat("tanggalPesanan", "Tanggal tidak boleh di masa depan.");
    ok = false;
  }

  const items = [];
  let pesanBaris = "";
  barisPesanan.forEach(function (r) {
    const el = elBarisPesanan(r.k);
    if (!r.menuId) {
      if (el) el.classList.add("ganda");
      pesanBaris = pesanBaris || "Pilih menu untuk setiap baris.";
      return;
    }
    if (!jumlahPesananBulat(r.jumlah)) {
      if (el) el.classList.add("salah-jumlah");
      pesanBaris =
        pesanBaris || "Jumlah harus bilangan bulat antara 1 dan 1000.";
      return;
    }
  });
  itemPesananDariBaris().forEach((it) => items.push(it));
  if (!pesanBaris && !items.length) pesanBaris = "Tambahkan minimal satu menu.";
  if (pesanBaris) {
    setGalatBarisPesanan(pesanBaris);
    ok = false;
  }
  if (!ok) return null;

  const rc = rencanaPesanan(
    { id: "manual", items: items },
    menuSemua,
    petaBahan,
  );
  if (!rc.ok) {
    setGalatBarisPesanan(rc.alasan);
    return null;
  }
  return {
    tanggal: tgl,
    nama: $("fNamaPesanan").value.trim(),
    items: items,
    rc: rc,
  };
}

// Simpan: stok dibaca ulang di dalam transaksi, lalu stok + catatan
// ditulis bersamaan (sama seperti simpanOtomatis).
async function simpanPesananManual(e) {
  e.preventDefault();
  if (sedangSimpanPesanan) return;
  const data = validasiPesanan();
  if (!data) return;

  const btn = $("btnSimpanPesanan");
  const teksAsli = btn.innerHTML;
  sedangSimpanPesanan = true;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

  try {
    const tanggal = Timestamp.fromDate(tanggalDariInput(data.tanggal));
    const rc = data.rc;
    const idBahan = [...rc.total.keys()];

    // Snapshot harga menu saat dicatat
    const itemsSimpan = rc.items.map(function (it) {
      const m = cariMenuPesanan(it.menuId);
      const harga = m ? m.hargaJual : 0;
      return Object.assign({}, it, {
        harga: harga,
        subtotal: bulat(harga * it.jumlah, 2),
      });
    });
    const totalHarga = bulat(
      itemsSimpan.reduce((s, it) => s + it.subtotal, 0),
      2,
    );

    await runTransaction(db, async function (tx) {
      const refs = idBahan.map((id) => doc(koleksiBahan, id));
      const snaps = [];
      for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

      const rincian = [];
      const hilang = [];
      const tulis = [];
      snaps.forEach(function (snap, i) {
        const id = idBahan[i];
        const jumlah = rc.total.get(id);
        const cadangan = petaBahan.get(id);
        if (!snap.exists()) {
          hilang.push(cadangan ? cadangan.nama : id);
          return;
        }
        const x = snap.data();
        const sebelum = Number(x.currentStock) || 0;
        const sesudah = Math.max(0, bulat(sebelum - jumlah, 6));
        rincian.push({
          bahanId: id,
          bahanNama: String(x.nama || (cadangan && cadangan.nama) || id),
          satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
          jumlah: jumlah,
          stokSebelum: sebelum,
          stokSesudah: sesudah,
          kurang: Math.max(0, bulat(jumlah - sebelum, 6)),
          hargaPerSatuan: hargaModalBahan(x),
        });
        tulis.push({ ref: refs[i], sesudah: sesudah });
      });

      if (!rincian.length)
        throw galat(
          "Semua bahan di resep pesanan ini sudah dihapus dari Bahan Baku.",
        );

      tulis.forEach((t) =>
        tx.update(t.ref, {
          currentStock: t.sesudah,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        }),
      );
      tx.set(doc(koleksiUsage), {
        jenis: "manual",
        kategori: "pesanan",
        alasan: "Pesanan manual" + (data.nama ? " · " + data.nama : ""),
        namaPelanggan: data.nama,
        tanggal: tanggal,
        items: itemsSimpan,
        totalHarga: totalHarga,
        rincian: rincian,
        hilang: hilang,
        dilewati: false,
        adaKurang: rincian.some((r) => r.kurang > 0),
        batal: false,
        createdAt: serverTimestamp(),
        createdBy: uid,
        createdByNama: namaPengguna,
      });
    });

    $("dlgPesanan").close();
    tampilkanToast(
      "Pesanan manual (" +
        rp(totalHarga) +
        ") tercatat, stok bahan sudah berkurang.",
    );
  } catch (err) {
    console.error("Gagal menyimpan pesanan manual:", err);
    tampilkanToast(err && err.pesan ? err.pesan : pesanGalatFirebase(err));
  } finally {
    sedangSimpanPesanan = false;
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// SCAN FOTO CATATAN
// ============================================================

let fotoSiap = null; // { dataUrl, base64, mimeType }
let hasilFoto = null; // { adaTulisan, tanggal, baris[] } dari AI
let susunanFoto = null; // hasil susunHasil()
let sedangBacaFoto = false;
let modulFoto = null;

const IKON_STATUS = {
  menu: ["fa-mug-hot", "ok"],
  bahan: ["fa-flask", "ok"],
  "tanpa-resep": ["fa-triangle-exclamation", "warn"],
  "tidak-dikenal": ["fa-circle-question", "bahaya"],
  "satuan-salah": ["fa-triangle-exclamation", "warn"],
  kosong: ["fa-circle-question", "bahaya"],
};

function setGalatFoto(pesan) {
  const el = $("galatFoto");
  el.textContent = pesan || "";
  el.hidden = !pesan;
}

function aturLangkahFoto(langkah) {
  $("langkahFoto1").hidden = langkah !== 1;
  $("langkahFoto2").hidden = langkah !== 2;
  $("btnFotoBaca").hidden = langkah !== 1;
  $("btnFotoUlang").hidden = langkah !== 2;
  $("btnFotoPakai").hidden = langkah !== 2;
}

function bukaFoto() {
  if (!bahanMuat || !menuMuat || !riwayatMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!bahanSemua.some((b) => b.aktif)) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }
  fotoSiap = null;
  hasilFoto = null;
  susunanFoto = null;
  setGalatFoto("");
  $("fotoPreview").hidden = true;
  $("fotoImg").removeAttribute("src");
  $("inputFotoKamera").value = "";
  $("inputFotoGaleri").value = "";
  $("btnFotoBaca").disabled = true;
  aturLangkahFoto(1);
  $("dlgFoto").showModal();
}

async function muatModulFoto() {
  if (!modulFoto) modulFoto = await import("./core/baca-foto.js");
  return modulFoto;
}

async function fotoDipilih(file) {
  if (!file) return;
  setGalatFoto("");
  $("btnFotoBaca").disabled = true;
  try {
    const m = await muatModulFoto();
    fotoSiap = await m.siapkanFoto(file);
    $("fotoImg").src = fotoSiap.dataUrl;
    $("fotoPreview").hidden = false;
    $("btnFotoBaca").disabled = false;
  } catch (err) {
    fotoSiap = null;
    $("fotoPreview").hidden = true;
    setGalatFoto(err && err.message ? err.message : "Foto tidak bisa dibuka.");
  }
}

function htmlBarisFoto(b) {
  const ik = IKON_STATUS[b.status] || IKON_STATUS["tidak-dikenal"];
  let isi = "";
  if (b.status === "menu") {
    isi =
      "<strong>" +
      esc(b.nama) +
      " ×" +
      esc(num(b.jumlah, Number.isInteger(b.jumlah) ? 0 : 1)) +
      "</strong>" +
      '<span class="foto-bahan">' +
      b.bahan
        .map((x) => esc(x.nama) + " " + esc(teksJumlah(x.jumlah, x.satuan)))
        .join(" · ") +
      "</span>";
  } else if (b.status === "bahan") {
    isi =
      "<strong>" +
      esc(b.nama) +
      " " +
      esc(teksJumlah(b.jumlah, b.satuan)) +
      "</strong>";
  } else {
    isi =
      '<span class="foto-alasan">' +
      esc(b.alasan || "Tidak dikenali.") +
      "</span>";
  }
  const cek =
    (b.ragu
      ? '<span class="foto-ragu">Periksa lagi, kurang yakin</span>'
      : "") +
    (b.adaPecahan ? '<span class="foto-ragu">Jumlah porsi pecahan</span>' : "");
  return (
    '<li class="foto-baris ' +
    ik[1] +
    '"><i class="fa-solid ' +
    ik[0] +
    '"></i><div>' +
    '<div class="foto-teks">Tertulis: <q>' +
    esc(b.teks || "–") +
    "</q></div>" +
    isi +
    cek +
    "</div></li>"
  );
}

function renderHasilFoto() {
  const s = susunanFoto;
  const dikenal = s.baris.filter(
    (b) => b.status === "menu" || b.status === "bahan",
  ).length;
  const gagal = s.baris.length - dikenal;

  let html =
    '<p class="foto-ringkas"><strong>' +
    dikenal +
    " baris dikenali</strong>" +
    (gagal
      ? ', <span class="salah">' + gagal + " tidak bisa dipakai</span>"
      : "") +
    ".</p>";

  html +=
    '<ul class="foto-daftar">' + s.baris.map(htmlBarisFoto).join("") + "</ul>";

  if (s.gabung.length) {
    html +=
      '<h3 class="foto-judul">Stok yang akan berkurang</h3><div class="foto-tabel">';
    s.gabung.forEach(function (g) {
      const lebih = g.dasar > g.bahan.currentStock + 1e-9;
      html +=
        '<div class="foto-tabel-baris' +
        (lebih ? " lebih" : "") +
        '"><span>' +
        esc(g.bahan.nama) +
        "</span>" +
        "<span>− " +
        esc(qty(g.dasar, g.bahan.satuan)) +
        "</span>" +
        "<span>" +
        esc(qty(g.bahan.currentStock, g.bahan.satuan)) +
        " → " +
        (lebih
          ? '<b class="salah">stok kurang</b>'
          : "<b>" +
            esc(qty(g.bahan.currentStock - g.dasar, g.bahan.satuan)) +
            "</b>") +
        "</span></div>";
    });
    html += "</div>";
  }
  if (s.gabung.length > MAKS_BARIS) {
    html +=
      '<p class="galat-umum">Maksimal ' +
      MAKS_BARIS +
      " bahan per catatan. Sisanya perlu dicatat terpisah.</p>";
  }
  s.peringatan.forEach(function (p) {
    html +=
      '<p class="foto-peringatan"><i class="fa-solid fa-triangle-exclamation"></i> ' +
      esc(p) +
      "</p>";
  });
  html +=
    '<p class="catatan-foto-tips"><i class="fa-solid fa-circle-info"></i> Hasil bacaan AI bisa keliru, terutama tulisan tangan. ' +
    "Di form berikutnya setiap bahan dan jumlah masih bisa diubah sebelum disimpan. " +
    "Kalau penjualan yang sama sudah masuk otomatis dari Roadside, jangan dicatat lagi lewat foto supaya stok tidak terpotong dua kali.</p>";

  $("hasilFoto").innerHTML = html;
  $("btnFotoPakai").disabled = s.gabung.length === 0;
}

async function prosesBacaFoto() {
  if (!fotoSiap || sedangBacaFoto) return;
  sedangBacaFoto = true;
  const btn = $("btnFotoBaca");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Membaca...';
  setGalatFoto("");
  try {
    const m = await muatModulFoto();
    const namaMenu = menuSemua
      .filter((x) => !x.contoh && x.aktif)
      .map((x) => x.nama);
    const namaBahan = bahanSemua.filter((b) => b.aktif).map((b) => b.nama);
    hasilFoto = await m.bacaCatatanFoto(fotoSiap, namaMenu, namaBahan);
    susunanFoto = susunHasil(hasilFoto.baris, menuSemua, bahanSemua);
    if (!hasilFoto.adaTulisan && !hasilFoto.baris.length) {
      setGalatFoto(
        "Tidak ada tulisan yang terbaca. Coba foto ulang dengan cahaya lebih terang.",
      );
      return;
    }
    renderHasilFoto();
    aturLangkahFoto(2);
  } catch (err) {
    console.error("Gagal membaca foto:", err);
    setGalatFoto(err && err.message ? err.message : "Gagal membaca foto.");
  } finally {
    sedangBacaFoto = false;
    btn.innerHTML = teksAsli;
    btn.disabled = !fotoSiap;
  }
}

function pakaiHasilFoto() {
  if (!susunanFoto || !susunanFoto.gabung.length) return;
  const g = susunanFoto;
  const ringkasan = g.baris
    .filter((b) => b.status === "menu" || b.status === "bahan")
    .map((b) =>
      b.status === "menu"
        ? b.nama + " x" + b.jumlah
        : b.nama + " " + teksJumlah(b.jumlah, b.satuan),
    )
    .join("; ");
  const tanggal =
    hasilFoto && hasilFoto.tanggal && hasilFoto.tanggal <= teksHariIni()
      ? hasilFoto.tanggal
      : teksHariIni();

  $("dlgFoto").close();
  bukaForm();
  if (!$("dlgPakai").open) return; // bukaForm menolak (data belum siap)

  $("fTanggal").value = tanggal;
  $("fKategori").value = "catatan";
  $("fAlasan").value = ("Dari foto catatan: " + ringkasan).slice(0, 200);
  barisPakai = g.gabung.slice(0, MAKS_BARIS).map(function (x) {
    const r = barisBaru();
    r.bahanId = x.bahanId;
    r.jumlah = String(bulat(x.dasar, 4));
    r.satuan = x.bahan.satuan;
    return r;
  });
  renderBarisPakai();
  tampilkanToast(
    "Hasil foto dimasukkan ke form. Periksa lagi sebelum menyimpan.",
  );
}

// ============================================================
// SINKRONISASI PESANAN ROADSIDE (otomatis)
// ============================================================

function siapSinkron() {
  return (
    bahanMuat &&
    menuMuat &&
    riwayatMuat &&
    pesananMuat &&
    pengaturanMuat &&
    !galatPesanan &&
    !galatMuat &&
    !!pengaturan.mulai
  );
}

// Harga modal bahan per satuan dasar, dibaca dari dokumen bahan yang
// baru dibaca di dalam transaksi (bukan dari cache layar), supaya harga
// yang tersimpan di catatan adalah harga yang berlaku saat itu.
// Kosong/tidak valid -> null (bukan 0), supaya HPP tidak diam-diam
// menganggap bahan itu gratis; halaman Keuangan akan memberi peringatan.
function hargaModalBahan(dataBahan) {
  const h = dataBahan ? dataBahan.hargaPerSatuan : null;
  if (h === null || h === undefined || h === "") return null;
  const n = Number(h);
  return isFinite(n) && n >= 0 ? n : null;
}

// Tulis catatan otomatis untuk satu pesanan. Idempoten: ID dokumen
// tetap "order_{id}", dan dicek ulang DI DALAM transaksi.
async function simpanOtomatis(o, rc) {
  const refUsage = doc(koleksiUsage, "order_" + o.id);
  const idBahan = [...rc.total.keys()];

  return runTransaction(db, async function (tx) {
    const sUsage = await tx.get(refUsage);
    if (sUsage.exists()) return "sudah";

    const refs = idBahan.map((id) => doc(koleksiBahan, id));
    const snaps = [];
    for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

    const rincian = [];
    const hilang = [];
    const tulis = [];
    snaps.forEach(function (snap, i) {
      const id = idBahan[i];
      const jumlah = rc.total.get(id);
      const cadangan = petaBahan.get(id);
      if (!snap.exists()) {
        hilang.push(cadangan ? cadangan.nama : id);
        return;
      }
      const x = snap.data();
      const sebelum = Number(x.currentStock) || 0;
      const sesudah = Math.max(0, bulat(sebelum - jumlah, 6));
      rincian.push({
        bahanId: id,
        bahanNama: String(x.nama || (cadangan && cadangan.nama) || id),
        satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
        jumlah: jumlah,
        stokSebelum: sebelum,
        stokSesudah: sesudah,
        kurang: Math.max(0, bulat(jumlah - sebelum, 6)),
        hargaPerSatuan: hargaModalBahan(x),
      });
      tulis.push({ ref: refs[i], sesudah: sesudah });
    });

    if (!rincian.length)
      throw galat(
        "Semua bahan di resep pesanan ini sudah dihapus dari Bahan Baku.",
      );

    tulis.forEach((t) =>
      tx.update(t.ref, {
        currentStock: t.sesudah,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      }),
    );
    tx.set(refUsage, {
      jenis: "otomatis",
      orderId: o.id,
      sumberPesanan: o.sumber,
      labelPesanan: o.label,
      tanggal: Timestamp.fromDate(o.waktu),
      items: rc.items,
      rincian: rincian,
      hilang: hilang,
      dilewati: false,
      adaKurang: rincian.some((r) => r.kurang > 0),
      batal: false,
      createdAt: serverTimestamp(),
      createdBy: uid,
      createdByNama: namaPengguna,
    });
    return "baru";
  });
}

async function sinkronkan(dariTombol) {
  if (!siapSinkron()) return;
  if (sedangSinkron) {
    perluUlang = true;
    return;
  }
  sedangSinkron = true;
  if (dariTombol) gagal.clear();
  renderSinkron();

  let berhasil = 0;
  try {
    const mulai = pengaturan.mulai;
    const kandidat = pesanan
      .filter(
        (o) =>
          o.produksi &&
          !o.batal &&
          o.waktu &&
          o.waktu >= mulai &&
          !sudahDiproses.has(o.id) &&
          !gagal.has(o.id),
      )
      .sort((a, b) => a.waktu - b.waktu);

    const barisTertunda = new Map();
    for (let i = 0; i < kandidat.length; i++) {
      const o = kandidat[i];
      const rc = rencanaPesanan(o, menuSemua, petaBahan);
      if (!rc.ok) {
        barisTertunda.set(o.id, { o: o, rc: rc });
        continue;
      }
      try {
        const hasil = await simpanOtomatis(o, rc);
        sudahDiproses.add(o.id);
        if (hasil === "baru") {
          berhasil += 1;
          jumlahSesi += 1;
        }
      } catch (err) {
        console.error("Gagal memproses pesanan " + o.id + ":", err);
        gagal.set(o.id, {
          o: o,
          pesan: err && err.pesan ? err.pesan : pesanGalatFirebase(err),
        });
        if (err && err.code === "permission-denied") break;
      }
    }
    tertunda = barisTertunda;
    terakhirSinkron = new Date();
  } finally {
    sedangSinkron = false;
    renderSemua();
    if (perluUlang) {
      perluUlang = false;
      setTimeout(() => sinkronkan(false), 0);
    }
    if (dariTombol) {
      tampilkanToast(
        berhasil
          ? berhasil + " pesanan baru dicatat, stok sudah dikurangi."
          : "Tidak ada pesanan baru yang perlu diproses.",
      );
    }
  }
}

// Owner melewati pesanan yang tidak bisa diproses (mis. menu sudah dihapus)
function bukaLewati(id) {
  const t = tertunda.get(id);
  if (!t) return;
  entriLewati = t.o;
  $("teksLewati").innerHTML =
    "Pesanan <strong>" +
    esc(t.o.label) +
    "</strong> tidak akan mengurangi stok sama sekali dan tidak diproses lagi. " +
    "Pakai ini hanya kalau pesanan memang tidak perlu dihitung. " +
    "Kalau hanya resepnya belum diisi, lengkapi saja resepnya, nanti pesanan diproses otomatis.";
  $("fAlasanLewati").value = "";
  $("galatLewati").hidden = true;
  $("dlgLewati").showModal();
}

async function prosesLewati() {
  const o = entriLewati;
  if (!o) return;
  const alasan = $("fAlasanLewati").value.trim().slice(0, 120);
  if (alasan.length < 3) {
    $("galatLewati").textContent = "Alasan wajib diisi (minimal 3 karakter).";
    $("galatLewati").hidden = false;
    return;
  }
  const btn = $("btnLewatiYa");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...';
  $("galatLewati").hidden = true;

  try {
    const refUsage = doc(koleksiUsage, "order_" + o.id);
    await runTransaction(db, async function (tx) {
      const s = await tx.get(refUsage);
      if (s.exists()) throw galat("Pesanan ini sudah tercatat sebelumnya.");
      tx.set(refUsage, {
        jenis: "otomatis",
        orderId: o.id,
        sumberPesanan: o.sumber,
        labelPesanan: o.label,
        tanggal: Timestamp.fromDate(o.waktu),
        alasan: alasan,
        items: [],
        rincian: [],
        hilang: [],
        dilewati: true,
        adaKurang: false,
        batal: false,
        createdAt: serverTimestamp(),
        createdBy: uid,
        createdByNama: namaPengguna,
      });
    });
    sudahDiproses.add(o.id);
    tertunda.delete(o.id);
    $("dlgLewati").close();
    tampilkanToast("Pesanan dilewati.");
    renderSemua();
  } catch (err) {
    console.error("Gagal melewati pesanan:", err);
    $("galatLewati").textContent =
      err && err.pesan ? err.pesan : pesanGalatFirebase(err);
    $("galatLewati").hidden = false;
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ---------- Titik mulai sinkronisasi (owner) ----------

function bukaMulai() {
  setGalat("mulai", "");
  $("galatMulai").hidden = true;
  const p = pengaturan.mulai;
  const dua = (n) => String(n).padStart(2, "0");
  $("fMulai").value = p
    ? p.getFullYear() + "-" + dua(p.getMonth() + 1) + "-" + dua(p.getDate())
    : teksHariIni();
  $("fMulai").max = teksHariIni();
  $("dlgMulai").showModal();
}

async function simpanMulai() {
  const nilai = $("fMulai").value;
  setGalat("mulai", "");
  $("galatMulai").hidden = true;
  if (!nilai) return setGalat("mulai", "Pilih tanggal mulai.");
  if (nilai > teksHariIni())
    return setGalat("mulai", "Tanggal mulai tidak boleh di masa depan.");

  const btn = $("btnMulaiSimpan");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';
  try {
    await setDoc(
      refPengaturan,
      {
        mulaiSinkron: Timestamp.fromDate(awalHariDariInput(nilai)),
        diaturOleh: uid,
        diaturNama: namaPengguna,
        diaturAt: serverTimestamp(),
      },
      { merge: true },
    ); // merge: daftar orderDihapus tidak ikut tertimpa
    $("dlgMulai").close();
    tampilkanToast("Titik mulai sinkronisasi disimpan.");
  } catch (err) {
    console.error("Gagal menyimpan titik mulai:", err);
    $("galatMulai").textContent = pesanGalatFirebase(err);
    $("galatMulai").hidden = false;
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// BATALKAN CATATAN (owner)
// ============================================================

function bukaBatal(r) {
  entriBatal = r;
  const ringkas = r.rincian
    .map(
      (x) =>
        "<strong>" +
        esc(qty(x.jumlah, x.satuan)) +
        "</strong> " +
        esc(x.bahanNama),
    )
    .join(", ");
  $("teksBatal").innerHTML =
    "Stok akan dikembalikan: " +
    ringkas +
    "." +
    (r.jenis === "otomatis"
      ? " Pesanan ini <strong>tidak akan diproses ulang</strong>. Pakai ini hanya kalau pencatatannya salah. Pesanan Roadside yang dibatalkan setelah minuman dibuat memang tidak mengembalikan stok."
      : "");
  $("fAlasanBatal").value = "";
  $("galatBatal").hidden = true;
  $("dlgBatal").showModal();
}

async function prosesBatal() {
  const r = entriBatal;
  if (!r) return;
  const alasan = $("fAlasanBatal").value.trim().slice(0, 120);
  if (alasan.length < 3) {
    $("galatBatal").textContent =
      "Alasan pembatalan wajib diisi (minimal 3 karakter).";
    $("galatBatal").hidden = false;
    return;
  }
  const btn = $("btnBatalYa");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memproses...';
  $("galatBatal").hidden = true;

  try {
    await runTransaction(db, async function (tx) {
      const refUsage = doc(koleksiUsage, r.id);
      const sUsage = await tx.get(refUsage);
      if (!sUsage.exists()) throw galat("Catatan penggunaan tidak ditemukan.");
      if (sUsage.data().batal === true)
        throw galat("Catatan ini sudah dibatalkan sebelumnya.");

      const rincian = Array.isArray(sUsage.data().rincian)
        ? sUsage.data().rincian
        : [];
      const refs = rincian.map((x) => doc(koleksiBahan, String(x.bahanId)));
      const snaps = [];
      for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

      snaps.forEach(function (snap, i) {
        if (!snap.exists()) return; // bahan sudah dihapus, tidak ada yang dikembalikan
        const stokNow = Number(snap.data().currentStock) || 0;
        tx.update(refs[i], {
          currentStock: bulat(stokNow + (Number(rincian[i].jumlah) || 0), 6),
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      });
      tx.update(refUsage, {
        batal: true,
        batalAt: serverTimestamp(),
        batalOleh: uid,
        batalAlasan: alasan,
      });
    });
    $("dlgBatal").close();
    tampilkanToast("Catatan dibatalkan, stok sudah dikembalikan.");
  } catch (err) {
    console.error("Gagal membatalkan catatan:", err);
    $("galatBatal").textContent =
      err && err.pesan ? err.pesan : pesanGalatFirebase(err);
    $("galatBatal").hidden = false;
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// HAPUS CATATAN (owner): satu per satu atau banyak sekaligus
// ============================================================

function catatanDapatKembalikanStok(r) {
  return !r.batal && !r.dilewati && r.rincian.length > 0;
}

function bukaHapus(ids) {
  const daftar = ids
    .map((id) => riwayat.find((x) => x.id === id))
    .filter(Boolean);
  if (daftar.length === 0) return;
  idHapus = daftar.map((r) => r.id);

  const n = daftar.length;
  const oto = daftar.filter((r) => r.jenis === "otomatis").length;
  let teks =
    (n === 1
      ? "Catatan ini akan dihapus permanen dari SmartStock."
      : n + " catatan akan dihapus permanen dari SmartStock.") +
    " Tindakan ini tidak bisa dibatalkan.";
  if (oto > 0)
    teks +=
      " Pesanan Roadside yang terkait (" +
      oto +
      ") tidak ikut terhapus di Roadside dan tidak akan diproses ulang.";
  $("teksHapus").textContent = teks;

  const adaStok = daftar.filter(catatanDapatKembalikanStok).length;
  $("wadahKembalikan").hidden = adaStok === 0;
  $("cekKembalikanStok").checked = true;
  $("infoKembalikan").textContent =
    adaStok === 0
      ? ""
      : adaStok +
        " catatan masih memotong stok. Centang untuk mengembalikan stok bahannya. Kosongkan kalau bahannya memang sudah terpakai (mis. minuman sudah dibuat) dan stok sudah sesuai.";
  $("galatHapus").hidden = true;
  $("judulHapus").textContent =
    n === 1 ? "Hapus catatan penggunaan?" : "Hapus " + n + " catatan?";
  $("btnHapusYa").innerHTML =
    '<i class="fa-solid fa-trash-can"></i> ' +
    (n === 1 ? "Hapus Catatan" : "Hapus " + n + " Catatan");
  $("dlgHapus").showModal();
}

async function prosesHapus() {
  if (!adalahOwner || sedangHapus || idHapus.length === 0) return;
  sedangHapus = true;
  const ids = idHapus.slice();
  const kembalikan =
    !$("wadahKembalikan").hidden && $("cekKembalikanStok").checked;
  const btn = $("btnHapusYa");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menghapus...';
  $("galatHapus").hidden = true;

  let terhapus = 0;
  try {
    // Dipecah per 50 catatan supaya satu transaksi tidak kebesaran
    for (let i = 0; i < ids.length; i += 50) {
      const potong = ids.slice(i, i + 50);
      terhapus += await runTransaction(db, async function (tx) {
        // --- Baca semua dulu ---
        const refU = potong.map((id) => doc(koleksiUsage, id));
        const sU = [];
        for (let k = 0; k < refU.length; k++) sU.push(await tx.get(refU[k]));

        const kembali = new Map(); // bahanId -> jumlah yang dikembalikan
        const orderIds = [];
        sU.forEach(function (snap) {
          if (!snap.exists()) return;
          const x = snap.data();
          if (x.jenis !== "manual") {
            const oid = String(x.orderId || "");
            if (oid) orderIds.push(oid);
            else if (snap.id.indexOf("order_") === 0)
              orderIds.push(snap.id.slice(6));
          }
          if (!kembalikan || x.batal === true || x.dilewati === true) return;
          (Array.isArray(x.rincian) ? x.rincian : []).forEach(function (rc) {
            const bid = String((rc && rc.bahanId) || "");
            if (!bid) return;
            kembali.set(
              bid,
              bulat((kembali.get(bid) || 0) + (Number(rc.jumlah) || 0), 6),
            );
          });
        });

        const idBahan = [...kembali.keys()];
        const refB = idBahan.map((id) => doc(koleksiBahan, id));
        const sB = [];
        for (let k = 0; k < refB.length; k++) sB.push(await tx.get(refB[k]));

        // --- Lalu tulis ---
        sB.forEach(function (snap, k) {
          if (!snap.exists()) return; // bahan sudah dihapus
          const stokNow = Number(snap.data().currentStock) || 0;
          tx.update(refB[k], {
            currentStock: bulat(stokNow + kembali.get(idBahan[k]), 6),
            updatedAt: serverTimestamp(),
            updatedBy: uid,
          });
        });
        if (orderIds.length) {
          tx.set(
            refPengaturan,
            { orderDihapus: arrayUnion(...orderIds) },
            { merge: true },
          );
        }
        let n = 0;
        sU.forEach(function (snap, k) {
          if (!snap.exists()) return;
          tx.delete(refU[k]);
          n += 1;
        });
        return n;
      });
      potong.forEach((id) => terpilih.delete(id));
    }
    $("dlgHapus").close();
    tampilkanToast(
      terhapus +
        " catatan dihapus" +
        (kembalikan ? ", stok bahan sudah dikembalikan." : "."),
    );
  } catch (err) {
    console.error("Gagal menghapus catatan:", err);
    $("galatHapus").textContent =
      (terhapus > 0 ? terhapus + " catatan sudah terhapus. " : "") +
      (err && err.pesan ? err.pesan : pesanGalatFirebase(err));
    $("galatHapus").hidden = false;
  } finally {
    sedangHapus = false;
    btn.disabled = false;
    btn.innerHTML = teksAsli;
    renderBarPilih();
    renderDaftar();
  }
}

// ============================================================
// LANGGANAN DATA
// ============================================================

function galatSnapshot(err) {
  console.error("Gagal memuat data:", err);
  bahanMuat = true;
  menuMuat = true;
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
    query(koleksiUsage, orderBy("tanggal", "desc"), limit(batasMuat)),
    function (snap) {
      riwayat = snap.docs.map(bacaUsage);
      const adaId = new Set(riwayat.map((r) => r.id));
      [...terpilih].forEach((id) => {
        if (!adaId.has(id)) terpilih.delete(id);
      });
      riwayat.forEach(function (r) {
        if (r.jenis === "otomatis" && r.orderId) sudahDiproses.add(r.orderId);
      });
      const pertama = !riwayatMuat;
      riwayatMuat = true;
      galatMuat = null;
      renderSemua();
      if (pertama) sinkronkan(false);
    },
    galatSnapshot,
  );
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "stock-usage", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  namaPengguna =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email ||
    "";
  koleksiBahan = collection(db, "shops", shopId, "ingredients");
  koleksiMenu = collection(db, "shops", shopId, "menus");
  koleksiUsage = collection(db, "shops", shopId, "stockUsage");
  refPengaturan = doc(db, "shops", shopId, "settings", "roadsideSync");

  renderSemua();

  // Bahan baku (realtime)
  onSnapshot(
    koleksiBahan,
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = new Map(bahanSemua.map((b) => [b.id, b]));
      bahanMuat = true;
      renderSemua();
      if ($("dlgPakai").open)
        barisPakai.forEach((r) => perbaruiBaris(r, false));
      if ($("dlgPesanan").open) perbaruiRingkasPesanan();
    },
    galatSnapshot,
  );

  // Menu + resep SmartStock (realtime). Resep baru -> pesanan tertunda diproses.
  onSnapshot(
    koleksiMenu,
    function (snap) {
      menuSemua = snap.docs.map(bacaMenu);
      menuMuat = true;
      renderSemua();
      if ($("dlgPesanan").open) renderBarisPesanan();
      sinkronkan(false);
    },
    galatSnapshot,
  );

  // Titik mulai sinkronisasi
  onSnapshot(
    refPengaturan,
    function (snap) {
      const t = snap.exists() ? snap.data().mulaiSinkron : null;
      pengaturan.mulai =
        t && typeof t.toDate === "function" ? t.toDate() : null;
      // Pesanan yang catatannya sudah dihapus owner: jangan diproses ulang
      const dihapus = snap.exists() ? snap.data().orderDihapus : null;
      if (Array.isArray(dihapus))
        dihapus.forEach((id) => sudahDiproses.add(String(id)));
      pengaturanMuat = true;
      renderSemua();
      sinkronkan(false);
    },
    function (err) {
      console.error("Gagal memuat pengaturan sinkronisasi:", err);
      pengaturanMuat = true;
      renderSemua();
    },
  );

  // Pesanan Roadside (realtime, hanya dibaca)
  langgananPesanan(
    function (daftar) {
      pesanan = daftar;
      pesananMuat = true;
      galatPesanan = null;
      renderSemua();
      sinkronkan(false);
    },
    function (err) {
      console.error("Gagal memuat pesanan Roadside:", err);
      pesananMuat = true;
      galatPesanan =
        err && err.code === "permission-denied"
          ? "Belum terhubung ke akun admin Roadside, jadi pesanan belum bisa dibaca dan stok belum dikurangi. Klik Hubungkan Roadside."
          : err && err.code === "failed-precondition"
            ? "Query pesanan butuh index atau field “" +
              KONFIG_PESANAN.fieldUrut +
              "” belum ada. Cek KONFIG_PESANAN di roadside-pesanan.js."
            : "Tidak bisa terhubung ke Roadside Angkringan. Cek koneksi internet lalu muat ulang halaman.";
      renderSemua();
    },
  );

  langgananRiwayat();

  // ---------- Toolbar ----------
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderDaftar();
  });
  $("filterJenis").addEventListener("change", function () {
    filter.jenis = this.value;
    renderDaftar();
  });
  $("filterBahan").addEventListener("change", function () {
    filter.bahanId = this.value;
    renderDaftar();
  });
  $("filterPeriode").addEventListener("change", function () {
    filter.periode = this.value;
    renderPerBahan();
    renderDaftar();
  });
  $("btnMuatLagi").addEventListener("click", function () {
    batasMuat += UKURAN_HALAMAN;
    riwayatMuat = false;
    renderDaftar();
    langgananRiwayat();
  });
  $("btnSemuaBahan").addEventListener("click", function () {
    tampilSemuaBahan = !tampilSemuaBahan;
    renderPerBahan();
  });

  $("btnTambah").addEventListener("click", bukaForm);
  $("btnFoto").addEventListener("click", bukaFoto);
  $("btnPesanan").addEventListener("click", bukaPesanan);
  $("btnTutupFoto").addEventListener("click", () => $("dlgFoto").close());
  $("btnFotoBatal").addEventListener("click", () => $("dlgFoto").close());
  $("btnAmbilFoto").addEventListener("click", () =>
    $("inputFotoKamera").click(),
  );
  $("btnPilihFoto").addEventListener("click", () =>
    $("inputFotoGaleri").click(),
  );
  $("inputFotoKamera").addEventListener("change", (e) =>
    fotoDipilih(e.target.files[0]),
  );
  $("inputFotoGaleri").addEventListener("change", (e) =>
    fotoDipilih(e.target.files[0]),
  );
  $("btnFotoBaca").addEventListener("click", prosesBacaFoto);
  $("btnFotoUlang").addEventListener("click", bukaFoto);
  $("btnFotoPakai").addEventListener("click", pakaiHasilFoto);

  // Klik di panel sinkronisasi
  $("panelSinkron").addEventListener("click", function (e) {
    const t = e.target.closest("[data-aksi]");
    if (!t) return;
    const aksi = t.getAttribute("data-aksi");
    if (aksi === "hubungkan") bukaHubungkanRoadside();
    else if (aksi === "putuskan") putuskanRoadside();
    else if (aksi === "sinkron") sinkronkan(true);
    else if (aksi === "mulai" && adalahOwner) bukaMulai();
    else if (aksi === "lewati" && adalahOwner)
      bukaLewati(t.getAttribute("data-id"));
  });

  // Klik di daftar
  $("areaDaftar").addEventListener("click", function (e) {
    const tombol = e.target.closest("[data-aksi]");
    if (!tombol) return;
    const aksi = tombol.getAttribute("data-aksi");
    if (aksi === "tambah") return bukaForm();
    const r = riwayat.find((x) => x.id === tombol.getAttribute("data-id"));
    if (!r) return;
    if (aksi === "detail") bukaDetail(r);
    else if (aksi === "batal" && adalahOwner) bukaBatal(r);
    else if (aksi === "hapus" && adalahOwner) bukaHapus([r.id]);
  });

  // Centang baris / pilih semua (owner)
  $("areaDaftar").addEventListener("change", function (e) {
    if (!adalahOwner) return;
    const el = e.target;
    if (el.id === "cekSemua") {
      riwayatTerfilter().forEach((r) => {
        if (el.checked) terpilih.add(r.id);
        else terpilih.delete(r.id);
      });
      renderDaftar();
      return;
    }
    const id = el.getAttribute && el.getAttribute("data-pilih");
    if (!id) return;
    if (el.checked) terpilih.add(id);
    else terpilih.delete(id);
    renderBarPilih();
    perbaruiCekSemua();
    // sinkronkan centang yang sama di tabel dan kartu HP
    document
      .querySelectorAll('input[data-pilih="' + CSS.escape(id) + '"]')
      .forEach((c) => (c.checked = el.checked));
  });

  $("btnHapusTerpilih").addEventListener("click", function () {
    bukaHapus([...terpilih]);
  });
  $("btnBatalPilih").addEventListener("click", function () {
    terpilih.clear();
    renderDaftar();
  });
  $("btnHapusYa").addEventListener("click", prosesHapus);
  $("btnHapusTutup").addEventListener("click", () => $("dlgHapus").close());

  // ---------- Form manual ----------
  $("formPakai").addEventListener("submit", simpanManual);
  $("btnBatalForm").addEventListener("click", () => $("dlgPakai").close());
  $("btnTutupForm").addEventListener("click", () => $("dlgPakai").close());

  $("btnTambahBaris").addEventListener("click", function () {
    if (barisPakai.length >= MAKS_BARIS) {
      tampilkanToast("Maksimal " + MAKS_BARIS + " bahan per catatan.");
      return;
    }
    barisPakai.push(barisBaru());
    renderBarisPakai();
    const pilih = $("barisPakai").querySelectorAll('[data-f="bahan"]');
    pilih[pilih.length - 1].focus();
  });

  const areaBaris = $("barisPakai");
  function barisDari(el) {
    const wadah = el.closest(".baris-pakai");
    if (!wadah) return null;
    const k = Number(wadah.getAttribute("data-k"));
    return barisPakai.find((r) => r.k === k) || null;
  }
  areaBaris.addEventListener("input", function (e) {
    if (e.target.getAttribute("data-f") !== "jumlah") return;
    const r = barisDari(e.target);
    if (!r) return;
    r.jumlah = e.target.value;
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
    barisPakai = barisPakai.filter((x) => x.k !== r.k);
    if (barisPakai.length === 0) barisPakai.push(barisBaru());
    renderBarisPakai();
  });

  // ---------- Pesanan manual ----------
  $("formPesanan").addEventListener("submit", simpanPesananManual);
  $("btnBatalPesanan").addEventListener("click", () => $("dlgPesanan").close());
  $("btnTutupPesanan").addEventListener("click", () => $("dlgPesanan").close());
  $("btnTambahMenu").addEventListener("click", function () {
    if (barisPesanan.length >= MAKS_BARIS) {
      tampilkanToast("Maksimal " + MAKS_BARIS + " menu per pesanan.");
      return;
    }
    barisPesanan.push(barisPesananBaru());
    renderBarisPesanan();
    const pilih = $("barisPesanan").querySelectorAll('[data-f="menu"]');
    pilih[pilih.length - 1].focus();
  });

  const areaPesanan = $("barisPesanan");
  function barisPesananDari(el) {
    const wadah = el.closest(".baris-pesanan");
    if (!wadah) return null;
    const k = Number(wadah.getAttribute("data-k"));
    return barisPesanan.find((r) => r.k === k) || null;
  }
  areaPesanan.addEventListener("input", function (e) {
    if (e.target.getAttribute("data-f") !== "jumlah") return;
    const r = barisPesananDari(e.target);
    if (!r) return;
    r.jumlah = e.target.value;
    perbaruiBarisPesanan(r);
    perbaruiRingkasPesanan();
  });
  areaPesanan.addEventListener("change", function (e) {
    if (e.target.getAttribute("data-f") !== "menu") return;
    const r = barisPesananDari(e.target);
    if (!r) return;
    r.menuId = e.target.value;
    perbaruiBarisPesanan(r);
    perbaruiRingkasPesanan();
  });
  areaPesanan.addEventListener("click", function (e) {
    const tombol = e.target.closest('[data-f="hapus"]');
    if (!tombol) return;
    const r = barisPesananDari(tombol);
    if (!r) return;
    barisPesanan = barisPesanan.filter((x) => x.k !== r.k);
    if (barisPesanan.length === 0) barisPesanan.push(barisPesananBaru());
    renderBarisPesanan();
  });

  // ---------- Dialog lain ----------
  $("btnTutupDetail").addEventListener("click", () => $("dlgDetail").close());
  $("btnDetailKembali").addEventListener("click", () => $("dlgDetail").close());

  $("btnBatalTutup").addEventListener("click", () => $("dlgBatal").close());
  $("btnBatalYa").addEventListener("click", prosesBatal);
  $("dlgBatal").addEventListener("close", function () {
    entriBatal = null;
  });

  $("btnLewatiTutup").addEventListener("click", () => $("dlgLewati").close());
  $("btnLewatiYa").addEventListener("click", prosesLewati);
  $("dlgLewati").addEventListener("close", function () {
    entriLewati = null;
  });

  $("btnMulaiTutup").addEventListener("click", () => $("dlgMulai").close());
  $("btnMulaiSimpan").addEventListener("click", simpanMulai);
});
