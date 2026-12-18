// keuangan.js
// ============================================================
// Halaman Keuangan SmartStock. Khusus owner.
//
// Menampilkan, untuk satu periode:
//   Pendapatan  = pesanan Roadside berstatus "selesai" (hanya dibaca)
//   Pengeluaran = jumlah totalHarga pembelian (stockIn) yang tidak batal
//   Keuntungan  = Pendapatan - Pengeluaran
//   Laba kotor  = Pendapatan - HPP, dicocokkan per pesanan
//   Waste       = info tambahan saja (tidak dikurangkan lagi)
//
// SEMUA rumus ada di core/keuangan-hitung.js (dipakai juga oleh
// Dashboard), file ini hanya memuat data, menampilkan, dan export.
//
// Sumber data:
//   Roadside : koleksi Pesanan (core/roadside-pesanan.js)
//   SmartStock: shops/{shopId}/stockIn, stockUsage, waste, ingredients
//
// Memuat data periode ini DAN periode sebelumnya dengan panjang yang
// sama (untuk perbandingan "vs periode lalu"). Semua query memakai satu
// field (waktu / tanggal), jadi tidak butuh index tambahan.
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
  where,
  orderBy,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, qty, tanggalPendek } from "./core/format.js";
import {
  rentangBulan,
  rentangDariTeks,
  rentangSebelumnya,
  ringkasKeuangan,
  persenPerubahan,
  deretHarian,
  daftarPembelian,
  daftarPesananDenganHpp,
} from "./core/keuangan-hitung.js";
import { langgananPesananRentang } from "./core/roadside-pesanan.js";
import { bersih } from "./core/laporan-pdf.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];
const NAMA_TOKO_CADANGAN = "Toko Anda";
const BARIS_AWAL = 100; // baris tabel yang tampil sebelum "Tampilkan lebih banyak"
const MAKS_HARI = 366; // batas rentang tanggal pilihan sendiri

const $ = (id) => document.getElementById(id);

// ============================================================
// STATE
// ============================================================

let shopId = "";
let namaToko = NAMA_TOKO_CADANGAN;
let pembuat = "";

let rentang = null; // periode yang dipilih
let rentangLalu = null; // periode pembanding

const data = {
  pesanan: [],
  stockIn: [],
  stockUsage: [],
  waste: [],
  petaBahan: new Map(),
};
const muat = {
  pesanan: false,
  stockIn: false,
  stockUsage: false,
  waste: false,
  bahan: false,
};
let galatMuat = null;

let penghenti = []; // fungsi berhenti langganan periode berjalan
let hentiBahan = null;
let generasi = 0; // penanda: abaikan data dari langganan yang sudah lama

let tabAktif = "pesanan";
let jumlahTampil = BARIS_AWAL;
let model = null; // hasil perhitungan periode ini
let modelLalu = null; // hasil perhitungan periode sebelumnya
let grafik = null;
let jadwal = null;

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

function awalHari(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function tanggalLengkap(d) {
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function tanggalJam(d) {
  if (!d) return "–";
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Hari terakhir yang ikut dihitung (rentang berakhir di awal hari berikutnya)
function hariTerakhir(r) {
  return new Date(r.sampai.getTime() - 1);
}

function labelRentang(r) {
  return tanggalLengkap(r.dari) + " – " + tanggalLengkap(hariTerakhir(r));
}

function angkaAtauNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function bacaTanggal(v) {
  return v && typeof v.toDate === "function" ? v.toDate() : null;
}

// ============================================================
// PEMBACA DOKUMEN FIRESTORE
// ============================================================

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    hargaPerSatuan: angkaAtauNull(x.hargaPerSatuan),
  };
}

function bacaStockIn(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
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
    orderId: String(x.orderId || ""),
    batal: x.batal === true,
    dilewati: x.dilewati === true,
    rincian: Array.isArray(x.rincian)
      ? x.rincian.map(function (r) {
          return {
            bahanId: String((r && r.bahanId) || ""),
            jumlah: Number(r && r.jumlah) || 0,
            // null = catatan lama (sebelum harga ikut disimpan)
            hargaPerSatuan: angkaAtauNull(r && r.hargaPerSatuan),
          };
        })
      : [],
  };
}

function bacaWaste(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    kerugian: Number(x.kerugian) || 0,
    batal: x.batal === true,
  };
}

// ============================================================
// PERIODE
// ============================================================

