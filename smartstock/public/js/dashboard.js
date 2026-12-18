// dashboard.js
// ============================================================
// Halaman Dashboard SmartStock.
//
// SEMUA ANGKA berasal dari data nyata di Firestore. Tidak ada data
// contoh: kalau datanya masih kosong, tiap bagian menampilkan keadaan
// kosong yang menjelaskan apa yang perlu diisi.
//
//   shops/{shopId}/ingredients  <- stok, harga, stok minimum
//   shops/{shopId}/menus        <- harga jual + resep (HPP)
//   shops/{shopId}/stockUsage   <- pemakaian bahan + menu terjual
//   shops/{shopId}/waste        <- bahan terbuang
//   shops/{shopId}/stockIn      <- pembelian bahan
//   shops/{shopId}/opnames      <- sesi Stock Opname
//
// Bagian KEUANGAN (khusus owner) juga memakai pesanan Roadside.
// Rumus statistik ada di core/stats.js dan core/analisis-hitung.js
// (sama dengan halaman Analisis, jadi angkanya selalu cocok).
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import {
  renderShell,
  tampilkanToast,
  setJumlahNotifikasi,
} from "./core/layout.js";
import { rp, num, qty, tanggalPendek } from "./core/format.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  rentangBulan,
  ringkasKeuangan,
  persenPerubahan,
  deretHarian,
} from "./core/keuangan-hitung.js";
import { langgananPesananRentang } from "./core/roadside-pesanan.js";
import { mean, modus, linearRegression } from "./core/stats.js";
import {
  MIN,
  kunciHari,
  awalHari,
  tambahHari,
  daftarHari,
  usageValid,
  wasteValid,
  hariPertama,
  rentangHari,
  deretPemakaian,
  ringkasDeret,
  labelCV,
  deteksiAnomali,
  prakiraan,
} from "./core/analisis-hitung.js";
import { buatPetaBahan, hitungHPP, hitungMargin } from "./core/resep.js";
import { ringkasSesi, STATUS as STATUS_OPNAME } from "./core/opname.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];
const BATAS = { usage: 3000, waste: 1000, stockIn: 10, opnames: 20 };

const IKON_KATEGORI = {
  Kopi: "fa-mug-hot",
  Susu: "fa-bottle-droplet",
  Gula: "fa-cubes",
  Perisa: "fa-leaf",
  Sirup: "fa-droplet",
  Kemasan: "fa-glass-water",
  Lainnya: "fa-box",
};

const LABEL_WASTE = {
  spillage: "Bahan tumpah",
  production_error: "Kesalahan produksi",
  expired: "Kedaluwarsa",
  damaged: "Bahan rusak",
  storage_error: "Kesalahan penyimpanan",
  other: "Lainnya",
};

const WARNA_LINI_TERANG = ["#1b4332", "#74c69d", "#e9a23b", "#4f7cac"];
const WARNA_LINI_GELAP = ["#3a9d78", "#74c69d", "#e9a23b", "#4f7cac"];
const JUMLAH_LINI = 4;

const $ = (id) => document.getElementById(id);

// ============================================================
// STATE
// ============================================================

let shopId = "";
const data = {
  bahan: [],
  menus: [],
  usage: [],
  waste: [],
  stockIn: [],
  opnames: [],
};
const muat = {
  ingredients: false,
  menus: false,
  stockUsage: false,
  waste: false,
  stockIn: false,
  opnames: false,
};
let galatData = null;
let dash = null; // hasil hitungan dari data di atas (null = belum siap)
let penghentiData = [];
let jadwalRenderId = null;
let loncengDipasang = false;
let tabMenuAktif = "hpp";
let adalahOwner = false; // staff tidak melihat angka keuangan dan gross profit
let modePenggunaan = "harian";
let grafikPenggunaan = null;
let gayaGrafikSiap = false;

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

function adaGelap() {
  return document.documentElement.getAttribute("data-tema") === "gelap";
}

// Rp dengan tanda: +Rp 1.000 / −Rp 50.000
function rpBertanda(n) {
  if (!n) return "Rp 0";
  return (n < 0 ? "−" : "+") + rp(Math.abs(n));
}

function waktuLalu(d) {
  const menit = Math.round((Date.now() - d.getTime()) / 60000);
  if (menit < 1) return "baru saja";
  if (menit < 60) return menit + " menit lalu";
  const jam = Math.round(menit / 60);
  if (jam < 24) return jam + " jam lalu";
  const hari = Math.round(jam / 24);
  if (hari <= 30) return hari + " hari lalu";
  return tanggalPendek(d);
}

// ============================================================
// PEMBACA DOKUMEN FIRESTORE
// ============================================================

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    kategori: String(x.kategori || "Lainnya"),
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

function bacaUsageDash(d) {
  const x = d.data();
  return {
    id: d.id,
    jenis: x.jenis === "manual" ? "manual" : "otomatis",
    tanggal: bacaTanggal(x.tanggal),
    batal: x.batal === true,
    dilewati: x.dilewati === true,
    items: Array.isArray(x.items)
      ? x.items.map(function (it) {
          return {
            menuId: String((it && it.menuId) || ""),
            nama: String((it && it.nama) || ""),
            jumlah: Number(it && it.jumlah) || 0,
          };
        })
      : [],
    rincian: Array.isArray(x.rincian)
      ? x.rincian.map(function (r) {
          return {
            bahanId: String((r && r.bahanId) || ""),
            bahanNama: String((r && r.bahanNama) || "(tanpa nama)"),
            satuan: SATUAN_VALID.includes(r && r.satuan) ? r.satuan : "g",
            jumlah: Number(r && r.jumlah) || 0,
          };
        })
      : [],
  };
}

function bacaWasteDash(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    kategori: LABEL_WASTE[x.kategori] ? x.kategori : "other",
    kerugian: Number(x.kerugian) || 0,
    batal: x.batal === true,
  };
}

function bacaOpnameDash(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    selesaiAt: bacaTanggal(x.selesaiAt),
    status: STATUS_OPNAME[x.status] ? x.status : "draft",
    items: Array.isArray(x.items)
      ? x.items.map(function (it) {
          return {
            nama: String((it && it.nama) || ""),
            satuan: SATUAN_VALID.includes(it && it.satuan) ? it.satuan : "g",
            stokSistem: Number(it && it.stokSistem) || 0,
            hargaPerSatuan: Number(it && it.hargaPerSatuan) || 0,
            fisik: it && it.fisik != null ? Number(it.fisik) : null,
          };
        })
      : [],
  };
}

// ============================================================
// PERHITUNGAN (murni, dari data nyata)
// ============================================================

// Status stok satu bahan. urut: makin kecil makin mendesak.
function statusStok(b) {
  if (b.stok <= 0) return { kelas: "danger", teks: "Habis", urut: 0 };
  if (b.hari !== null && b.hari <= 2)
    return { kelas: "danger", teks: "Kritis", urut: 1 };
  if (b.hari !== null && b.hari <= 5)
    return { kelas: "warn", teks: "Menipis", urut: 2 };
  if (b.minStock > 0 && b.stok <= b.minStock)
    return { kelas: "warn", teks: "Menipis", urut: 3 };
  return { kelas: "ok", teks: "Aman", urut: 9 };
}

// Saran beli = kebutuhan 7 hari (+10% cadangan) dikurangi stok.
// null kalau belum ada data pemakaian untuk dasar hitungan.
function hitungSaran(b) {
  if (!(b.avg > 0)) return null;
  const butuh = b.avg * 7 * 1.1;
  const kurang = Math.max(0, butuh - b.stok);
  const pembulatan = b.satuan === "pcs" ? 50 : 100;
  return kurang === 0 ? 0 : Math.ceil(kurang / pembulatan) * pembulatan;
}

