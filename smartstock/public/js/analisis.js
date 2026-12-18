// analisis.js
// ============================================================
// Halaman Analisis Statistik (PHASE 10).
//
// SEMUA ANGKA berasal dari data operasional nyata di Firestore:
//   shops/{shopId}/ingredients  <- nama, satuan, stok, harga bahan
//   shops/{shopId}/stockUsage   <- pemakaian bahan (rincian per bahan)
//   shops/{shopId}/waste        <- bahan terbuang + kerugian (Rp)
// Tidak ada data contoh. Kalau data belum cukup, tiap bagian
// menjelaskan berapa data yang masih dibutuhkan.
//
// Isi halaman:
//   10.1 Statistik deskriptif   10.2 Mean dan median
//   10.3 Varians dan standar deviasi
//   10.4 Waste analysis         10.5 Deteksi anomali (z-score)
//   10.6 Moving average         10.7 Prakiraan (forecast)
//
// Rumus ada di core/stats.js dan core/analisis-hitung.js.
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db } from "./core/firebase-config.js";
import {
  collection,
  onSnapshot,
  query,
  orderBy,
  limit,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, tanggalPendek, tanggalPanjang } from "./core/format.js";
import { mean } from "./core/stats.js";
import {
  MIN,
  AMBANG_Z,
  HARI_PRAKIRAAN,
  tambahHari,
  usageValid,
  wasteValid,
  hariPertama,
  rentangHari,
  deretPemakaian,
  deretWaste,
  ringkasDeret,
  labelCV,
  bacaMeanMedian,
  ringkasWaste,
  nilaiPemakaian,
  deteksiAnomali,
  rataBergerak,
  arahTren,
  prakiraan,
  sisaHari,
} from "./core/analisis-hitung.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];
const BATAS_USAGE = 2000;
const BATAS_WASTE = 1000;

const KATEGORI_WASTE = {
  spillage: { label: "Bahan tumpah", warna: "#4f7cac" },
  production_error: { label: "Kesalahan produksi", warna: "#e9a23b" },
  expired: { label: "Kedaluwarsa", warna: "#c0392b" },
  damaged: { label: "Bahan rusak", warna: "#a4553d" },
  storage_error: { label: "Kesalahan penyimpanan", warna: "#74c69d" },
  other: { label: "Lainnya", warna: "#8a9a92" },
};

const WARNA = {
  batang: "rgba(116, 198, 157, 0.75)",
  get tua() {
    return document.documentElement.getAttribute("data-tema") === "gelap"
      ? "#52b788"
      : "#1b4332";
  },
  kuning: "#e9a23b",
  merah: "#c0392b",
  biru: "#4f7cac",
};

// ============================================================
// STATE
// ============================================================

let shopId = "";
let bahanSemua = [];
let petaBahan = new Map();
let usageSemua = [];
let wasteSemua = [];
const muat = { bahan: false, usage: false, waste: false };
let galatMuat = null;
let daftarGrafik = [];
let tandaDaftarBahan = "";

const filter = { periode: 30, bahanId: "", jendela: 7 };

const $ = (id) => document.getElementById(id);

// ============================================================
// HELPER
// ============================================================

function esc(teks) {
  return String(teks)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Jumlah + satuan yang mudah dibaca: 12500 g -> "12,5 kg"
function fmtJumlah(v, satuan) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (satuan === "pcs") return num(v, v % 1 === 0 ? 0 : 1) + " pcs";
  if (Math.abs(v) >= 1000)
    return num(v / 1000, 1) + (satuan === "g" ? " kg" : " L");
  return num(v, Math.abs(v) < 10 && v % 1 !== 0 ? 1 : 0) + " " + satuan;
}

function fmtPersen(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return num(v, 1) + "%";
}

function fmtBulat(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return num(v, 0);
}