// Mengembalikan { rentang } kalau valid, atau { galat: "teks" }
function bacaPeriode() {
  const kode = $("selPeriode").value;
  const sekarang = new Date();
  const hariIni = awalHari(sekarang);
  const besok = new Date(
    hariIni.getFullYear(),
    hariIni.getMonth(),
    hariIni.getDate() + 1,
  );

  if (kode === "bulan-ini") {
    return {
      rentang: rentangBulan(sekarang.getFullYear(), sekarang.getMonth()),
    };
  }
  if (kode === "bulan-lalu") {
    return {
      rentang: rentangBulan(sekarang.getFullYear(), sekarang.getMonth() - 1),
    };
  }
  if (kode === "7" || kode === "30") {
    const n = Number(kode);
    return {
      rentang: {
        dari: new Date(
          hariIni.getFullYear(),
          hariIni.getMonth(),
          hariIni.getDate() - (n - 1),
        ),
        sampai: besok,
      },
    };
  }

  // kustom
  const dari = $("tglDari").value;
  const sampai = $("tglSampai").value;
  if (!dari || !sampai) return { galat: "Isi tanggal awal dan tanggal akhir." };
  if (dari > sampai)
    return { galat: "Tanggal awal tidak boleh setelah tanggal akhir." };
  const r = rentangDariTeks(dari, sampai);
  const hari = Math.round((r.sampai - r.dari) / 86400000);
  if (hari > MAKS_HARI)
    return {
      galat: "Rentang terlalu panjang. Maksimal " + MAKS_HARI + " hari.",
    };
  return { rentang: r };
}

// ============================================================
// MEMUAT DATA
// ============================================================

function berhenti() {
  penghenti.forEach(function (f) {
    try {
      f();
    } catch (e) {
      /* abaikan */
    }
  });
  penghenti = [];
}

function galat(gen) {
  return function (err) {
    if (gen !== generasi) return;
    console.error("Gagal memuat data keuangan:", err);
    galatMuat =
      err && err.code === "permission-denied"
        ? "Tidak punya izin membaca data. Muat ulang halaman atau login ulang."
        : "Gagal memuat data. Periksa koneksi internet lalu muat ulang halaman.";
    render();
  };
}

function langgananKoleksi(nama, pembaca, simpan, gen, span) {
  const q = query(
    collection(db, "shops", shopId, nama),
    where("tanggal", ">=", Timestamp.fromDate(span.dari)),
    where("tanggal", "<", Timestamp.fromDate(span.sampai)),
    orderBy("tanggal", "desc"),
  );
  return onSnapshot(
    q,
    function (snap) {
      if (gen !== generasi) return;
      simpan(snap.docs.map(pembaca));
      muat[nama] = true;
      jadwalRender();
    },
    galat(gen),
  );
}

// Mulai (atau mulai ulang) pemuatan untuk periode terpilih
function mulaiMuat() {
  berhenti();
  const gen = ++generasi;
  galatMuat = null;
  muat.pesanan = muat.stockIn = muat.stockUsage = muat.waste = false;
  data.pesanan = [];
  data.stockIn = [];
  data.stockUsage = [];
  data.waste = [];
  jumlahTampil = BARIS_AWAL;

  // Satu rentang gabungan: periode lalu + periode ini
  const span = { dari: rentangLalu.dari, sampai: rentang.sampai };

  penghenti.push(
    langgananPesananRentang(
      span.dari,
      span.sampai,
      function (daftar) {
        if (gen !== generasi) return;
        data.pesanan = daftar;
        muat.pesanan = true;
        jadwalRender();
      },
      galat(gen),
    ),
  );
  penghenti.push(
    langgananKoleksi(
      "stockIn",
      bacaStockIn,
      (v) => (data.stockIn = v),
      gen,
      span,
    ),
  );
  penghenti.push(
    langgananKoleksi(
      "stockUsage",
      bacaUsage,
      (v) => (data.stockUsage = v),
      gen,
      span,
    ),
  );
  penghenti.push(
    langgananKoleksi("waste", bacaWaste, (v) => (data.waste = v), gen, span),
  );

  render();
}

function mulaiBahan() {
  hentiBahan = onSnapshot(
    collection(db, "shops", shopId, "ingredients"),
    function (snap) {
      const peta = new Map();
      snap.docs.forEach(function (d) {
        const b = bacaBahan(d);
        peta.set(b.id, { hargaPerSatuan: b.hargaPerSatuan });
      });
      data.petaBahan = peta;
      muat.bahan = true;
      jadwalRender();
    },
    function (err) {
      console.error("Gagal memuat bahan:", err);
      galatMuat =
        "Gagal memuat data bahan. Periksa koneksi internet lalu muat ulang halaman.";
      render();
    },
  );
}

function sudahSiap() {
  return (
    muat.pesanan && muat.stockIn && muat.stockUsage && muat.waste && muat.bahan
  );
}

// Banyak snapshot bisa datang berdekatan; gabungkan jadi satu render
function jadwalRender() {
  if (jadwal) return;
  jadwal = setTimeout(function () {
    jadwal = null;
    render();
  }, 60);
}

// ============================================================
// RENDER
// ============================================================