function bulat6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function hitungModel() {
  const sekarang = new Date();
  const usage = usageValid(data.usage);
  const waste = wasteValid(data.waste);
  const peta = buatPetaBahan(data.bahan);
  const aktif = data.bahan.filter((b) => b.aktif);

  // Hari analisis: mulai hari pertama ada pemakaian (maks. 30 hari)
  const hari30 = rentangHari(hariPertama(usage, []), 30, sekarang);

  // ---------- Bahan ----------
  const bahan = aktif.map(function (b) {
    const seri = hari30.length ? deretPemakaian(usage, b.id, hari30) : [];
    const avg = seri.length ? mean(seri.slice(-7)) : 0;
    const hari = avg > 0 ? b.currentStock / avg : null;
    const e = {
      id: b.id,
      nama: b.nama,
      satuan: b.satuan,
      kategori: b.kategori,
      ikon: IKON_KATEGORI[b.kategori] || "fa-box",
      stok: b.currentStock,
      minStock: b.minStock,
      harga: b.hargaPerSatuan,
      avg: avg,
      hari: hari,
    };
    e.status = statusStok(e);
    return e;
  });
  const perlu = bahan
    .filter((b) => b.status.kelas !== "ok")
    .sort(
      (a, b) =>
        a.status.urut - b.status.urut ||
        (a.hari === null ? Infinity : a.hari) -
          (b.hari === null ? Infinity : b.hari) ||
        a.nama.localeCompare(b.nama, "id", { sensitivity: "base" }),
    );
  const nilaiPersediaan = aktif.reduce(
    (s, b) => s + b.currentStock * b.hargaPerSatuan,
    0,
  );

  // ---------- Waste bulan ini ----------
  const awalBulan = new Date(sekarang.getFullYear(), sekarang.getMonth(), 1);
  const wasteBulan = waste
    .filter((w) => w.tanggal >= awalBulan)
    .reduce((s, w) => s + w.kerugian, 0);

  // ---------- Menu: HPP, margin, terjual 30 hari ----------
  const batas30 = tambahHari(sekarang, -29);
  const terjualId = new Map();
  const terjualNama = new Map();
  usage.forEach(function (u) {
    if (u.jenis !== "otomatis" || awalHari(u.tanggal) < batas30) return;
    u.items.forEach(function (it) {
      if (!(it.jumlah > 0)) return;
      if (it.menuId)
        terjualId.set(it.menuId, (terjualId.get(it.menuId) || 0) + it.jumlah);
      const k = it.nama.trim().toLowerCase();
      if (k) terjualNama.set(k, (terjualNama.get(k) || 0) + it.jumlah);
    });
  });
  const menuRows = data.menus
    .filter((m) => m.aktif && !m.contoh && m.resep.length > 0)
    .map(function (m) {
      const hpp = hitungHPP(m.resep, peta).total;
      const mg = hitungMargin(m.hargaJual, hpp);
      const t = terjualId.has(m.docId)
        ? terjualId.get(m.docId)
        : terjualNama.get(m.nama.trim().toLowerCase()) || 0;
      return {
        nama: m.nama,
        hpp: hpp,
        harga: m.hargaJual,
        margin: mg.persen,
        profitPorsi: mg.rupiah,
        terjual: t,
        grossProfit: mg.rupiah * t,
      };
    });

  // ---------- Grafik penggunaan: 28 hari terakhir, 4 bahan teratas ----------
  const days28 = daftarHari(tambahHari(sekarang, -27), sekarang);
  const lini = bahan
    .map(function (b) {
      const seri = deretPemakaian(usage, b.id, days28);
      return {
        id: b.id,
        nama: b.nama,
        satuan: b.satuan,
        seri: seri,
        skor: seri.reduce((s, x) => s + x, 0) * (b.harga || 1),
        total: seri.reduce((s, x) => s + x, 0),
      };
    })
    .filter((l) => l.total > 0)
    .sort((a, b) => b.skor - a.skor)
    .slice(0, JUMLAH_LINI);

  // ---------- Statistik: total pemakaian harian (g + ml dalam kg) ----------
  const totalHarian = hari30.map(() => 0);
  const peIdx = new Map(hari30.map((d, i) => [kunciHari(d), i]));
  usage.forEach(function (u) {
    const i = peIdx.get(kunciHari(u.tanggal));
    if (i === undefined) return;
    u.rincian.forEach(function (r) {
      if (r.satuan === "g" || r.satuan === "ml")
        totalHarian[i] += r.jumlah / 1000;
    });
  });
  const seriTotal = totalHarian.map(bulat6);
  const n = seriTotal.length;
  const stat = {
    n: n,
    s: ringkasDeret(seriTotal),
    modus: n >= 1 ? modus(seriTotal) : { nilai: [], frekuensi: 0 },
    ma7: n >= 1 ? mean(seriTotal.slice(-7)) : null,
    reg: n >= 2 ? linearRegression(seriTotal) : null,
    anomali: deteksiAnomali(seriTotal, hari30),
    prakiraan: prakiraan(seriTotal),
  };

  return {
    sekarang: sekarang,
    adaBahan: bahan.length > 0,
    adaData:
      data.bahan.length > 0 ||
      data.menus.length > 0 ||
      usage.length > 0 ||
      waste.length > 0,
    bahan: bahan,
    perlu: perlu,
    nilaiPersediaan: nilaiPersediaan,
    wasteBulan: wasteBulan,
    menuRows: menuRows,
    penggunaan: { days28: days28, lini: lini },
    stat: stat,
    aktivitas: buatAktivitas(),
  };
}

// Aktivitas terbaru dari catatan nyata (pembelian, waste, opname)
function buatAktivitas() {
  const ev = [];
  data.stockIn
    .filter((x) => !x.batal && x.tanggal)
    .slice(0, 3)
    .forEach(function (x) {
      ev.push({
        waktu: x.tanggal,
        kelas: "ok",
        ikon: "fa-cart-shopping",
        judul: "Pembelian bahan baku",
        sub:
          esc(x.bahanNama) +
          " " +
          qty(x.jumlah, x.satuan) +
          (x.totalHarga !== null ? " · " + rp(x.totalHarga) : ""),
      });
    });
  data.waste
    .filter((x) => !x.batal && x.tanggal)
    .slice(0, 3)
    .forEach(function (x) {
      ev.push({
        waktu: x.tanggal,
        kelas: "warn",
        ikon: "fa-trash-can",
        judul: "Waste tercatat",
        sub:
          esc(x.bahanNama) +
          " " +
          qty(x.jumlah, x.satuan) +
          " · " +
          LABEL_WASTE[x.kategori] +
          " · " +
          rp(x.kerugian),
      });
    });
  data.opnames
    .filter((x) => x.status !== "batal")
    .slice(0, 2)
    .forEach(function (x) {
      const waktu = x.selesaiAt || x.tanggal;
      if (!waktu) return;
      if (x.status === "selesai") {
        const r = ringkasSesi(x.items);
        ev.push({
          waktu: waktu,
          kelas: "info",
          ikon: "fa-clipboard-check",
          judul: "Stock Opname selesai",
          sub: r.berselisih
            ? r.berselisih +
              " bahan berselisih · selisih bersih " +
              rpBertanda(r.nilaiBersih)
            : "Tidak ada selisih stok",
        });
      } else {
        ev.push({
          waktu: waktu,
          kelas: "info",
          ikon: "fa-clipboard-list",
          judul: "Stock Opname " + STATUS_OPNAME[x.status].teks.toLowerCase(),
          sub: x.items.length + " bahan dalam sesi pemeriksaan",
        });
      }
    });
  return ev.sort((a, b) => b.waktu - a.waktu).slice(0, 8);
}

// ============================================================
// RENDER: KPI
// ============================================================