function bacaTanggal(ts) {
  return ts && typeof ts.toDate === "function" ? ts.toDate() : null;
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

function bacaUsage(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    batal: x.batal === true,
    dilewati: x.dilewati === true,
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

function bacaWaste(d) {
  const x = d.data();
  return {
    id: d.id,
    tanggal: bacaTanggal(x.tanggal),
    bahanId: String(x.bahanId || ""),
    bahanNama: String(x.bahanNama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    jumlah: Number(x.jumlah) || 0,
    kategori: KATEGORI_WASTE[x.kategori] ? x.kategori : "other",
    kerugian: Number(x.kerugian) || 0,
    batal: x.batal === true,
  };
}

// ============================================================
// HITUNG SEMUA (dari data nyata)
// ============================================================

function hitung() {
  const usage = usageValid(usageSemua);
  const waste = wasteValid(wasteSemua);
  const awal = hariPertama(usage, waste);
  const hari = rentangHari(awal, filter.periode, new Date());

  // Daftar bahan: bahan aktif + bahan yang pernah muncul di pemakaian
  const bahan = new Map();
  bahanSemua
    .filter((b) => b.aktif)
    .forEach((b) => bahan.set(b.id, { ...b, tercatat: true }));
  usage.forEach(function (u) {
    u.rincian.forEach(function (r) {
      if (!r.bahanId || bahan.has(r.bahanId)) return;
      const b = petaBahan.get(r.bahanId);
      bahan.set(
        r.bahanId,
        b
          ? { ...b, tercatat: true }
          : {
              id: r.bahanId,
              nama: r.bahanNama,
              satuan: r.satuan,
              currentStock: null,
              hargaPerSatuan: 0,
              aktif: false,
              tercatat: false,
            },
      );
    });
  });

  const seri = new Map();
  const ringkas = new Map();
  bahan.forEach(function (b, id) {
    const s = deretPemakaian(usage, id, hari);
    seri.set(id, s);
    ringkas.set(id, ringkasDeret(s));
  });

  const daftar = [...bahan.values()].sort((a, b) =>
    a.nama.localeCompare(b.nama, "id", { sensitivity: "base" }),
  );

  // Pilih bahan awal: yang paling sering dipakai
  if (!filter.bahanId || !bahan.has(filter.bahanId)) {
    let terbaik = null;
    daftar.forEach(function (b) {
      const r = ringkas.get(b.id);
      const skor = r.hariAktif * 1e9 + r.total * (b.hargaPerSatuan || 1);
      if (!terbaik || skor > terbaik.skor) terbaik = { id: b.id, skor: skor };
    });
    filter.bahanId = terbaik ? terbaik.id : "";
  }

  const rw = ringkasWaste(waste, hari);
  return {
    usage: usage,
    waste: waste,
    awal: awal,
    hari: hari,
    bahan: bahan,
    daftar: daftar,
    seri: seri,
    ringkas: ringkas,
    rw: rw,
    nilaiPakai: nilaiPemakaian(usage, petaBahan, hari),
  };
}

// ============================================================
// GRAFIK (Chart.js)
// ============================================================

function aturDefaultGrafik() {
  if (typeof Chart === "undefined") return;
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11.5;
  const gelap = document.documentElement.getAttribute("data-tema") === "gelap";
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

function hancurkanGrafik() {
  daftarGrafik.forEach((g) => g.destroy());
  daftarGrafik = [];
}

function gambar(idCanvas, konfigurasi) {
  const el = $(idCanvas);
  if (!el || typeof Chart === "undefined") return;
  daftarGrafik.push(new Chart(el, konfigurasi));
}

function opsiGaris(satuan, formatLabel) {
  const fmt = formatLabel || ((v) => fmtJumlah(v, satuan));
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { position: "bottom" },
      tooltip: {
        callbacks: {
          label: function (c) {
            if (c.parsed.y === null || c.parsed.y === undefined) return null;
            return c.dataset.label + ": " + fmt(c.parsed.y);
          },
        },
      },
    },
    scales: {
      y: {
        beginAtZero: true,
        title: { display: !!satuan, text: satuan },
      },
      x: {
        grid: { display: false },
        ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 },
      },
    },
  };
}

function garis(label, data, warna, putus) {
  return {
    type: "line",
    label: label,
    data: data,
    borderColor: warna,
    backgroundColor: warna,
    borderWidth: 2,
    borderDash: putus ? [6, 4] : [],
    pointRadius: 0,
    pointHoverRadius: 3,
    tension: 0,
    fill: false,
  };
}

// ============================================================
// KOMPONEN HTML KECIL
// ============================================================

function htmlButuh(punya, perlu, apa) {
  const persen = Math.min(100, Math.round((punya / perlu) * 100));
  return (
    '<div class="butuh-data"><i class="fa-solid fa-hourglass-half"></i><div>' +
    "<strong>Data belum cukup</strong>" +
    "<p>" +
    apa +
    " butuh minimal <strong>" +
    perlu +
    " hari</strong> data. Saat ini baru <strong>" +
    punya +
    " hari</strong>. Terus catat Stock Usage dan Waste, bagian ini terisi otomatis.</p>" +
    '<div class="bar-data"><span style="width:' +
    persen +
    '%"></span></div></div></div>'
  );
}

function htmlMini(label, nilai, kecil, sorot) {
  return (
    '<div class="mini' +
    (sorot ? " sorot" : "") +
    '"><span>' +
    label +
    "</span><strong>" +
    nilai +
    "</strong>" +
    (kecil ? "<small>" + kecil + "</small>" : "") +
    "</div>"
  );
}

function htmlBaca(teks, kelas) {
  return (
    '<p class="baca ' +
    (kelas || "") +
    '"><i class="fa-solid fa-lightbulb"></i>' +
    teks +
    "</p>"
  );
}

function belumDipakai(b) {
  return htmlBaca(
    "<strong>" +
      esc(b.nama) +
      "</strong> belum dipakai pada periode ini, jadi belum ada yang bisa dianalisis. Pilih bahan lain di bagian atas.",
    "warn",
  );
}

// ============================================================
// RENDER BAGIAN
// ============================================================

function renderRingkasan(c, b, r) {
  const kartu = [
    {
      ikon: "fa-calendar-days",
      kelas: "",
      label: "Hari data dianalisis",
      nilai: c.hari.length + " hari",
    },
    {
      ikon: "fa-mug-hot",
      kelas: "",
      label: "Total pemakaian " + b.nama,
      nilai: fmtJumlah(r.total, b.satuan),
    },
    {
      ikon: "fa-chart-simple",
      kelas: "",
      label: "Rata-rata per hari",
      nilai: r.mean === null ? "–" : fmtJumlah(r.mean, b.satuan),
    },
    {
      ikon: "fa-trash-can",
      kelas: c.rw.total > 0 ? "danger" : "",
      label: "Kerugian waste",
      nilai: rp(c.rw.total),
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
        esc(k.label) +
        '</p><p class="ringkas-nilai">' +
        esc(k.nilai) +
        "</p></div></article>",
    )
    .join("");
}

// ---------- 10.1 ----------
function render101(c) {
  const el = $("isi101");
  if (c.hari.length < MIN.deskriptif) {
    el.innerHTML = htmlButuh(
      c.hari.length,
      MIN.deskriptif,
      "Statistik deskriptif",
    );
    return;
  }
  const baris = c.daftar
    .filter((b) => c.ringkas.get(b.id).total > 0)
    .sort(function (a, b) {
      const ra = c.ringkas.get(a.id);
      const rb = c.ringkas.get(b.id);
      return rb.hariAktif - ra.hariAktif || a.nama.localeCompare(b.nama, "id");
    });
  if (!baris.length) {
    el.innerHTML = htmlBaca(
      "Belum ada pemakaian bahan pada periode ini. Pemakaian tercatat otomatis dari pesanan Roadside atau manual lewat halaman Penggunaan.",
      "warn",
    );
    return;
  }
  el.innerHTML =
    '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr>' +
    "<th>Bahan</th><th class='kanan'>Hari terpakai</th><th class='kanan'>Total</th>" +
    "<th class='kanan'>Terkecil / hari</th><th class='kanan'>Terbesar / hari</th>" +
    "<th class='kanan'>Rentang</th><th class='kanan'>Stok sekarang</th>" +
    "</tr></thead><tbody>" +
    baris
      .map(function (b) {
        const r = c.ringkas.get(b.id);
        return (
          '<tr class="klik' +
          (b.id === filter.bahanId ? " terpilih" : "") +
          '" data-id="' +
          esc(b.id) +
          '"><td><strong>' +
          esc(b.nama) +
          "</strong></td>" +
          '<td class="kanan">' +
          r.hariAktif +
          " dari " +
          r.n +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(r.total, b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(r.min, b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(r.maks, b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(r.rentang, b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          (b.currentStock === null
            ? "–"
            : fmtJumlah(b.currentStock, b.satuan)) +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody></table></div>" +
    '<p class="baca"><i class="fa-solid fa-circle-info"></i>Hari tanpa pemakaian dihitung 0, karena itu juga data nyata. Terkecil dan terbesar adalah pemakaian dalam satu hari.</p>';
}

// ---------- 10.2 ----------
function render102(c, b, a, r) {
  const el = $("isi102");
  if (c.hari.length < MIN.deskriptif) {
    el.innerHTML = htmlButuh(c.hari.length, MIN.deskriptif, "Mean dan median");
    return;
  }
  if (r.total === 0) {
    el.innerHTML = belumDipakai(b);
    return;
  }
  el.innerHTML =
    '<div class="grid-mini">' +
    htmlMini(
      "Mean (rata-rata)",
      fmtJumlah(r.mean, b.satuan),
      "per hari",
      true,
    ) +
    htmlMini(
      "Median (nilai tengah)",
      fmtJumlah(r.median, b.satuan),
      "per hari",
      true,
    ) +
    htmlMini(
      "Kuartil 1 (Q1)",
      fmtJumlah(r.q1, b.satuan),
      "25% hari di bawah ini",
    ) +
    htmlMini(
      "Kuartil 3 (Q3)",
      fmtJumlah(r.q3, b.satuan),
      "75% hari di bawah ini",
    ) +
    "</div>" +
    '<div class="grafik"><canvas id="cv102" aria-label="Pemakaian harian dengan mean dan median"></canvas></div>' +
    htmlBaca(
      "<strong>" +
        esc(b.nama) +
        ":</strong> " +
        bacaMeanMedian(r.mean, r.median),
    );
  const label = c.hari.map(tanggalPendek);
  gambar("cv102", {
    type: "bar",
    data: {
      labels: label,
      datasets: [
        {
          type: "bar",
          label: "Pemakaian harian",
          data: a,
          backgroundColor: WARNA.batang,
          borderRadius: 4,
        },
        garis(
          "Mean",
          a.map(() => r.mean),
          WARNA.tua,
          false,
        ),
        garis(
          "Median",
          a.map(() => r.median),
          WARNA.kuning,
          true,
        ),
      ],
    },
    options: opsiGaris(b.satuan),
  });
}

// ---------- 10.3 ----------
function render103(c, b, a, r) {
  const el = $("isi103");
  if (c.hari.length < MIN.sebaran) {
    el.innerHTML = htmlButuh(
      c.hari.length,
      MIN.sebaran,
      "Varians dan standar deviasi",
    );
    return;
  }
  if (r.total === 0) {
    el.innerHTML = belumDipakai(b);
    return;
  }
  const lab = labelCV(r.cv);
  const baris = c.daftar
    .map((x) => ({ b: x, r: c.ringkas.get(x.id) }))
    .filter((x) => x.r.total > 0 && x.r.cv !== null)
    .sort((p, q) => q.r.cv - p.r.cv);

  const teksBaca = lab
    ? lab.kelas === "ok"
      ? "Pemakaian harian <strong>" +
        esc(b.nama) +
        "</strong> stabil (CV " +
        fmtPersen(r.cv) +
        "), jadi stok mudah direncanakan."
      : lab.kelas === "warn"
        ? "Pemakaian <strong>" +
          esc(b.nama) +
          "</strong> cukup fluktuatif (CV " +
          fmtPersen(r.cv) +
          "). Sisakan stok pengaman lebih banyak."
        : "Pemakaian <strong>" +
          esc(b.nama) +
          "</strong> sangat fluktuatif (CV " +
          fmtPersen(r.cv) +
          "). Rata-rata saja tidak cukup untuk merencanakan stok, perhatikan hari-hari ramai."
    : "Rata-rata pemakaian 0, CV tidak bisa dihitung.";

  el.innerHTML =
    '<div class="grid-mini">' +
    htmlMini(
      "Varians",
      fmtBulat(r.varians) + " " + b.satuan + "²",
      "rata-rata kuadrat selisih",
    ) +
    htmlMini(
      "Standar deviasi (SD)",
      fmtJumlah(r.sd, b.satuan),
      "sebaran tipikal per hari",
      true,
    ) +
    htmlMini(
      "Koefisien variasi (CV)",
      fmtPersen(r.cv),
      lab ? lab.teks : "",
      true,
    ) +
    htmlMini(
      "Rentang antar-kuartil (IQR)",
      fmtJumlah(r.iqr, b.satuan),
      "Q3 − Q1",
    ) +
    "</div>" +
    htmlBaca(
      teksBaca,
      lab
        ? lab.kelas === "ok"
          ? "ok"
          : lab.kelas === "warn"
            ? "warn"
            : "warn"
        : "",
    ) +
    '<h3 class="sub-judul" style="margin-top:16px">Perbandingan semua bahan (urut dari yang paling fluktuatif)</h3>' +
    '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr>' +
    "<th>Bahan</th><th class='kanan'>Mean</th><th class='kanan'>SD</th>" +
    "<th class='kanan'>Varians</th><th class='kanan'>CV</th><th>Kestabilan</th>" +
    "</tr></thead><tbody>" +
    baris
      .map(function (x) {
        const l = labelCV(x.r.cv);
        return (
          '<tr class="klik' +
          (x.b.id === filter.bahanId ? " terpilih" : "") +
          '" data-id="' +
          esc(x.b.id) +
          '"><td><strong>' +
          esc(x.b.nama) +
          "</strong></td>" +
          '<td class="kanan">' +
          fmtJumlah(x.r.mean, x.b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(x.r.sd, x.b.satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmtBulat(x.r.varians) +
          " " +
          x.b.satuan +
          "²</td>" +
          '<td class="kanan">' +
          fmtPersen(x.r.cv) +
          "</td>" +
          "<td>" +
          (l
            ? '<span class="badge badge-' + l.kelas + '">' + l.teks + "</span>"
            : "–") +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody></table></div>";
}

// ---------- 10.4 ----------
function render104(c) {
  const el = $("isi104");
  const rw = c.rw;
  if (rw.kejadian === 0) {
    el.innerHTML = htmlBaca(
      "Tidak ada waste tercatat pada " +
        c.hari.length +
        " hari terakhir. Kalau memang tidak ada bahan terbuang, ini kabar baik. Kalau ada yang terlewat, catat di halaman Waste Management.",
      "ok",
    );
    return;
  }
  const rataHari = c.hari.length ? rw.total / c.hari.length : 0;
  const rasio = c.nilaiPakai > 0 ? (rw.total / c.nilaiPakai) * 100 : null;
  const kat = [...rw.perKategori.entries()].sort(
    (x, y) => y[1].kerugian - x[1].kerugian,
  );
  const teratas = kat[0];
  const persenTeratas =
    rw.total > 0 && teratas ? (teratas[1].kerugian / rw.total) * 100 : 0;

  el.innerHTML =
    '<div class="grid-mini">' +
    htmlMini(
      "Total kerugian",
      rp(rw.total),
      c.hari.length + " hari terakhir",
      true,
    ) +
    htmlMini("Kejadian waste", rw.kejadian + " kali") +
    htmlMini("Rata-rata kerugian / hari", rp(rataHari)) +
    htmlMini(
      "Waste dibanding pemakaian",
      rasio === null ? "–" : fmtPersen(rasio),
      rasio === null
        ? "belum ada nilai pemakaian"
        : "dari nilai bahan terpakai (harga saat ini)",
    ) +
    "</div>" +
    '<div class="dua-kolom"><div><h3>Kerugian per penyebab</h3>' +
    '<div class="grafik pendek"><canvas id="cv104a" aria-label="Kerugian waste per penyebab"></canvas></div></div>' +
    "<div><h3>Kerugian waste per hari</h3>" +
    '<div class="grafik pendek"><canvas id="cv104b" aria-label="Kerugian waste per hari"></canvas></div></div></div>' +
    '<h3 class="sub-judul">Bahan yang paling banyak terbuang</h3>' +
    '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr>' +
    "<th>Bahan</th><th class='kanan'>Kejadian</th><th class='kanan'>Jumlah terbuang</th>" +
    "<th class='kanan'>Kerugian</th><th class='kanan'>Porsi</th></tr></thead><tbody>" +
    rw.perBahan
      .slice(0, 8)
      .map(
        (b) =>
          "<tr><td><strong>" +
          esc(b.nama) +
          "</strong></td>" +
          '<td class="kanan">' +
          b.kejadian +
          "</td>" +
          '<td class="kanan">' +
          fmtJumlah(b.jumlah, b.satuan) +
          "</td>" +
          '<td class="kanan angka-neg">' +
          rp(b.kerugian) +
          "</td>" +
          '<td class="kanan">' +
          (rw.total > 0 ? fmtPersen((b.kerugian / rw.total) * 100) : "–") +
          "</td></tr>",
      )
      .join("") +
    "</tbody></table></div>" +
    htmlBaca(
      "Penyebab terbesar adalah <strong>" +
        esc(KATEGORI_WASTE[teratas[0]].label) +
        "</strong> (" +
        fmtPersen(persenTeratas) +
        " dari total kerugian). Mulai perbaikan dari penyebab ini.",
      "warn",
    );

  gambar("cv104a", {
    type: "doughnut",
    data: {
      labels: kat.map((k) => KATEGORI_WASTE[k[0]].label),
      datasets: [
        {
          data: kat.map((k) => k[1].kerugian),
          backgroundColor: kat.map((k) => KATEGORI_WASTE[k[0]].warna),
          borderWidth: 2,
          borderColor:
            document.documentElement.getAttribute("data-tema") === "gelap"
              ? "#17251e"
              : "#fff",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "58%",
      plugins: {
        legend: { position: "bottom" },
        tooltip: {
          callbacks: { label: (x) => x.label + ": " + rp(x.parsed) },
        },
      },
    },
  });
  gambar("cv104b", {
    type: "bar",
    data: {
      labels: c.hari.map(tanggalPendek),
      datasets: [
        {
          label: "Kerugian waste",
          data: deretWaste(c.waste, c.hari),
          backgroundColor: WARNA.kuning,
          borderRadius: 4,
        },
      ],
    },
    options: {
      ...opsiGaris("", rp),
      plugins: { ...opsiGaris("", rp).plugins, legend: { display: false } },
    },
  });
}

// ---------- 10.5 ----------
function htmlTabelAnomali(daftar, satuan, rataRata, fmt) {
  return (
    '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr>' +
    "<th>Tanggal</th><th class='kanan'>Nilai</th><th class='kanan'>Rata-rata</th>" +
    "<th class='kanan'>z-score</th><th>Keterangan</th></tr></thead><tbody>" +
    daftar
      .map(function (x) {
        const kali =
          rataRata > 0 ? num(x.nilai / rataRata, 1) + "× rata-rata" : "";
        return (
          "<tr><td><strong>" +
          esc(tanggalPanjang(x.hari)) +
          "</strong></td>" +
          '<td class="kanan">' +
          fmt(x.nilai, satuan) +
          "</td>" +
          '<td class="kanan">' +
          fmt(rataRata, satuan) +
          "</td>" +
          '<td class="kanan ' +
          (x.arah === "tinggi" ? "angka-neg" : "angka-warn") +
          '">' +
          (x.z > 0 ? "+" : "") +
          num(x.z, 2) +
          "</td>" +
          '<td><span class="badge badge-' +
          (x.arah === "tinggi" ? "danger" : "warn") +
          '">' +
          (x.arah === "tinggi" ? "Terlalu tinggi" : "Terlalu rendah") +
          "</span> " +
          kali +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody></table></div>"
  );
}

function render105(c, b, a, r) {
  const el = $("isi105");
  if (c.hari.length < MIN.anomali) {
    el.innerHTML = htmlButuh(c.hari.length, MIN.anomali, "Deteksi anomali");
    return;
  }
  if (r.total === 0) {
    el.innerHTML = belumDipakai(b);
    return;
  }
  const an = deteksiAnomali(a, c.hari);
  let h =
    '<h3 class="sub-judul">Pemakaian ' +
    esc(b.nama) +
    "</h3>" +
    '<div class="grafik"><canvas id="cv105" aria-label="Pemakaian harian dengan batas anomali"></canvas></div>';

  if (an.sd === 0) {
    h += htmlBaca(
      "Pemakaian setiap hari persis sama, jadi tidak ada hari yang menyimpang.",
      "ok",
    );
  } else if (an.anomali.length === 0) {
    h += htmlBaca(
      "Tidak ada hari yang menyimpang jauh dari kebiasaan (semua z-score di antara −" +
        AMBANG_Z +
        " dan +" +
        AMBANG_Z +
        "). Pemakaian " +
        esc(b.nama) +
        " wajar.",
      "ok",
    );
  } else {
    h +=
      htmlTabelAnomali(an.anomali, b.satuan, an.mean, fmtJumlah) +
      htmlBaca(
        "Ada <strong>" +
          an.anomali.length +
          " hari tidak wajar</strong>. Cek apakah ada acara ramai, salah catat, atau pemakaian di luar resep pada tanggal itu.",
        "warn",
      );
  }

  // Anomali kerugian waste harian
  const w = deretWaste(c.waste, c.hari);
  if (c.rw.kejadian > 0) {
    const anW = deteksiAnomali(w, c.hari);
    h +=
      '<h3 class="sub-judul" style="margin-top:18px">Kerugian waste harian</h3>';
    if (anW.anomali.length) {
      h += htmlTabelAnomali(anW.anomali, "", anW.mean, (v) => rp(v));
    } else {
      h += htmlBaca(
        "Tidak ada hari dengan kerugian waste yang menyimpang jauh dari kebiasaan.",
        "ok",
      );
    }
  }
  el.innerHTML = h;

  if (an.sd !== 0) {
    const batasAtas = an.mean + AMBANG_Z * an.sd;
    const batasBawah = Math.max(0, an.mean - AMBANG_Z * an.sd);
    const kena = new Set(an.anomali.map((x) => x.indeks));
    gambar("cv105", {
      type: "bar",
      data: {
        labels: c.hari.map(tanggalPendek),
        datasets: [
          {
            type: "bar",
            label: "Pemakaian harian",
            data: a,
            backgroundColor: a.map((_, i) =>
              kena.has(i) ? WARNA.merah : WARNA.batang,
            ),
            borderRadius: 4,
          },
          garis(
            "Mean",
            a.map(() => an.mean),
            WARNA.tua,
            false,
          ),
          garis(
            "Batas atas (+" + AMBANG_Z + " SD)",
            a.map(() => batasAtas),
            WARNA.merah,
            true,
          ),
          garis(
            "Batas bawah (−" + AMBANG_Z + " SD)",
            a.map(() => batasBawah),
            WARNA.biru,
            true,
          ),
        ],
      },
      options: opsiGaris(b.satuan),
    });
  } else {
    const kanvas = $("cv105");
    if (kanvas) kanvas.parentElement.remove();
  }
}

// ---------- 10.6 ----------
function render106(c, b, a, r) {
  const el = $("isi106");
  const w = filter.jendela;
  if (c.hari.length < w) {
    el.innerHTML = htmlButuh(
      c.hari.length,
      w,
      "Rata-rata bergerak " + w + " hari",
    );
    return;
  }
  if (r.total === 0) {
    el.innerHTML = belumDipakai(b);
    return;
  }
  const ma = rataBergerak(a, w);
  const terakhir = ma[ma.length - 1];
  const tren = arahTren(ma);
  let teksTren = "Belum cukup data untuk membaca arah.";
  let kelasTren = "";
  if (tren) {
    const p = fmtPersen(Math.abs(tren.persen));
    if (tren.arah === "naik") {
      teksTren =
        "Pemakaian cenderung <strong>naik</strong> (" +
        p +
        " dibanding 7 hari sebelumnya). Pastikan stok dan pembelian mengikuti.";
      kelasTren = "warn";
    } else if (tren.arah === "turun") {
      teksTren =
        "Pemakaian cenderung <strong>turun</strong> (" +
        p +
        " dibanding 7 hari sebelumnya). Hindari menumpuk stok berlebih.";
    } else {
      teksTren =
        "Pemakaian cenderung <strong>datar</strong> (perubahan di bawah 5%).";
      kelasTren = "ok";
    }
  }
  el.innerHTML =
    '<div class="grid-mini">' +
    htmlMini(
      "Rata-rata bergerak " + w + " hari",
      fmtJumlah(terakhir, b.satuan),
      "nilai terbaru",
      true,
    ) +
    htmlMini("Pemakaian hari ini", fmtJumlah(a[a.length - 1], b.satuan)) +
    htmlMini(
      "Arah tren",
      tren
        ? tren.arah === "naik"
          ? "Naik"
          : tren.arah === "turun"
            ? "Turun"
            : "Datar"
        : "–",
      tren ? (tren.persen > 0 ? "+" : "") + num(tren.persen, 1) + "%" : "",
    ) +
    "</div>" +
    '<div class="grafik"><canvas id="cv106" aria-label="Pemakaian harian dan rata-rata bergerak"></canvas></div>' +
    htmlBaca("<strong>" + esc(b.nama) + ":</strong> " + teksTren, kelasTren);
  gambar("cv106", {
    type: "line",
    data: {
      labels: c.hari.map(tanggalPendek),
      datasets: [
        {
          type: "line",
          label: "Pemakaian harian",
          data: a,
          borderColor: "rgba(116, 198, 157, 0.9)",
          backgroundColor: "rgba(116, 198, 157, 0.9)",
          borderWidth: 1.5,
          pointRadius: 2,
          tension: 0,
        },
        {
          type: "line",
          label: "Rata-rata bergerak " + w + " hari",
          data: ma,
          borderColor: WARNA.tua,
          backgroundColor: WARNA.tua,
          borderWidth: 3,
          pointRadius: 0,
          tension: 0.25,
          spanGaps: false,
        },
      ],
    },
    options: opsiGaris(b.satuan),
  });
}

// ---------- 10.7 ----------
function render107(c, b, a, r) {
  const el = $("isi107");
  let h = "";

  // Prakiraan bahan terpilih
  const pr = prakiraan(a, HARI_PRAKIRAAN);
  h += '<h3 class="sub-judul">Prakiraan ' + esc(b.nama) + "</h3>";
  if (c.hari.length < MIN.prakiraan) {
    h += htmlButuh(c.hari.length, MIN.prakiraan, "Prakiraan");
  } else if (r.total === 0) {
    h += belumDipakai(b);
  } else if (pr) {
    const stok = b.currentStock;
    const rataPrak = pr.rataHarian;
    const sisa = stok === null ? null : sisaHari(stok, rataPrak);
    const kurang = stok === null ? null : Math.max(0, pr.total - stok);
    const namaMetode =
      pr.metode === "tren"
        ? "Garis tren linear (R² " + num(pr.r2, 2) + ")"
        : "Rata-rata 7 hari terakhir";
    const alasan =
      pr.metode === "tren"
        ? "Tren pemakaian cukup jelas, jadi prakiraan mengikuti garis tren."
        : "Pola naik turunnya belum membentuk tren yang jelas (R² " +
          num(pr.r2, 2) +
          "), jadi prakiraan memakai rata-rata 7 hari terakhir.";

    let rekom;
    let kelas;
    if (sisa === null) {
      rekom =
        "Stok bahan ini tidak tercatat di Bahan Baku, jadi lama stok bertahan tidak bisa dihitung.";
      kelas = "";
    } else if (sisa < HARI_PRAKIRAAN) {
      rekom =
        "Stok sekarang (" +
        fmtJumlah(stok, b.satuan) +
        ") diperkirakan habis dalam <strong>" +
        num(sisa, 1) +
        " hari</strong>. Untuk " +
        HARI_PRAKIRAAN +
        " hari ke depan masih kurang sekitar <strong>" +
        fmtJumlah(kurang, b.satuan) +
        "</strong>. Sebaiknya segera beli.";
      kelas = "warn";
    } else {
      rekom =
        "Stok sekarang (" +
        fmtJumlah(stok, b.satuan) +
        ") cukup untuk sekitar <strong>" +
        num(sisa, 1) +
        " hari</strong>, aman untuk " +
        HARI_PRAKIRAAN +
        " hari ke depan.";
      kelas = "ok";
    }

    const tglMulai = tambahHari(c.hari[c.hari.length - 1], 1);
    h +=
      '<div class="grid-mini">' +
      htmlMini("Metode", namaMetode, "") +
      htmlMini(
        "Kebutuhan " + HARI_PRAKIRAAN + " hari ke depan",
        fmtJumlah(pr.total, b.satuan),
        "≈ " + fmtJumlah(rataPrak, b.satuan) + " per hari",
        true,
      ) +
      htmlMini(
        "Stok sekarang",
        stok === null ? "–" : fmtJumlah(stok, b.satuan),
      ) +
      htmlMini(
        "Stok bertahan",
        sisa === null ? "–" : num(sisa, 1) + " hari",
        "",
        true,
      ) +
      "</div>" +
      '<div class="grafik"><canvas id="cv107" aria-label="Pemakaian dan prakiraan"></canvas></div>' +
      htmlBaca(alasan + " " + rekom, kelas) +
      '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr><th>Tanggal</th><th class="kanan">Prakiraan pemakaian</th></tr></thead><tbody>' +
      pr.nilai
        .map(
          (v, i) =>
            "<tr><td>" +
            esc(tanggalPanjang(tambahHari(tglMulai, i))) +
            '</td><td class="kanan">' +
            fmtJumlah(v, b.satuan) +
            "</td></tr>",
        )
        .join("") +
      "</tbody></table></div>";
  }

  // Perkiraan stok habis semua bahan
  h +=
    '<h3 class="sub-judul" style="margin-top:20px">Perkiraan stok habis semua bahan</h3>';
  if (c.hari.length < 7) {
    h += htmlButuh(c.hari.length, 7, "Perkiraan stok habis");
  } else {
    const baris = c.daftar
      .map(function (x) {
        const s = c.seri.get(x.id);
        const rata7 = mean(s.slice(-7));
        return {
          b: x,
          rata7: rata7,
          sisa:
            x.currentStock === null ? null : sisaHari(x.currentStock, rata7),
        };
      })
      .filter((x) => x.rata7 > 0 && x.sisa !== null)
      .sort((p, q) => p.sisa - q.sisa);
    if (!baris.length) {
      h += htmlBaca(
        "Belum ada bahan dengan pemakaian dalam 7 hari terakhir.",
        "warn",
      );
    } else {
      h +=
        '<div class="tabel-gulir"><table class="tabel-analisis"><thead><tr>' +
        "<th>Bahan</th><th class='kanan'>Stok sekarang</th><th class='kanan'>Rata-rata 7 hari terakhir</th>" +
        "<th class='kanan'>Stok bertahan</th><th>Status</th></tr></thead><tbody>" +
        baris
          .map(function (x) {
            const st =
              x.sisa < 3
                ? { t: "Kritis", k: "danger" }
                : x.sisa < 7
                  ? { t: "Segera beli", k: "warn" }
                  : { t: "Aman", k: "ok" };
            return (
              '<tr class="klik' +
              (x.b.id === filter.bahanId ? " terpilih" : "") +
              '" data-id="' +
              esc(x.b.id) +
              '"><td><strong>' +
              esc(x.b.nama) +
              "</strong></td>" +
              '<td class="kanan">' +
              fmtJumlah(x.b.currentStock, x.b.satuan) +
              "</td>" +
              '<td class="kanan">' +
              fmtJumlah(x.rata7, x.b.satuan) +
              " / hari</td>" +
              '<td class="kanan">' +
              num(x.sisa, 1) +
              " hari</td>" +
              '<td><span class="badge badge-' +
              st.k +
              '">' +
              st.t +
              "</span></td></tr>"
            );
          })
          .join("") +
        "</tbody></table></div>";
    }
  }
  el.innerHTML = h;

  if (pr && c.hari.length >= MIN.prakiraan && r.total > 0) {
    const tampil = Math.min(30, a.length);
    const riwayat = a.slice(-tampil);
    const hariRiwayat = c.hari.slice(-tampil);
    const ke = [];
    for (let i = 0; i < HARI_PRAKIRAAN; i++)
      ke.push(tambahHari(c.hari[c.hari.length - 1], i + 1));
    const kosong = riwayat.map(() => null);
    const aktual = riwayat.concat(pr.nilai.map(() => null));
    const prak = kosong
      .slice(0, -1)
      .concat([riwayat[riwayat.length - 1]], pr.nilai);
    gambar("cv107", {
      type: "line",
      data: {
        labels: hariRiwayat.concat(ke).map(tanggalPendek),
        datasets: [
          {
            type: "line",
            label: "Pemakaian nyata",
            data: aktual,
            borderColor: WARNA.tua,
            backgroundColor: WARNA.tua,
            borderWidth: 2,
            pointRadius: 2,
            tension: 0,
            spanGaps: false,
          },
          {
            type: "line",
            label: "Prakiraan",
            data: prak,
            borderColor: WARNA.kuning,
            backgroundColor: WARNA.kuning,
            borderWidth: 2.5,
            borderDash: [6, 4],
            pointRadius: 2,
            tension: 0,
            spanGaps: false,
          },
        ],
      },
      options: opsiGaris(b.satuan),
    });
  }
}

// ============================================================
// RENDER UTAMA
// ============================================================

function isiPilihanBahan(c) {
  const tanda = c.daftar.map((b) => b.id + ":" + b.nama).join("|");
  const sel = $("selBahan");
  if (tanda !== tandaDaftarBahan) {
    tandaDaftarBahan = tanda;
    sel.innerHTML = c.daftar
      .map(function (b) {
        const r = c.ringkas.get(b.id);
        return (
          '<option value="' +
          esc(b.id) +
          '">' +
          esc(b.nama) +
          (r.total === 0 ? " (belum dipakai)" : "") +
          "</option>"
        );
      })
      .join("");
  }
  sel.value = filter.bahanId;
}

function render() {
  hancurkanGrafik();
  const status = $("statusMuat");
  const isi = $("isiAnalisis");

  if (galatMuat) {
    status.hidden = false;
    status.className = "kartu-dash status-muat galat";
    status.innerHTML =
      '<i class="fa-solid fa-triangle-exclamation"></i> ' + esc(galatMuat);
    isi.hidden = true;
    return;
  }
  if (!(muat.bahan && muat.usage && muat.waste)) {
    status.hidden = false;
    status.className = "kartu-dash status-muat";
    status.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> Memuat data...';
    isi.hidden = true;
    return;
  }

  const c = hitung();

  const potong =
    usageSemua.length >= BATAS_USAGE || wasteSemua.length >= BATAS_WASTE
      ? " Hanya catatan terbaru yang dimuat."
      : "";
  $("infoSumber").innerHTML = c.awal
    ? "Sumber: <strong>" +
      c.usage.length +
      "</strong> catatan Stock Usage dan <strong>" +
      c.waste.length +
      "</strong> catatan Waste (yang dibatalkan tidak dihitung). Data pertama: " +
      esc(tanggalPanjang(c.awal)) +
      ". Hari tanpa pemakaian dihitung 0." +
      potong
    : "Sumber: catatan Stock Usage dan Waste.";

  if (!c.awal || !c.bahan.size) {
    status.hidden = false;
    status.className = "kartu-dash status-muat";
    status.innerHTML =
      '<div class="kosong-analisis"><i class="fa-solid fa-chart-line"></i>' +
      "<strong>Belum ada data operasional untuk dianalisis.</strong><br />" +
      'Analisis dihitung dari catatan nyata. Mulai dari <a href="stock-usage.html">Penggunaan (Stock Usage)</a> ' +
      'dan <a href="waste.html">Waste Management</a>. Setelah beberapa hari data terkumpul, semua bagian di halaman ini terisi otomatis.</div>';
    isi.hidden = true;
    return;
  }

  status.hidden = true;
  isi.hidden = false;
  isiPilihanBahan(c);
  $("selPeriode").value = String(filter.periode);
  $("selJendela").value = String(filter.jendela);

  const b = c.bahan.get(filter.bahanId);
  const a = c.seri.get(b.id);
  const r = c.ringkas.get(b.id);

  renderRingkasan(c, b, r);
  render101(c);
  render102(c, b, a, r);
  render103(c, b, a, r);
  render104(c);
  render105(c, b, a, r);
  render106(c, b, a, r);
  render107(c, b, a, r);
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "analisis", user: user, profil: profil });
  aturDefaultGrafik();

  shopId = profil.shopId;
  const koleksi = (nama) => collection(db, "shops", shopId, nama);

  function galat(err) {
    console.error("Gagal memuat data analisis:", err);
    galatMuat =
      err && err.code === "permission-denied"
        ? "Tidak punya izin membaca data. Muat ulang halaman atau login ulang."
        : "Gagal memuat data. Periksa koneksi internet lalu muat ulang halaman.";
    render();
  }

  onSnapshot(
    koleksi("ingredients"),
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = new Map(bahanSemua.map((b) => [b.id, b]));
      muat.bahan = true;
      render();
    },
    galat,
  );
  onSnapshot(
    query(
      koleksi("stockUsage"),
      orderBy("tanggal", "desc"),
      limit(BATAS_USAGE),
    ),
    function (snap) {
      usageSemua = snap.docs.map(bacaUsage);
      muat.usage = true;
      render();
    },
    galat,
  );
  onSnapshot(
    query(koleksi("waste"), orderBy("tanggal", "desc"), limit(BATAS_WASTE)),
    function (snap) {
      wasteSemua = snap.docs.map(bacaWaste);
      muat.waste = true;
      render();
    },
    galat,
  );

  // ---------- Filter ----------
  $("selPeriode").addEventListener("change", function () {
    filter.periode = Number(this.value) || 30;
    render();
  });
  $("selBahan").addEventListener("change", function () {
    filter.bahanId = this.value;
    render();
  });
  $("selJendela").addEventListener("change", function () {
    filter.jendela = Number(this.value) || 7;
    render();
  });

  // Klik baris tabel = pilih bahan
  $("isiAnalisis").addEventListener("click", function (e) {
    const baris = e.target.closest("tr.klik[data-id]");
    if (!baris) return;
    const id = baris.getAttribute("data-id");
    if (id === filter.bahanId) return;
    filter.bahanId = id;
    render();
    const b = petaBahan.get(id);
    tampilkanToast("Bahan dipilih: " + (b ? b.nama : "—"));
  });
});