function render() {
  const ringkasan = $("ringkasan");

  if (galatMuat) {
    ringkasan.innerHTML =
      '<div class="status-muat galat"><i class="fa-solid fa-circle-exclamation"></i> ' +
      esc(galatMuat) +
      "</div>";
    aturExport(false);
    return;
  }
  if (!sudahSiap()) {
    ringkasan.innerHTML =
      '<div class="status-muat"><i class="fa-solid fa-spinner fa-spin"></i> Memuat data...</div>';
    aturExport(false);
    return;
  }

  model = ringkasKeuangan(data, rentang);
  modelLalu = ringkasKeuangan(data, rentangLalu);

  $("infoPeriode").textContent =
    "Periode: " +
    labelRentang(rentang) +
    " · dibandingkan dengan " +
    labelRentang(rentangLalu) +
    ".";

  renderPeringatan();
  renderKartu();
  renderGrafik();
  renderRincianPendapatan();
  renderRincianLaba();
  renderWaste();
  renderTabel();
  aturExport(true);
}

function aturExport(siap) {
  $("btnExcel").disabled = !siap;
  $("btnPdf").disabled = !siap;
}

// ---------- Peringatan data ----------

function renderPeringatan() {
  const p = model.peringatan;
  const l = model.laba;
  const daftar = [];

  if (p.pembelianTanpaHarga > 0) {
    daftar.push(
      p.pembelianTanpaHarga +
        " pembelian belum punya total harga, jadi pengeluaran mungkin kurang dari sebenarnya. Lengkapi harganya di halaman Pembelian.",
    );
  }
  if (p.pesananTanpaCatatan > 0) {
    daftar.push(
      p.pesananTanpaCatatan +
        " pesanan selesai (" +
        rp(l.pendapatanTanpaCatatan) +
        ") belum punya catatan Penggunaan. Pesanan ini tidak punya HPP dan tidak ikut dihitung di laba kotor.",
    );
  }
  if (p.labaPerkiraan) {
    daftar.push(
      l.jumlahPerkiraan +
        " pesanan memakai catatan Penggunaan lama yang belum menyimpan harga bahan, jadi HPP-nya perkiraan (memakai harga bahan sekarang). Catatan baru sudah akurat.",
    );
  }
  if (model.pendapatan.lainnya > 0) {
    daftar.push(
      rp(model.pendapatan.lainnya) +
        " pendapatan tidak punya metode bayar (cash atau QRIS) yang jelas.",
    );
  }

  const wadah = $("areaPeringatan");
  wadah.hidden = daftar.length === 0;
  wadah.innerHTML = daftar
    .map(
      (t) =>
        '<div class="peringatan"><i class="fa-solid fa-triangle-exclamation"></i><p>' +
        esc(t) +
        "</p></div>",
    )
    .join("");
}

// ---------- 4 kartu ----------

// bagusKalau: "naik" (pendapatan, keuntungan) atau "turun" (pengeluaran)
function teksPerubahan(sekarang, sebelumnya, bagusKalau) {
  const persen = persenPerubahan(sekarang, sebelumnya);
  if (persen === null) {
    return '<span class="perubahan netral">Belum ada pembanding</span>';
  }
  if (persen === 0) {
    return '<span class="perubahan netral">Sama dengan periode lalu</span>';
  }
  const naik = persen > 0;
  const baik = bagusKalau === "naik" ? naik : !naik;
  return (
    '<span class="perubahan ' +
    (baik ? "baik" : "buruk") +
    '"><i class="fa-solid ' +
    (naik ? "fa-arrow-up" : "fa-arrow-down") +
    '"></i> ' +
    num(Math.abs(persen), 1) +
    "%</span> vs periode lalu"
  );
}

function renderKartu() {
  const m = model;
  const l = modelLalu;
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

  const kartu = [
    {
      ikon: "fa-sack-dollar",
      kelas: "",
      label: "Pendapatan",
      nilai: rp(m.pendapatan.total),
      sub:
        m.pendapatan.jumlahPesanan +
        " pesanan selesai · " +
        teksPerubahan(m.pendapatan.total, l.pendapatan.total, "naik"),
    },
    {
      ikon: "fa-cart-shopping",
      kelas: "warn",
      label: "Pengeluaran",
      nilai: rp(m.pengeluaran.total),
      sub:
        m.pengeluaran.jumlahBaris +
        " item pembelian · " +
        teksPerubahan(m.pengeluaran.total, l.pengeluaran.total, "turun"),
    },
    {
      ikon: "fa-scale-balanced",
      kelas: m.keuntungan < 0 ? "danger" : "",
      label: "Keuntungan",
      nilai: rp(m.keuntungan),
      nilaiKelas: m.keuntungan < 0 ? "minus" : "",
      sub:
        "Pendapatan − pengeluaran · " +
        teksPerubahan(m.keuntungan, l.keuntungan, "naik"),
    },
    {
      ikon: "fa-chart-pie",
      kelas: laba.labaKotor < 0 && laba.pesananTercocok > 0 ? "danger" : "",
      label: "Laba kotor",
      nilai: labaNilai,
      nilaiKelas: laba.labaKotor < 0 && laba.pesananTercocok > 0 ? "minus" : "",
      sub: labaSub,
    },
  ];

  $("ringkasan").innerHTML = kartu
    .map(
      (k) =>
        '<article class="kartu-dash ringkas"><div class="ringkas-ikon ' +
        k.kelas +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div><div class="ringkas-isi"><p class="ringkas-label">' +
        k.label +
        '</p><p class="ringkas-nilai ' +
        (k.nilaiKelas || "") +
        '">' +
        k.nilai +
        '</p><p class="ringkas-sub">' +
        k.sub +
        "</p></div></article>",
    )
    .join("");
}