function renderKpi() {
  const pembelian = kpiPembelian();
  let stok;
  let nilai;
  let waste;
  if (galatData) {
    stok = { nilai: "–", delta: "Gagal memuat data" };
    nilai = { nilai: "–", delta: "Gagal memuat data" };
    waste = { nilai: "–", delta: "Gagal memuat data" };
  } else if (!dash) {
    stok = { nilai: "Memuat...", delta: "&nbsp;" };
    nilai = { nilai: "Memuat...", delta: "&nbsp;" };
    waste = { nilai: "Memuat...", delta: "&nbsp;" };
  } else {
    const p = dash.perlu.length;
    stok = {
      nilai: p + " bahan",
      delta: p
        ? "Bahan baku menipis, kritis, atau habis"
        : dash.adaBahan
          ? "Semua stok aman"
          : "Belum ada bahan baku",
    };
    nilai = {
      nilai: rp(dash.nilaiPersediaan),
      delta: "Estimasi nilai stok saat ini",
    };
    waste = {
      nilai: rp(dash.wasteBulan),
      delta: "Nilai bahan terbuang bulan ini",
    };
  }
  const merah = !!dash && dash.perlu.length > 0;
  const kartu = [
    {
      ikon: "fa-basket-shopping",
      merah: merah,
      label: "Stok Perlu Dibeli",
      nilai: stok.nilai,
      delta: stok.delta,
    },
    {
      ikon: "fa-cart-shopping",
      label: "Pembelian Bahan (bulan ini)",
      nilai: pembelian.nilai,
      delta: pembelian.delta,
    },
    {
      ikon: "fa-sack-dollar",
      label: "Nilai Persediaan",
      nilai: nilai.nilai,
      delta: nilai.delta,
    },
    {
      ikon: "fa-trash-can",
      merah: true,
      label: "Total Waste (bulan ini)",
      nilai: waste.nilai,
      delta: waste.delta,
    },
  ];
  // Staff: ganti kartu bernilai uang (pembelian dan nilai persediaan)
  // dengan kartu operasional.
  if (!adalahOwner) {
    const total = dash ? dash.bahan.length : null;
    const aman = dash ? dash.bahan.length - dash.perlu.length : null;
    const tampil = function (n, ket) {
      if (galatData) return { nilai: "–", delta: "Gagal memuat data" };
      if (n === null) return { nilai: "Memuat...", delta: "&nbsp;" };
      return { nilai: n + " bahan", delta: ket };
    };
    const kTotal = tampil(total, "Bahan baku yang dipantau");
    const kAman = tampil(aman, "Bahan dengan stok yang cukup");
    kartu[1] = {
      ikon: "fa-box-open",
      label: "Total Bahan Baku",
      nilai: kTotal.nilai,
      delta: kTotal.delta,
    };
    kartu[2] = {
      ikon: "fa-circle-check",
      label: "Stok Aman",
      nilai: kAman.nilai,
      delta: kAman.delta,
    };
  }
  $("kpiGrid").innerHTML = kartu
    .map(function (k) {
      return (
        '<article class="kartu-dash kpi">' +
        '<div class="kpi-baris"><div class="kpi-ikon' +
        (k.merah ? " merah" : "") +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div>' +
        '<span class="kpi-label">' +
        k.label +
        "</span></div>" +
        '<div class="kpi-nilai">' +
        k.nilai +
        "</div>" +
        '<div class="kpi-delta">' +
        k.delta +
        "</div></article>"
      );
    })
    .join("");
}

// ============================================================
// RENDER: aktivitas
// ============================================================

function renderNotifikasi() {
  const wadah = $("daftarNotif");
  if (galatData) {
    wadah.innerHTML = '<li class="notif-kosong">' + esc(galatData) + "</li>";
    return;
  }
  if (!dash) {
    wadah.innerHTML = '<li class="notif-kosong">Memuat aktivitas...</li>';
    return;
  }
  if (!dash.aktivitas.length) {
    wadah.innerHTML =
      '<li class="notif-kosong">Belum ada aktivitas. Pembelian, waste, dan Stock Opname yang dicatat akan muncul di sini.</li>';
    return;
  }
  wadah.innerHTML = dash.aktivitas
    .map(function (n) {
      return (
        "<li>" +
        '<div class="notif-ikon ' +
        n.kelas +
        '"><i class="fa-solid ' +
        n.ikon +
        '"></i></div>' +
        '<div class="notif-isi"><p class="notif-judul">' +
        n.judul +
        '</p><p class="notif-sub">' +
        n.sub +
        "</p></div>" +
        '<span class="notif-waktu">' +
        waktuLalu(n.waktu) +
        "</span></li>"
      );
    })
    .join("");
}

// ============================================================
// RENDER: tabel menu (2 tab) + tabel stok yang perlu dibeli
// ============================================================

function renderTabelMenu() {
  const tabel = $("tabelMenu");
  const penjelasan = $("penjelasanMenu");
  if (galatData || !dash) {
    tabel.innerHTML =
      "<tbody><tr><td>" +
      (galatData ? esc(galatData) : "Memuat data menu...") +
      "</td></tr></tbody>";
    return;
  }

  if (tabMenuAktif === "hpp") {
    penjelasan.innerHTML =
      '<i class="fa-solid fa-lightbulb"></i><span><strong>Cara membaca:</strong> HPP adalah biaya bahan untuk membuat satu porsi. Margin = (harga jual − HPP) ÷ harga jual. Menu dengan HPP tinggi dan margin rendah perlu dicek lagi harga jualnya.</span>';
    const baris = [...dash.menuRows].sort((a, b) => b.hpp - a.hpp).slice(0, 5);
    if (!baris.length) {
      tabel.innerHTML =
        "<tbody><tr><td>Belum ada menu yang punya resep. Atur resep di halaman Resep &amp; Menu.</td></tr></tbody>";
      return;
    }
    tabel.innerHTML =
      "<thead><tr><th>No</th><th>Menu</th><th class='kanan'>HPP</th><th class='kanan'>Harga Jual</th><th class='kanan'>Margin</th></tr></thead><tbody>" +
      baris
        .map(function (m, i) {
          return (
            "<tr><td>" +
            (i + 1) +
            "</td>" +
            '<td><span class="sel-nama"><span class="thumb"><i class="fa-solid fa-mug-hot"></i></span>' +
            esc(m.nama) +
            "</span></td>" +
            '<td class="kanan">' +
            rp(m.hpp) +
            "</td>" +
            '<td class="kanan">' +
            rp(m.harga) +
            "</td>" +
            '<td class="kanan ' +
            (m.margin !== null && m.margin >= 60 ? "teks-ok" : "") +
            '">' +
            (m.margin === null ? "–" : num(m.margin, 0) + "%") +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody>";
  } else {
    penjelasan.innerHTML =
      '<i class="fa-solid fa-lightbulb"></i><span><strong>Cara membaca:</strong> gross profit = (harga jual − HPP) × jumlah terjual dalam 30 hari terakhir (dari catatan Stock Usage). Ini keuntungan kotor dari bahan baku saja, belum dikurangi gaji, sewa, listrik, dan biaya lain, jadi <b>bukan laba bersih</b>.</span>';
    const baris = dash.menuRows
      .filter((m) => m.terjual > 0)
      .sort((a, b) => b.grossProfit - a.grossProfit)
      .slice(0, 5);
    if (!baris.length) {
      tabel.innerHTML =
        "<tbody><tr><td>Belum ada penjualan menu yang tercatat di Stock Usage dalam 30 hari terakhir.</td></tr></tbody>";
      return;
    }
    tabel.innerHTML =
      "<thead><tr><th>No</th><th>Menu</th><th class='kanan'>Terjual</th><th class='kanan'>Profit/porsi</th><th class='kanan'>Gross Profit</th></tr></thead><tbody>" +
      baris
        .map(function (m, i) {
          return (
            "<tr><td>" +
            (i + 1) +
            "</td>" +
            '<td><span class="sel-nama"><span class="thumb"><i class="fa-solid fa-mug-hot"></i></span>' +
            esc(m.nama) +
            "</span></td>" +
            '<td class="kanan">' +
            num(m.terjual, 0) +
            "</td>" +
            '<td class="kanan">' +
            rp(m.profitPorsi) +
            "</td>" +
            '<td class="kanan ' +
            (m.grossProfit >= 0 ? "teks-ok" : "teks-danger") +
            '">' +
            rp(m.grossProfit) +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody>";
  }
}

function renderTabelStokBeli() {
  const tabel = $("tabelStokBeli");
  if (galatData || !dash) {
    tabel.innerHTML =
      "<tbody><tr><td>" +
      (galatData ? esc(galatData) : "Memuat data stok...") +
      "</td></tr></tbody>";
    return;
  }
  if (!dash.adaBahan) {
    tabel.innerHTML =
      "<tbody><tr><td>Belum ada bahan baku. Tambahkan bahan di halaman Bahan Baku untuk mulai memantau stok.</td></tr></tbody>";
    return;
  }
  if (!dash.perlu.length) {
    tabel.innerHTML =
      "<tbody><tr><td>Semua stok bahan baku masih aman. Belum ada yang perlu dibeli.</td></tr></tbody>";
    return;
  }
  tabel.innerHTML =
    "<thead><tr><th>Bahan Baku</th><th class='kanan'>Stok</th><th class='kanan'>Sisa hari</th><th>Status</th><th class='kanan'>Saran beli</th></tr></thead><tbody>" +
    dash.perlu
      .map(function (b) {
        const saran = hitungSaran(b);
        return (
          '<tr><td><span class="sel-nama"><span class="thumb"><i class="fa-solid ' +
          b.ikon +
          '"></i></span>' +
          esc(b.nama) +
          "</span></td>" +
          '<td class="kanan">' +
          qty(b.stok, b.satuan) +
          "</td>" +
          '<td class="kanan sel-hari">' +
          (b.hari === null ? "–" : "~" + num(b.hari, 1)) +
          "</td>" +
          '<td><span class="badge badge-' +
          b.status.kelas +
          '">' +
          b.status.teks +
          "</span></td>" +
          '<td class="kanan">' +
          (saran === null
            ? "–"
            : saran > 0
              ? '<span class="teks-danger">' + qty(saran, b.satuan) + "</span>"
              : '<span class="teks-ok">Cukup</span>') +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody>";
}

// ============================================================
// RENDER: Statistical Insights
// ============================================================

function labelKestabilan(c) {
  const l = labelCV(c);
  return l ? l.teks.toLowerCase() : "";
}

function kurangData(minHari, n) {
  return (
    "Butuh minimal " +
    minHari +
    " hari data pemakaian (baru ada " +
    n +
    " hari)."
  );
}

function renderStatistikOverview() {
  const grid = $("gridStatistik");
  const sub = $("subStatistik");
  if (galatData || !dash) {
    sub.textContent = "";
    grid.innerHTML =
      '<p class="stat-kosong">' +
      (galatData ? esc(galatData) : "Memuat data statistik...") +
      "</p>";
    return;
  }
  const st = dash.stat;
  if (st.n === 0 || st.s.total === 0) {
    sub.textContent = "";
    grid.innerHTML =
      '<p class="stat-kosong">Belum ada catatan pemakaian bahan. Statistik akan muncul setelah ada data di Stock Usage.</p>';
    return;
  }
  const n = st.n;
  const s = st.s;
  sub.textContent =
    "Berdasarkan " +
    n +
    " hari terakhir (total bahan g + ml dijumlahkan dalam kg, pcs tidak dihitung).";

  const ada = (min) => n >= min;
  const strip = "–";

  const selisihMeanMedian = ada(MIN.deskriptif) ? s.mean - s.median : 0;
  const adaModus = ada(MIN.deskriptif) && st.modus.nilai.length > 0;
  const modusNilai = adaModus
    ? st.modus.nilai
        .slice(0, 2)
        .map((x) => num(x, 1))
        .join(", ") +
      (st.modus.nilai.length > 2 ? ", ..." : "") +
      " <small>kg/hari</small>"
    : strip;

  const reg = st.reg;
  const slope = reg && isFinite(reg.slope) ? reg.slope : 0;
  const arah = Math.abs(slope) < 0.01 ? "datar" : slope > 0 ? "naik" : "turun";
  const kekuatan = !reg
    ? ""
    : reg.r2 < 0.3
      ? "lemah"
      : reg.r2 < 0.6
        ? "sedang"
        : "kuat";

  const anom = st.anomali;
  const outlierTeks =
    anom.anomali && anom.anomali.length
      ? anom.anomali
          .map((o) => tanggalPendek(o.hari) + " (" + num(o.nilai, 1) + " kg)")
          .join(", ")
      : "Tidak ada";

  const grup = [
    {
      judul: "A. Ukuran Pemusatan Data",
      kartu: [
        {
          ikon: "fa-gauge",
          judul: "Mean (rata-rata)",
          nilai: ada(MIN.deskriptif)
            ? num(s.mean, 2) + " <small>kg/hari</small>"
            : strip,
          arti: ada(MIN.deskriptif)
            ? "Pemakaian bahan baku <b>biasanya sekitar " +
              num(s.mean, 1) +
              " kg per hari</b>. Dipakai sebagai patokan pemakaian normal."
            : kurangData(MIN.deskriptif, n),
        },
        {
          ikon: "fa-chart-simple",
          judul: "Median (nilai tengah)",
          nilai: ada(MIN.deskriptif)
            ? num(s.median, 2) + " <small>kg/hari</small>"
            : strip,
          arti: ada(MIN.deskriptif)
            ? selisihMeanMedian > 0.2
              ? "Median lebih kecil dari rata-rata, artinya ada <b>beberapa hari sangat ramai</b> yang menarik rata-rata naik. Untuk hari biasa, median lebih mewakili."
              : "Median hampir sama dengan rata-rata, artinya <b>pemakaian cukup merata</b> dari hari ke hari."
            : kurangData(MIN.deskriptif, n),
        },
        {
          ikon: "fa-bars-staggered",
          judul: "Modus (nilai terbanyak)",
          nilai: modusNilai,
          arti: !ada(MIN.deskriptif)
            ? kurangData(MIN.deskriptif, n)
            : adaModus
              ? "Pemakaian yang paling sering terjadi, muncul <b>" +
                st.modus.frekuensi +
                " hari</b> (dibulatkan ke 0,1 kg). Menunjukkan pemakaian yang paling umum."
              : "Belum ada nilai pemakaian yang berulang, jadi modus belum bisa ditentukan.",
        },
      ],
    },
    {
      judul: "B. Ukuran Penyebaran Data",
      kartu: [
        {
          ikon: "fa-wave-square",
          judul: "Standar deviasi",
          nilai: ada(MIN.sebaran) ? num(s.sd, 2) + " <small>kg</small>" : strip,
          arti: ada(MIN.sebaran)
            ? "Ukuran seberapa jauh pemakaian harian melenceng dari rata-rata. Umumnya pemakaian berkisar <b>" +
              num(Math.max(0, s.mean - s.sd), 1) +
              " – " +
              num(s.mean + s.sd, 1) +
              " kg</b> per hari. Makin kecil, makin mudah diprediksi."
            : kurangData(MIN.sebaran, n),
        },
        {
          ikon: "fa-square-root-variable",
          judul: "Varians",
          nilai: ada(MIN.sebaran)
            ? num(s.varians, 2) + " <small>kg²</small>"
            : strip,
          arti: ada(MIN.sebaran)
            ? "Kuadrat dari standar deviasi. Makin besar, makin <b>tidak seragam</b> pemakaian dari hari ke hari." +
              (s.cv !== null
                ? " Koefisien variasi: <b>" +
                  num(s.cv, 1) +
                  "%</b> (" +
                  labelKestabilan(s.cv) +
                  ")."
                : "")
            : kurangData(MIN.sebaran, n),
        },
        {
          ikon: "fa-arrows-left-right",
          judul: "Range (jangkauan)",
          nilai: ada(MIN.deskriptif)
            ? num(s.rentang, 1) + " <small>kg</small>"
            : strip,
          arti: ada(MIN.deskriptif)
            ? "Selisih hari paling ramai (<b>" +
              num(s.maks, 1) +
              " kg</b>) dan hari paling sepi (<b>" +
              num(s.min, 1) +
              " kg</b>). Stok cadangan sebaiknya cukup untuk hari tersibuk."
            : kurangData(MIN.deskriptif, n),
        },
        {
          ikon: "fa-triangle-exclamation",
          judul: "Outlier (nilai tidak biasa)",
          nilai: ada(MIN.anomali)
            ? anom.anomali.length
              ? anom.anomali.length + " <small>hari</small>"
              : strip
            : strip,
          arti: ada(MIN.anomali)
            ? anom.anomali.length
              ? "Ada hari dengan pemakaian jauh di luar kebiasaan (lebih dari 2 standar deviasi dari rata-rata)."
              : "Tidak ada hari dengan pemakaian yang jauh di luar kebiasaan."
            : kurangData(MIN.anomali, n),
        },
      ],
    },
    {
      judul: "C. Analisis Pola Penggunaan",
      kartu: [
        {
          ikon: "fa-rotate",
          judul: "Rata-rata bergerak 7 hari",
          nilai: ada(MIN.bergerak)
            ? num(st.ma7, 2) + " <small>kg/hari</small>"
            : strip,
          arti: ada(MIN.bergerak)
            ? "Rata-rata 7 hari terakhir, lebih peka pada kondisi terbaru daripada rata-rata " +
              n +
              " hari (" +
              num(s.mean, 1) +
              " kg)."
            : kurangData(MIN.bergerak, n),
        },
        {
          ikon: "fa-arrow-trend-up",
          judul: "Tren penggunaan",
          nilai:
            ada(MIN.bergerak) && reg
              ? (slope >= 0 ? "+" : "−") +
                num(Math.abs(slope) * 1000, 0) +
                " <small>g/hari²</small>"
              : strip,
          arti:
            ada(MIN.bergerak) && reg
              ? "Pemakaian cenderung <b>" +
                arah +
                "</b> sekitar " +
                num(Math.abs(slope) * 1000, 0) +
                " gram tiap hari. Kekuatan pola: <b>" +
                kekuatan +
                "</b> (R² = " +
                num(reg.r2, 2) +
                "), jadi " +
                (kekuatan === "lemah"
                  ? "jangan terlalu bergantung pada tren ini."
                  : "tren ini cukup bisa dipercaya.")
              : kurangData(MIN.bergerak, n),
        },
        {
          ikon: "fa-magnifying-glass-chart",
          judul: "Deteksi hari tidak biasa",
          nilai: ada(MIN.anomali)
            ? anom.anomali.length + " <small>hari</small>"
            : strip,
          arti: ada(MIN.anomali)
            ? "Hari terdeteksi: <b>" +
              outlierTeks +
              "</b>." +
              (anom.anomali.length
                ? " Cek apakah ada acara ramai, salah catat, atau bahan terbuang."
                : "")
            : kurangData(MIN.anomali, n),
        },
        {
          ikon: "fa-boxes-stacked",
          judul: "Prediksi kebutuhan stok",
          nilai: st.prakiraan
            ? num(st.prakiraan.total, 1) + " <small>kg / 7 hari</small>"
            : strip,
          arti: st.prakiraan
            ? "Perkiraan total pemakaian <b>7 hari ke depan</b>" +
              (st.prakiraan.metode === "tren"
                ? ", dihitung dari tren pemakaian."
                : ", dihitung dari rata-rata 7 hari terakhir.") +
              " Hanya perkiraan, bukan kepastian."
            : kurangData(MIN.prakiraan, n),
        },
      ],
    },
  ];

  grid.innerHTML = grup
    .map(function (g) {
      return (
        '<div class="stat-grup"><h4 class="stat-grup-judul">' +
        g.judul +
        '</h4><div class="grid-stat">' +
        g.kartu
          .map(function (k) {
            return (
              '<div class="stat-kartu">' +
              '<div class="atas"><i class="fa-solid ' +
              k.ikon +
              '"></i>' +
              k.judul +
              "</div>" +
              '<div class="nilai">' +
              k.nilai +
              "</div>" +
              '<p class="arti">' +
              k.arti +
              "</p></div>"
            );
          })
          .join("") +
        "</div></div>"
      );
    })
    .join("");
}

// ============================================================
// GRAFIK (Chart.js)
// ============================================================

function atasiGaya() {
  if (gayaGrafikSiap) return;
  gayaGrafikSiap = true;
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11.5;
  const gelap = adaGelap();
  Chart.defaults.color = gelap ? "#c9d8cf" : "#4d6a5d";
  Chart.defaults.borderColor = gelap
    ? "rgba(255, 255, 255, 0.1)"
    : "rgba(27, 67, 50, 0.08)";
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.plugins.tooltip.backgroundColor = gelap
    ? "#0b130f"
    : "#17352a";
  Chart.defaults.plugins.tooltip.borderColor = "rgba(255, 255, 255, 0.15)";
  Chart.defaults.plugins.tooltip.borderWidth = gelap ? 1 : 0;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
}

function dataPenggunaan(mode) {
  const warna = adaGelap() ? WARNA_LINI_GELAP : WARNA_LINI_TERANG;
  const { days28, lini } = dash.penggunaan;
  let labels;
  let ambil;
  if (mode === "mingguan") {
    // 4 minggu terakhir (28 hari), tiap minggu dijumlahkan
    const batas = [0, 1, 2, 3].map((w) => [w * 7, w * 7 + 7]);
    labels = batas.map(
      ([a, z]) =>
        tanggalPendek(days28[a]) + " – " + tanggalPendek(days28[z - 1]),
    );
    ambil = (seri) =>
      batas.map(([a, z]) => seri.slice(a, z).reduce((s, x) => s + x, 0));
  } else {
    labels = days28.slice(-7).map((d) => tanggalPendek(d));
    ambil = (seri) => seri.slice(-7);
  }
  return {
    labels: labels,
    datasets: lini.map((l, i) => ({
      label: l.nama + " (" + l.satuan + ")",
      nama: l.nama,
      satuan: l.satuan,
      data: ambil(l.seri),
      borderColor: warna[i % warna.length],
      backgroundColor: warna[i % warna.length],
      tension: 0.35,
      borderWidth: 2.2,
      pointRadius: 3,
      pointHoverRadius: 5,
    })),
  };
}

function renderGrafikPenggunaan() {
  const kanvas = $("grafikPenggunaan");
  const kosong = !dash || !dash.penggunaan.lini.length;
  $("kosongPenggunaan").hidden = !kosong;
  kanvas.parentElement.hidden = kosong;

  if (grafikPenggunaan) {
    grafikPenggunaan.destroy();
    grafikPenggunaan = null;
  }
  if (kosong || typeof Chart === "undefined") return;
  atasiGaya();

  grafikPenggunaan = new Chart(kanvas, {
    type: "line",
    data: dataPenggunaan(modePenggunaan),
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { position: "top", align: "end" },
        tooltip: {
          callbacks: {
            label: (c) =>
              " " + c.dataset.nama + ": " + qty(c.parsed.y, c.dataset.satuan),
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          title: { display: true, text: "g / ml / pcs" },
          ticks: { callback: (v) => num(v, 0) },
        },
        x: { grid: { display: false } },
      },
    },
  });
}

function pasangTogglePenggunaan() {
  $("toggleRentang").addEventListener("click", function (e) {
    const btn = e.target.closest("button[data-mode]");
    if (!btn) return;
    modePenggunaan = btn.getAttribute("data-mode");
    this.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("aktif", b === btn),
    );
    $("judulPenggunaan").innerHTML =
      "Penggunaan Bahan Baku <small>(" +
      (modePenggunaan === "harian" ? "7 Hari Terakhir" : "4 Minggu Terakhir") +
      ")</small>";
    if (dash) renderGrafikPenggunaan();
  });
}

// ============================================================
// DATA REALTIME (Firestore) + RENDER GABUNGAN
// ============================================================

function dataSiap() {
  return Object.values(muat).every(Boolean);
}

function jadwalRender() {
  if (jadwalRenderId) return;
  jadwalRenderId = setTimeout(function () {
    jadwalRenderId = null;
    renderSemua();
  }, 60);
}

// Klik lonceng: gulir ke kartu "Stok yang Perlu Dibeli", lalu beri
// efek sorot (bayangan berdenyut) setelah kartu sampai di layar.
let timerSorot = null;
function sorotKartuStokBeli() {
  const kartu = $("kartuStokBeli");
  if (!kartu) return;
  clearTimeout(timerSorot);
  kartu.classList.remove("kartu-sorot");

  let sudah = false;
  function nyalakan() {
    if (sudah) return;
    sudah = true;
    window.removeEventListener("scrollend", nyalakan);
    void kartu.offsetWidth; // mulai ulang animasi kalau diklik lagi
    kartu.classList.add("kartu-sorot");
    timerSorot = setTimeout(function () {
      kartu.classList.remove("kartu-sorot");
    }, 3200);
  }

  const r = kartu.getBoundingClientRect();
  const sudahDiTempat =
    Math.abs(r.top + r.height / 2 - window.innerHeight / 2) < 8;
  kartu.scrollIntoView({ behavior: "smooth", block: "center" });
  if (sudahDiTempat) {
    nyalakan();
  } else {
    window.addEventListener("scrollend", nyalakan); // browser modern
    setTimeout(nyalakan, 900); // cadangan untuk browser tanpa scrollend
  }
}

function renderSemua() {
  if (galatData) {
    dash = null;
  } else if (dataSiap()) {
    dash = hitungModel();
  } else {
    return;
  }

  renderKpi();
  renderNotifikasi();
  renderTabelMenu();
  renderTabelStokBeli();
  renderStatistikOverview();
  renderGrafikPenggunaan();

  // Info awal untuk toko yang datanya masih kosong
  $("infoMulai").hidden = !dash || dash.adaData;

  // Angka merah di lonceng = jumlah bahan yang perlu dibeli
  setJumlahNotifikasi(
    dash ? dash.perlu.length : 0,
    loncengDipasang ? null : sorotKartuStokBeli,
  );
  loncengDipasang = true;
}

function galatMuat(err) {
  console.error("Gagal memuat data dashboard:", err);
  galatData =
    err && err.code === "permission-denied"
      ? "Tidak punya izin membaca data toko ini. Muat ulang halaman atau login ulang."
      : "Gagal memuat data. Periksa koneksi internet lalu muat ulang halaman.";
  renderSemua();
}

function dengarData(nama, q, pembaca, simpan) {
  penghentiData.push(
    onSnapshot(
      q,
      function (snap) {
        simpan(snap.docs.map(pembaca));
        muat[nama] = true;
        jadwalRender();
      },
      galatMuat,
    ),
  );
}

function mulaiData() {
  const koleksi = (nama) => collection(db, "shops", shopId, nama);
  dengarData(
    "ingredients",
    koleksi("ingredients"),
    bacaBahan,
    (v) => (data.bahan = v),
  );
  dengarData("menus", koleksi("menus"), bacaMenu, (v) => (data.menus = v));
  dengarData(
    "stockUsage",
    query(
      koleksi("stockUsage"),
      orderBy("tanggal", "desc"),
      limit(BATAS.usage),
    ),
    bacaUsageDash,
    (v) => (data.usage = v),
  );
  dengarData(
    "waste",
    query(koleksi("waste"), orderBy("tanggal", "desc"), limit(BATAS.waste)),
    bacaWasteDash,
    (v) => (data.waste = v),
  );
  dengarData(
    "stockIn",
    query(koleksi("stockIn"), orderBy("tanggal", "desc"), limit(BATAS.stockIn)),
    bacaStockIn,
    (v) => (data.stockIn = v),
  );
  dengarData(
    "opnames",
    query(koleksi("opnames"), orderBy("tanggal", "desc"), limit(BATAS.opnames)),
    bacaOpnameDash,
    (v) => (data.opnames = v),
  );
}

// ============================================================
// KEUANGAN (data asli, khusus owner)
//
// Semua rumus ada di core/keuangan-hitung.js (dipakai juga oleh halaman
// Keuangan, jadi angkanya selalu sama). Di sini hanya memuat data bulan
// ini dan menampilkannya. Staff tidak memuat apa-apa dari bagian ini.
//
// Pembanding: "bulan ini sampai hari ini" dibandingkan dengan jumlah hari
// yang sama di bulan lalu, supaya tidak tampak turun hanya karena bulan
// ini belum selesai.
// ============================================================

const keu = {
  aktif: false,
  shopId: "",
  rentang: null,
  rentangLalu: null,
  data: {
    pesanan: [],
    stockIn: [],
    stockUsage: [],
    waste: [],
    petaBahan: new Map(),
  },
  muat: { pesanan: false, stockIn: false, stockUsage: false, bahan: false },
  galat: null,
  model: null,
  modelLalu: null,
  penghenti: [],
  grafik: null,
  jadwal: null,
};

function angkaAtauNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function bacaTanggal(v) {
  return v && typeof v.toDate === "function" ? v.toDate() : null;
}

// Pembaca dokumen (sama dengan yang dipakai halaman Keuangan)
function bacaStockIn(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    bahanNama: String(x.bahanNama || ""),
    satuan: String(x.satuan || ""),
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
    orderId: String(x.orderId || ""),
    batal: x.batal === true,
    dilewati: x.dilewati === true,
    rincian: Array.isArray(x.rincian)
      ? x.rincian.map(function (r) {
          return {
            bahanId: String((r && r.bahanId) || ""),
            jumlah: Number(r && r.jumlah) || 0,
            // null = catatan lama (harga bahan belum ikut disimpan)
            hargaPerSatuan: angkaAtauNull(r && r.hargaPerSatuan),
          };
        })
      : [],
  };
}

function keuSiap() {
  const m = keu.muat;
  return m.pesanan && m.stockIn && m.stockUsage && m.bahan;
}

// Banyak snapshot bisa datang berdekatan; gabungkan jadi satu render
function jadwalKeuangan() {
  if (keu.jadwal) return;
  keu.jadwal = setTimeout(function () {
    keu.jadwal = null;
    renderKeuangan();
  }, 60);
}

function galatKeuangan(err) {
  console.error("Gagal memuat data keuangan:", err);
  keu.galat =
    err && err.code === "permission-denied"
      ? "Tidak punya izin membaca data keuangan."
      : "Gagal memuat data keuangan. Periksa koneksi internet lalu muat ulang halaman.";
  renderKeuangan();
}

function langgananKoleksi(nama, pembaca, simpan, span) {
  const q = query(
    collection(db, "shops", keu.shopId, nama),
    where("tanggal", ">=", Timestamp.fromDate(span.dari)),
    where("tanggal", "<", Timestamp.fromDate(span.sampai)),
    orderBy("tanggal", "desc"),
  );
  return onSnapshot(
    q,
    function (snap) {
      simpan(snap.docs.map(pembaca));
      keu.muat[nama] = true;
      jadwalKeuangan();
    },
    galatKeuangan,
  );
}

function mulaiKeuangan(profil) {
  keu.aktif = true;
  keu.shopId = profil.shopId;
  document.getElementById("bagianKeuangan").hidden = false;

  const sekarang = new Date();
  keu.rentang = rentangBulan(sekarang.getFullYear(), sekarang.getMonth());
  const bulanLalu = rentangBulan(
    sekarang.getFullYear(),
    sekarang.getMonth() - 1,
  );
  // Jumlah hari yang sama dengan bulan ini sampai hari ini
  const setara = new Date(
    bulanLalu.dari.getFullYear(),
    bulanLalu.dari.getMonth(),
    bulanLalu.dari.getDate() + sekarang.getDate(),
  );
  keu.rentangLalu = {
    dari: bulanLalu.dari,
    sampai: setara < bulanLalu.sampai ? setara : bulanLalu.sampai,
  };

  document.getElementById("subKeuangan").textContent =
    "(" +
    sekarang.toLocaleDateString("id-ID", { month: "long", year: "numeric" }) +
    ")";

  if (!keu.shopId) {
    galatKeuangan(new Error("shopId kosong"));
    return;
  }

  const span = { dari: keu.rentangLalu.dari, sampai: keu.rentang.sampai };

  keu.penghenti.push(
    langgananPesananRentang(
      span.dari,
      span.sampai,
      function (daftar) {
        keu.data.pesanan = daftar;
        keu.muat.pesanan = true;
        jadwalKeuangan();
      },
      galatKeuangan,
    ),
  );
  keu.penghenti.push(
    langgananKoleksi(
      "stockIn",
      bacaStockIn,
      (v) => (keu.data.stockIn = v),
      span,
    ),
  );
  keu.penghenti.push(
    langgananKoleksi(
      "stockUsage",
      bacaUsage,
      (v) => (keu.data.stockUsage = v),
      span,
    ),
  );
  // Harga bahan sekarang: dipakai hanya untuk catatan Penggunaan lama
  keu.penghenti.push(
    onSnapshot(
      collection(db, "shops", keu.shopId, "ingredients"),
      function (snap) {
        const peta = new Map();
        snap.docs.forEach(function (d) {
          peta.set(d.id, {
            hargaPerSatuan: angkaAtauNull(d.data().hargaPerSatuan),
          });
        });
        keu.data.petaBahan = peta;
        keu.muat.bahan = true;
        jadwalKeuangan();
      },
      galatKeuangan,
    ),
  );
}

// "▲ 12,5% dari bulan lalu". bagusKalau: "naik" (pendapatan, selisih)
// atau "turun" (pengeluaran). Kelas warna memakai .kpi-delta yang ada.
function teksDelta(sekarang, sebelumnya, bagusKalau) {
  const persen = persenPerubahan(sekarang, sebelumnya);
  if (persen === null) return "Belum ada pembanding bulan lalu";
  if (persen === 0) return "Sama dengan bulan lalu";
  const naik = persen > 0;
  const baik = bagusKalau === "naik" ? naik : !naik;
  const kelas = baik ? (naik ? "naik" : "turun") : "buruk";
  return (
    '<b class="' +
    kelas +
    '">' +
    (naik ? "▲ " : "▼ ") +
    num(Math.abs(persen), 1) +
    "%</b> dari bulan lalu"
  );
}

// Isi kartu KPI "Pembelian Bahan Baku (bulan ini)"
function kpiPembelian() {
  if (!keu.aktif) {
    return { nilai: "Khusus owner", delta: "Hanya terlihat oleh owner" };
  }
  if (keu.galat) {
    return { nilai: "–", delta: "Gagal memuat data" };
  }
  if (!keuSiap() || !keu.model) {
    return { nilai: "Memuat...", delta: "&nbsp;" };
  }
  return {
    nilai: rp(keu.model.pengeluaran.total),
    delta: teksDelta(
      keu.model.pengeluaran.total,
      keu.modelLalu.pengeluaran.total,
      "turun",
    ),
  };
}

function renderKeuangan() {
  const wadah = document.getElementById("keuanganKartu");

  if (keu.galat) {
    wadah.innerHTML =
      '<p class="status-keuangan galat"><i class="fa-solid fa-circle-exclamation"></i> ' +
      esc(keu.galat) +
      "</p>";
    keu.model = null;
    renderKpi();
    return;
  }
  if (!keuSiap()) return;

  keu.model = ringkasKeuangan(keu.data, keu.rentang);
  keu.modelLalu = ringkasKeuangan(keu.data, keu.rentangLalu);
  const m = keu.model;
  const l = keu.modelLalu;
  const laba = m.laba;

  let labaNilai = "–";
  let labaSub = "Belum ada pesanan yang punya catatan Penggunaan";
  if (laba.pesananTercocok > 0) {
    labaNilai = rp(laba.labaKotor);
    labaSub =
      "Dari " +
      laba.pesananTercocok +
      " dari " +
      m.pendapatan.jumlahPesanan +
      " pesanan" +
      (laba.adaPerkiraan ? " (perkiraan)" : "");
  }
  const labaMinus = laba.pesananTercocok > 0 && laba.labaKotor < 0;

  const item = [
    {
      ikon: "fa-sack-dollar",
      kelas: "",
      label: "Pendapatan",
      nilai: rp(m.pendapatan.total),
      sub:
        m.pendapatan.jumlahPesanan +
        " pesanan selesai · " +
        teksDelta(m.pendapatan.total, l.pendapatan.total, "naik"),
    },
    {
      ikon: "fa-cart-shopping",
      kelas: "warn",
      label: "Pengeluaran",
      nilai: rp(m.pengeluaran.total),
      sub:
        m.pengeluaran.jumlahBaris +
        " item pembelian · " +
        teksDelta(m.pengeluaran.total, l.pengeluaran.total, "turun"),
    },
    {
      ikon: "fa-scale-balanced",
      kelas: m.keuntungan < 0 ? "danger" : "",
      minus: m.keuntungan < 0,
      label: "Estimasi Selisih",
      nilai: rp(m.keuntungan),
      sub:
        "Pendapatan − pembelian · " +
        teksDelta(m.keuntungan, l.keuntungan, "naik"),
    },
    {
      ikon: "fa-chart-pie",
      kelas: labaMinus ? "danger" : "",
      minus: labaMinus,
      label: "Laba Kotor",
      nilai: labaNilai,
      sub: labaSub,
    },
  ];

  let html = item
    .map(
      (k) =>
        '<div class="keuangan-item"><div class="keuangan-item-ikon ' +
        k.kelas +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div><div class="keuangan-item-isi">' +
        '<p class="keuangan-item-label">' +
        k.label +
        '</p><p class="keuangan-item-nilai' +
        (k.minus ? " minus" : "") +
        '">' +
        k.nilai +
        '</p><p class="keuangan-item-sub">' +
        k.sub +
        "</p></div></div>",
    )
    .join("");

  const catatan = [];
  if (m.peringatan.pembelianTanpaHarga > 0) {
    catatan.push(
      m.peringatan.pembelianTanpaHarga +
        " pembelian belum punya harga, jadi pengeluaran mungkin kurang dari sebenarnya.",
    );
  }
  if (m.peringatan.pesananTanpaCatatan > 0) {
    catatan.push(
      m.peringatan.pesananTanpaCatatan +
        " pesanan belum punya catatan Penggunaan, jadi tidak ikut laba kotor.",
    );
  }
  if (catatan.length) {
    html +=
      '<p class="keuangan-catatan"><i class="fa-solid fa-triangle-exclamation"></i> ' +
      esc(catatan.join(" ")) +
      "</p>";
  }
  wadah.innerHTML = html;

  renderKpi(); // kartu "Pembelian Bahan Baku" ikut data asli
  renderGrafikKeuangan();
}

function renderGrafikKeuangan() {
  const kanvas = document.getElementById("grafikKeuangan");
  const sekarang = new Date();
  // Hari yang belum terjadi tidak digambar
  const deret = deretHarian(keu.data, keu.rentang).filter(
    (e) => e.tanggal <= sekarang,
  );
  const kosong = deret.every((e) => e.pendapatan === 0 && e.pengeluaran === 0);

  document.getElementById("kosongKeuangan").hidden = !kosong;
  kanvas.parentElement.hidden = kosong;

  if (keu.grafik) {
    keu.grafik.destroy();
    keu.grafik = null;
  }
  if (kosong || typeof Chart === "undefined") return;

  const gelap = document.documentElement.getAttribute("data-tema") === "gelap";

  atasiGaya();
  keu.grafik = new Chart(kanvas, {
    type: "bar",
    data: {
      labels: deret.map((e) => tanggalPendek(e.tanggal)),
      datasets: [
        {
          label: "Pendapatan",
          data: deret.map((e) => e.pendapatan),
          backgroundColor: "#2d6a4f", // hijau (selaras list kartu)
          borderRadius: 4,
          maxBarThickness: 18,
        },
        {
          label: "Pengeluaran",
          data: deret.map((e) => e.pengeluaran),
          backgroundColor: "#d98a1f",
          borderRadius: 4,
          maxBarThickness: 18,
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
          labels: {
            usePointStyle: true,
            pointStyle: "circle",
            boxWidth: 8,
          },
        },
        tooltip: {
          callbacks: {
            label: (c) => " " + c.dataset.label + ": " + rp(c.parsed.y),
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkip: true },
        },
        y: {
          beginAtZero: true,
          border: { display: false },
          ticks: {
            callback: function (v) {
              return v >= 1000000
                ? num(v / 1000000, 1) + " jt"
                : v >= 1000
                  ? num(v / 1000, 0) + " rb"
                  : v;
            },
          },
        },
      },
    },
  });
}

// Hentikan langganan Firestore saat halaman ditutup
window.addEventListener("pagehide", function () {
  penghentiData.concat(keu.penghenti).forEach(function (f) {
    try {
      f();
    } catch (e) {
      /* abaikan */
    }
  });
  penghentiData = [];
  keu.penghenti = [];
});

// ============================================================
// ANIMASI SAMBUTAN (hanya sekali setelah login)
//
// 1. Layar bersih, tulisan "Selamat datang, <nama>" fade in di tengah.
// 2. Tulisan mengecil + fade out.
// 3. Semua kartu "ditarik" dari tengah layar ke posisinya masing-masing,
//    lalu sapaan muncul di bagian atas dashboard.
// Dilewati kalau bukan baru login, atau pengguna memilih "kurangi gerakan".
// ============================================================

function mulaiSambutan(nama, user) {
  const html = document.documentElement;
  let baruLogin = false;
  try {
    // Cara 1: flag dari halaman login
    baruLogin = !!sessionStorage.getItem("smartstock_sambutan");
    sessionStorage.removeItem("smartstock_sambutan");
    // Cara 2 (cadangan): waktu login terakhir dari Firebase berubah
    // = user baru saja login ulang (setelah logout), bukan sekadar refresh.
    const waktu = user && user.metadata ? user.metadata.lastSignInTime : "";
    const kunci = "smartstock_login_terakhir_" + (user ? user.uid : "");
    if (waktu && localStorage.getItem(kunci) !== waktu) {
      baruLogin = true;
      localStorage.setItem(kunci, waktu);
    }
  } catch (e) {
    /* abaikan */
  }
  const kurangiGerak = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (!baruLogin || kurangiGerak || !document.body.animate) {
    html.classList.remove("sambutan-aktif");
    return;
  }

  html.classList.add("sambutan-aktif", "sambutan-kunci");
  window.scrollTo(0, 0);

  // Area dashboard (di kanan sidebar)
  const main = document.querySelector(".main");
  const kiri = main ? main.getBoundingClientRect().left : 0;

  const layar = document.createElement("div");
  layar.className = "sambutan-layar";
  layar.style.left = kiri + "px";
  const teks = document.createElement("h1");
  teks.className = "sambutan-teks";
  teks.textContent = "Selamat datang, " + nama;
  layar.appendChild(teks);
  document.body.appendChild(layar);

  const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  let selesai = false;

  function bereskan() {
    if (selesai) return;
    selesai = true;
    html.classList.remove("sambutan-aktif", "sambutan-kunci");
    layar.remove();
  }

  function tarikKartu() {
    // Hitung posisi sebelum konten ditampilkan kembali
    const pusatX = kiri + (window.innerWidth - kiri) / 2;
    const pusatY = window.innerHeight / 2;
    const sapaan = document.querySelector(".sapaan-halaman");
    const kartu = Array.from(
      document.querySelectorAll(
        ".konten-halaman .kartu-dash, .konten-halaman .grid-12 > article",
      ),
    ).filter(function (el, i, arr) {
      return arr.indexOf(el) === i && el.offsetParent !== null;
    });

    const info = kartu.map(function (el) {
      const r = el.getBoundingClientRect();
      return {
        el: el,
        dx: pusatX - (r.left + r.width / 2),
        dy: pusatY - (r.top + r.height / 2),
      };
    });

    bereskan(); // tampilkan konten; animasi di bawah menimpa tampilan awalnya

    let terakhir = 0;
    info.forEach(function (k, i) {
      const jeda = Math.min(i * 80, 560);
      terakhir = Math.max(terakhir, jeda + 950);
      k.el.animate(
        [
          {
            transform: "translate(" + k.dx + "px, " + k.dy + "px) scale(0.25)",
            opacity: 0,
          },
          { opacity: 1, offset: 0.35 },
          { transform: "translate(0, 0) scale(1)", opacity: 1 },
        ],
        { duration: 950, delay: jeda, easing: EASE, fill: "backwards" },
      );
    });

    if (sapaan) {
      sapaan.animate(
        [
          { opacity: 0, transform: "translateY(-18px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 800, delay: 350, easing: EASE, fill: "backwards" },
      );
    }
  }

  // Tahap 1: tulisan muncul (fade in) lalu bertahan sebentar
  const masuk = teks.animate(
    [
      { opacity: 0, transform: "scale(0.92)" },
      { opacity: 1, transform: "scale(1)" },
    ],
    { duration: 900, easing: "ease-out", fill: "forwards" },
  );

  masuk.finished
    .then(function () {
      return new Promise((r) => setTimeout(r, 1100));
    })
    .then(function () {
      // Tahap 2: mengecil dan memudar
      return teks.animate(
        [
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0, transform: "scale(0.55)" },
        ],
        { duration: 650, easing: "ease-in", fill: "forwards" },
      ).finished;
    })
    .then(tarikKartu) // Tahap 3
    .catch(bereskan);

  // Pengaman: jangan sampai konten tertahan kalau ada yang gagal
  setTimeout(bereskan, 6000);
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "dashboard", user: user, profil: profil });
  mulaiSambutan(
    profil.namaDepan || (profil.role === "owner" ? "Owner" : "Staff"),
    user,
  );

  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";

  // Dashboard Staff = dashboard operasional (tanpa keuangan dan gross profit)
  if (!adalahOwner) {
    const tabProfit = document.querySelector(
      '#tabMenu button[data-tab="profit"]',
    );
    if (tabProfit) tabProfit.remove();
    tabMenuAktif = "hpp";
    const teksSapaan = document.querySelector(
      ".sapaan-teks > p:not(.info-mulai)",
    );
    if (teksSapaan)
      teksSapaan.textContent =
        "Berikut adalah ringkasan stok dan aktivitas operasional toko hari ini.";
  }

  $("judulSapaan").textContent =
    "Selamat datang, " +
    (profil.namaDepan || (profil.role === "owner" ? "Owner" : "Staff")) +
    "!";

  // Tampilan awal (menunggu data dari Firestore)
  renderKpi();
  renderNotifikasi();
  renderTabelMenu();
  renderTabelStokBeli();
  renderStatistikOverview();

  if (typeof Chart === "undefined") {
    tampilkanToast(
      "Grafik gagal dimuat. Cek koneksi internet lalu muat ulang halaman.",
    );
  }

  if (!shopId) {
    galatMuat(new Error("shopId kosong"));
    return;
  }

  if (profil.role === "owner") mulaiKeuangan(profil);
  mulaiData();

  // Tab tabel menu
  $("tabMenu").addEventListener("click", function (e) {
    const btn = e.target.closest("button[data-tab]");
    if (!btn) return;
    tabMenuAktif = btn.getAttribute("data-tab");
    this.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("aktif", b === btn),
    );
    renderTabelMenu();
  });

  pasangTogglePenggunaan();

  // Tombol/link ke halaman lain
  document.querySelectorAll("[data-ke]").forEach(function (el) {
    el.addEventListener("click", function () {
      window.location.href = el.getAttribute("data-ke");
    });
  });
});