// ---------- Grafik harian ----------

function renderGrafik() {
  const sekarang = new Date();
  // Hari yang belum terjadi tidak digambar (bulan ini belum selesai)
  const deret = deretHarian(data, rentang).filter((e) => e.tanggal <= sekarang);
  const kosong = deret.every((e) => e.pendapatan === 0 && e.pengeluaran === 0);

  $("kosongGrafik").hidden = !kosong;
  $("grafikHarian").parentElement.hidden = kosong;

  if (grafik) {
    grafik.destroy();
    grafik = null;
  }
  if (kosong || typeof Chart === "undefined") return;

  const gelap = document.documentElement.getAttribute("data-tema") === "gelap";
  const warnaPendapatan = gelap ? "#3a9d78" : "#2d6a4f";
  const warnaPengeluaran = "#e9a23b";

  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11.5;
  Chart.defaults.color = gelap ? "#c9d8cf" : "#4d6a5d";
  Chart.defaults.borderColor = gelap
    ? "rgba(255, 255, 255, 0.08)"
    : "rgba(27, 67, 50, 0.08)";

  grafik = new Chart($("grafikHarian"), {
    type: "bar",
    data: {
      labels: deret.map((e) => tanggalPendek(e.tanggal)),
      datasets: [
        {
          label: "Pendapatan",
          data: deret.map((e) => e.pendapatan),
          backgroundColor: warnaPendapatan,
          borderRadius: 4,
          maxBarThickness: 22,
        },
        {
          label: "Pengeluaran",
          data: deret.map((e) => e.pengeluaran),
          backgroundColor: warnaPengeluaran,
          borderRadius: 4,
          maxBarThickness: 22,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "bottom",
          labels: { usePointStyle: true, boxWidth: 8 },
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

// ---------- Rincian ----------

function baris(label, nilai, kelas) {
  return (
    '<div class="baris-rincian ' +
    (kelas || "") +
    '"><span>' +
    label +
    "</span><strong>" +
    nilai +
    "</strong></div>"
  );
}

function renderRincianPendapatan() {
  const p = model.pendapatan;
  if (p.jumlahPesanan === 0) {
    $("rincianPendapatan").innerHTML =
      '<p class="kosong-rincian">Belum ada pesanan selesai pada periode ini.</p>';
    return;
  }
  const rata = p.total / p.jumlahPesanan;
  let h = "";
  h += baris("Pesanan kasir", rp(p.kasir));
  h += baris("Pesanan online", rp(p.online));
  h += baris("Dibayar tunai (cash)", rp(p.cash));
  h += baris("Dibayar QRIS", rp(p.qris));
  if (p.lainnya > 0) h += baris("Metode bayar tidak jelas", rp(p.lainnya));
  h += baris("Jumlah pesanan", p.jumlahPesanan + " pesanan");
  h += baris("Rata-rata per pesanan", rp(rata));
  h += baris("Total pendapatan", rp(p.total), "total");
  $("rincianPendapatan").innerHTML = h;
}

function renderRincianLaba() {
  const l = model.laba;
  if (l.pesananTercocok === 0) {
    $("rincianLaba").innerHTML =
      '<p class="kosong-rincian">Belum ada pesanan selesai yang punya catatan Penggunaan, jadi HPP belum bisa dihitung.</p>';
    return;
  }
  const margin =
    l.pendapatanTercocok > 0
      ? (l.labaKotor / l.pendapatanTercocok) * 100
      : null;
  let h = "";
  h += baris("Pendapatan pesanan tercocok", rp(l.pendapatanTercocok));
  h += baris("HPP (harga pokok bahan)", "− " + rp(l.hpp));
  h += baris(
    "Pesanan tercocok",
    l.pesananTercocok + " dari " + model.pendapatan.jumlahPesanan,
  );
  if (margin !== null) h += baris("Margin kotor", num(margin, 1) + "%");
  if (l.tanpaCatatan > 0)
    h += baris("Pesanan tanpa HPP", l.tanpaCatatan + " pesanan", "redup");
  h += baris(
    "Laba kotor" + (l.adaPerkiraan ? " (perkiraan)" : ""),
    rp(l.labaKotor),
    "total",
  );
  $("rincianLaba").innerHTML = h;
}

function renderWaste() {
  const w = model.waste;
  $("infoWaste").innerHTML =
    '<i class="fa-solid fa-recycle"></i><p><strong>Waste periode ini: ' +
    rp(w.total) +
    "</strong> (" +
    w.jumlahKejadian +
    " kejadian). Hanya sebagai info dan tidak dikurangkan dari keuntungan, karena bahan yang terbuang sudah ikut dihitung di pembelian.</p>";
}

// ---------- Tabel ----------

function daftarPesananTabel() {
  return daftarPesananDenganHpp(
    model.pendapatan.pesananSelesai,
    data.stockUsage,
    data.petaBahan,
  );
}

function daftarPembelianTabel() {
  return daftarPembelian(data.stockIn, rentang);
}

function renderTabel() {
  const wadah = $("areaTabel");
  const info = $("infoJumlah");
  let semua;
  let html;

  if (tabAktif === "pesanan") {
    semua = daftarPesananTabel();
    if (!semua.length) {
      wadah.innerHTML =
        '<p class="kosong-rincian">Belum ada pesanan selesai pada periode ini.</p>';
      info.textContent = "";
      return;
    }
    const tampil = semua.slice(0, jumlahTampil);
    html =
      '<div class="tabel-bungkus"><table class="tabel"><thead><tr>' +
      "<th>Waktu</th><th>Pesanan</th><th>Bayar</th>" +
      '<th class="kanan">Total</th><th class="kanan">HPP</th><th class="kanan">Laba kotor</th>' +
      "</tr></thead><tbody>" +
      tampil
        .map(function (p) {
          const bayar =
            p.metodeBayar === "cash"
              ? "Cash"
              : p.metodeBayar === "qris"
                ? "QRIS"
                : "–";
          let hpp = '<span class="redup">–</span>';
          let laba = '<span class="badge badge-warn">Belum ada catatan</span>';
          if (p.hpp !== null && p.hpp !== undefined) {
            hpp = (p.perkiraan ? "~ " : "") + rp(p.hpp);
            laba =
              '<span class="' +
              (p.labaKotor < 0 ? "minus" : "") +
              '">' +
              (p.perkiraan ? "~ " : "") +
              rp(p.labaKotor) +
              "</span>";
          }
          return (
            "<tr><td>" +
            esc(tanggalJam(p.waktu)) +
            "</td><td>" +
            esc(p.label) +
            "</td><td>" +
            bayar +
            '</td><td class="kanan">' +
            rp(p.total) +
            '</td><td class="kanan">' +
            hpp +
            '</td><td class="kanan">' +
            laba +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";
  } else {
    semua = daftarPembelianTabel();
    if (!semua.length) {
      wadah.innerHTML =
        '<p class="kosong-rincian">Belum ada pembelian bahan pada periode ini.</p>';
      info.textContent = "";
      return;
    }
    const tampil = semua.slice(0, jumlahTampil);
    html =
      '<div class="tabel-bungkus"><table class="tabel"><thead><tr>' +
      "<th>Tanggal</th><th>Bahan</th>" +
      '<th class="kanan">Jumlah</th><th>Supplier</th><th class="kanan">Total harga</th>' +
      "</tr></thead><tbody>" +
      tampil
        .map(function (s) {
          const total =
            s.totalHarga === null
              ? '<span class="badge badge-warn">Harga kosong</span>'
              : rp(s.totalHarga);
          return (
            "<tr><td>" +
            esc(tanggalLengkap(s.tanggal)) +
            "</td><td>" +
            esc(s.bahanNama) +
            '</td><td class="kanan">' +
            esc(qty(s.jumlah, s.satuan)) +
            "</td><td>" +
            (s.supplier ? esc(s.supplier) : '<span class="redup">–</span>') +
            '</td><td class="kanan">' +
            total +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";
  }

  const tampilN = Math.min(jumlahTampil, semua.length);
  if (semua.length > tampilN) {
    html +=
      '<div class="lagi-wrap"><button type="button" class="btn-garis" id="btnLagi">Tampilkan lebih banyak</button></div>';
  }
  wadah.innerHTML = html;
  info.textContent =
    "Menampilkan " +
    tampilN +
    " dari " +
    semua.length +
    (tabAktif === "pesanan" ? " pesanan" : " pembelian") +
    ". Export memuat semua baris.";

  const btn = $("btnLagi");
  if (btn) {
    btn.addEventListener("click", function () {
      jumlahTampil += BARIS_AWAL;
      renderTabel();
    });
  }
}

// ============================================================
// EXPORT
// ============================================================

function namaBerkas(ekstensi) {
  return (
    "SmartStock-Keuangan-" +
    teksTanggalInput(rentang.dari) +
    "_sd_" +
    teksTanggalInput(hariTerakhir(rentang)) +
    "." +
    ekstensi
  );
}

function barisRingkasan() {
  const m = model;
  const l = m.laba;
  const rows = [
    ["Pendapatan", m.pendapatan.total],
    ["  Pesanan kasir", m.pendapatan.kasir],
    ["  Pesanan online", m.pendapatan.online],
    ["  Dibayar cash", m.pendapatan.cash],
    ["  Dibayar QRIS", m.pendapatan.qris],
    ["  Metode bayar tidak jelas", m.pendapatan.lainnya],
    ["Jumlah pesanan selesai", m.pendapatan.jumlahPesanan, "jumlah"],
    ["Pengeluaran (pembelian bahan)", m.pengeluaran.total],
    ["Keuntungan (pendapatan - pengeluaran)", m.keuntungan],
    ["Pendapatan pesanan tercocok HPP", l.pendapatanTercocok],
    ["HPP", l.hpp],
    [
      "Laba kotor" + (l.adaPerkiraan ? " (perkiraan)" : ""),
      l.pesananTercocok > 0 ? l.labaKotor : null,
    ],
    ["Pesanan tanpa catatan Penggunaan", l.tanpaCatatan, "jumlah"],
    ["Waste (info, tidak dikurangkan)", m.waste.total],
  ];
  return rows;
}

function catatanExport() {
  const c = [];
  const p = model.peringatan;
  if (p.pembelianTanpaHarga > 0)
    c.push(
      p.pembelianTanpaHarga +
        " pembelian belum punya total harga, pengeluaran mungkin kurang dari sebenarnya.",
    );
  if (p.pesananTanpaCatatan > 0)
    c.push(
      p.pesananTanpaCatatan +
        " pesanan selesai belum punya catatan Penggunaan, tidak ikut laba kotor.",
    );
  if (p.labaPerkiraan)
    c.push(
      "Sebagian HPP memakai harga bahan sekarang (catatan Penggunaan lama), jadi laba kotor berupa perkiraan.",
    );
  c.push(
    "Pengeluaran dicatat pada tanggal pembelian, bukan saat bahan dipakai. Keuntungan bukan laba bersih.",
  );
  return c;
}

function unduhExcel() {
  if (!model) return;
  if (typeof XLSX === "undefined") {
    tampilkanToast("Pustaka Excel belum termuat. Periksa koneksi internet.");
    return;
  }
  try {
    const wb = XLSX.utils.book_new();

    // Ringkasan
    const ring = [
      ["Laporan Keuangan - " + namaToko],
      ["Periode", labelRentang(rentang)],
      [],
      ["Keterangan", "Nilai (Rp)"],
    ]
      .concat(barisRingkasan())
      .concat([[], ["Catatan"]])
      .concat(catatanExport().map((t) => [t]));
    const sRing = XLSX.utils.aoa_to_sheet(ring);
    sRing["!cols"] = [{ wch: 42 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, sRing, "Ringkasan");

    // Harian
    const harian = deretHarian(data, rentang).map((e) => [
      teksTanggalInput(e.tanggal),
      e.jumlahPesanan,
      e.pendapatan,
      e.pengeluaran,
      e.selisih,
    ]);
    const sHar = XLSX.utils.aoa_to_sheet(
      [
        [
          "Tanggal",
          "Jumlah pesanan",
          "Pendapatan",
          "Pengeluaran",
          "Selisih pendapatan - pengeluaran",
        ],
      ].concat(harian),
    );
    sHar["!cols"] = [
      { wch: 12 },
      { wch: 16 },
      { wch: 16 },
      { wch: 16 },
      { wch: 30 },
    ];
    XLSX.utils.book_append_sheet(wb, sHar, "Harian");

    // Pesanan
    const pes = daftarPesananTabel().map((p) => [
      tanggalJam(p.waktu),
      String(p.label || "").replace(/^#/, ""),
      p.sumber,
      p.metodeBayar === "cash"
        ? "Cash"
        : p.metodeBayar === "qris"
          ? "QRIS"
          : "",
      p.total,
      p.hpp === null || p.hpp === undefined ? "" : p.hpp,
      p.labaKotor === null || p.labaKotor === undefined ? "" : p.labaKotor,
      p.hpp === null || p.hpp === undefined
        ? "Belum ada catatan Penggunaan"
        : p.perkiraan
          ? "Perkiraan"
          : "Akurat",
    ]);
    const sPes = XLSX.utils.aoa_to_sheet(
      [
        [
          "Waktu",
          "Pesanan",
          "Sumber",
          "Bayar",
          "Total",
          "HPP",
          "Laba kotor",
          "Keterangan HPP",
        ],
      ].concat(pes),
    );
    sPes["!cols"] = [
      { wch: 22 },
      { wch: 30 },
      { wch: 9 },
      { wch: 8 },
      { wch: 14 },
      { wch: 14 },
      { wch: 14 },
      { wch: 28 },
    ];
    XLSX.utils.book_append_sheet(wb, sPes, "Pesanan selesai");

    // Pembelian
    const bel = daftarPembelianTabel().map((s) => [
      teksTanggalInput(s.tanggal),
      s.bahanNama,
      s.jumlah,
      s.satuan,
      s.supplier,
      s.totalHarga === null ? "" : s.totalHarga,
    ]);
    const sBel = XLSX.utils.aoa_to_sheet(
      [
        ["Tanggal", "Bahan", "Jumlah", "Satuan", "Supplier", "Total harga"],
      ].concat(bel),
    );
    sBel["!cols"] = [
      { wch: 12 },
      { wch: 28 },
      { wch: 10 },
      { wch: 8 },
      { wch: 22 },
      { wch: 16 },
    ];
    XLSX.utils.book_append_sheet(wb, sBel, "Pembelian");

    XLSX.writeFile(wb, namaBerkas("xlsx"));
    tampilkanToast("File Excel sudah diunduh.");
  } catch (err) {
    console.error("Gagal membuat Excel:", err);
    tampilkanToast("Gagal membuat file Excel.");
  }
}

function unduhPdf() {
  if (!model) return;
  const lib = window.jspdf;
  if (!lib || !lib.jsPDF) {
    tampilkanToast("Pustaka PDF belum termuat. Periksa koneksi internet.");
    return;
  }

  try {
    const HIJAU_TUA = [27, 67, 50];
    const BELANG = [247, 249, 246];
    const ABU = [95, 112, 104];
    const KIRI = 14;

    const pdf = new lib.jsPDF({
      unit: "mm",
      format: "a4",
      orientation: "portrait",
    });
    if (typeof pdf.autoTable !== "function")
      throw new Error("Pustaka tabel PDF belum termuat");

    const rpPdf = (n) => bersih(rp(n));
    let y = 20;

    // Judul
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(16);
    pdf.setTextColor(...HIJAU_TUA);
    pdf.text("Laporan Keuangan", KIRI, y);
    y += 6;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9.5);
    pdf.setTextColor(...ABU);
    pdf.text(bersih(namaToko), KIRI, y);
    y += 5;
    pdf.text(bersih("Periode: " + labelRentang(rentang)), KIRI, y);
    y += 7;

    const gayaTabel = {
      theme: "grid",
      styles: { fontSize: 8.5, cellPadding: 2, lineColor: [220, 226, 221] },
      headStyles: { fillColor: HIJAU_TUA, textColor: 255 },
      alternateRowStyles: { fillColor: BELANG },
      margin: { left: KIRI, right: KIRI, top: 18, bottom: 16 },
    };

    function judulBagian(teks) {
      if (y > 262) {
        pdf.addPage();
        y = 20;
      }
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(11);
      pdf.setTextColor(...HIJAU_TUA);
      pdf.text(bersih(teks), KIRI, y);
      y += 3;
    }

    // Ringkasan
    judulBagian("Ringkasan");
    pdf.autoTable(
      Object.assign({}, gayaTabel, {
        startY: y,
        head: [["Keterangan", "Nilai"]],
        body: barisRingkasan().map(function (r) {
          const nilai =
            r[1] === null
              ? "-"
              : r[2] === "jumlah"
                ? String(r[1])
                : rpPdf(r[1]);
          return [bersih(r[0]), nilai];
        }),
        columnStyles: { 1: { halign: "right" } },
      }),
    );
    y = pdf.lastAutoTable.finalY + 6;

    // Catatan
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...ABU);
    catatanExport().forEach(function (t) {
      const baris = pdf.splitTextToSize(bersih("- " + t), 182);
      if (y + baris.length * 4 > 280) {
        pdf.addPage();
        y = 20;
      }
      pdf.text(baris, KIRI, y);
      y += baris.length * 4 + 1;
    });
    y += 4;

    // Harian
    judulBagian("Per hari");
    pdf.autoTable(
      Object.assign({}, gayaTabel, {
        startY: y,
        head: [["Tanggal", "Pesanan", "Pendapatan", "Pengeluaran", "Selisih"]],
        body: deretHarian(data, rentang)
          .filter((e) => e.pendapatan !== 0 || e.pengeluaran !== 0)
          .map((e) => [
            bersih(tanggalLengkap(e.tanggal)),
            String(e.jumlahPesanan),
            rpPdf(e.pendapatan),
            rpPdf(e.pengeluaran),
            rpPdf(e.selisih),
          ]),
        columnStyles: {
          1: { halign: "right" },
          2: { halign: "right" },
          3: { halign: "right" },
          4: { halign: "right" },
        },
      }),
    );
    y = pdf.lastAutoTable.finalY + 8;

    // Pesanan selesai
    const pes = daftarPesananTabel();
    if (pes.length) {
      judulBagian("Pesanan selesai");
      pdf.autoTable(
        Object.assign({}, gayaTabel, {
          startY: y,
          head: [["Waktu", "Pesanan", "Bayar", "Total", "HPP", "Laba kotor"]],
          body: pes.map((p) => [
            bersih(tanggalJam(p.waktu)),
            bersih(p.label),
            p.metodeBayar === "cash"
              ? "Cash"
              : p.metodeBayar === "qris"
                ? "QRIS"
                : "-",
            rpPdf(p.total),
            p.hpp === null || p.hpp === undefined
              ? "-"
              : (p.perkiraan ? "~ " : "") + rpPdf(p.hpp),
            p.labaKotor === null || p.labaKotor === undefined
              ? "-"
              : (p.perkiraan ? "~ " : "") + rpPdf(p.labaKotor),
          ]),
          styles: Object.assign({}, gayaTabel.styles, { fontSize: 7.5 }),
          columnStyles: {
            3: { halign: "right" },
            4: { halign: "right" },
            5: { halign: "right" },
          },
        }),
      );
      y = pdf.lastAutoTable.finalY + 8;
    }

    // Pembelian
    const bel = daftarPembelianTabel();
    if (bel.length) {
      judulBagian("Pembelian bahan");
      pdf.autoTable(
        Object.assign({}, gayaTabel, {
          startY: y,
          head: [["Tanggal", "Bahan", "Jumlah", "Supplier", "Total harga"]],
          body: bel.map((s) => [
            bersih(tanggalLengkap(s.tanggal)),
            bersih(s.bahanNama),
            bersih(qty(s.jumlah, s.satuan)),
            bersih(s.supplier || "-"),
            s.totalHarga === null ? "-" : rpPdf(s.totalHarga),
          ]),
          columnStyles: { 2: { halign: "right" }, 4: { halign: "right" } },
        }),
      );
    }

    // Kop kecil dan kaki halaman
    const total = pdf.getNumberOfPages();
    const waktuCetak = new Date().toLocaleString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    for (let i = 1; i <= total; i++) {
      pdf.setPage(i);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(7.5);
      pdf.setTextColor(...ABU);
      pdf.text(
        bersih("Dicetak " + waktuCetak + (pembuat ? " oleh " + pembuat : "")),
        KIRI,
        289,
      );
      pdf.text("Halaman " + i + " dari " + total, 210 - KIRI, 289, {
        align: "right",
      });
    }

    pdf.setProperties({
      title: "Laporan Keuangan " + labelRentang(rentang),
      subject: "Laporan Keuangan SmartStock",
      creator: "SmartStock",
    });
    pdf.save(namaBerkas("pdf"));
    tampilkanToast("File PDF sudah diunduh.");
  } catch (err) {
    console.error("Gagal membuat PDF:", err);
    tampilkanToast("Gagal membuat file PDF.");
  }
}

// ============================================================
// START
// ============================================================

function terapkanPeriode() {
  const hasil = bacaPeriode();
  const kotakGalat = $("galatPeriode");
  if (hasil.galat) {
    kotakGalat.textContent = hasil.galat;
    kotakGalat.hidden = false;
    return;
  }
  kotakGalat.hidden = true;
  rentang = hasil.rentang;
  rentangLalu = rentangSebelumnya(rentang);
  mulaiMuat();
}

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "keuangan", user: user, profil: profil });

  if (profil.role !== "owner") {
    $("bukanOwner").hidden = false;
    $("isiKeuangan").hidden = true;
    return;
  }
  $("isiKeuangan").hidden = false;
  $("aksiExport").hidden = false;

  shopId = profil.shopId;
  pembuat =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    (user && user.email) ||
    "";

  // Nama toko untuk kop export (kalau tidak terbaca, pakai nama cadangan)
  getDoc(doc(db, "shops", shopId))
    .then(function (s) {
      if (!s.exists()) return;
      const x = s.data();
      const n = x.nama || x.namaToko || x.namaUsaha;
      if (n) namaToko = String(n);
    })
    .catch(function () {});

  // Tanggal awal untuk pilihan kustom
  const hariIni = new Date();
  $("tglDari").value = teksTanggalInput(
    new Date(hariIni.getFullYear(), hariIni.getMonth(), 1),
  );
  $("tglSampai").value = teksTanggalInput(hariIni);
  $("tglDari").max = teksTanggalInput(hariIni);
  $("tglSampai").max = teksTanggalInput(hariIni);

  // ---------- Interaksi ----------
  $("selPeriode").addEventListener("change", function () {
    const kustom = this.value === "kustom";
    $("boxDari").hidden = !kustom;
    $("boxSampai").hidden = !kustom;
    terapkanPeriode();
  });
  $("tglDari").addEventListener("change", terapkanPeriode);
  $("tglSampai").addEventListener("change", terapkanPeriode);

  document
    .querySelectorAll(".saklar-tabel button[data-tab]")
    .forEach(function (b) {
      b.addEventListener("click", function () {
        tabAktif = b.getAttribute("data-tab");
        jumlahTampil = BARIS_AWAL;
        document
          .querySelectorAll(".saklar-tabel button[data-tab]")
          .forEach(function (x) {
            const aktif = x === b;
            x.classList.toggle("aktif", aktif);
            x.setAttribute("aria-selected", aktif ? "true" : "false");
          });
        if (model) renderTabel();
      });
    });

  $("btnExcel").addEventListener("click", unduhExcel);
  $("btnPdf").addEventListener("click", unduhPdf);

  // Warna grafik ikut berganti saat tema terang/gelap diubah
  new MutationObserver(function () {
    if (model) renderGrafik();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-tema"],
  });

  mulaiBahan();
  terapkanPeriode();
});

// Bersihkan langganan saat halaman ditutup
window.addEventListener("pagehide", function () {
  berhenti();
  if (hentiBahan) hentiBahan();
});
