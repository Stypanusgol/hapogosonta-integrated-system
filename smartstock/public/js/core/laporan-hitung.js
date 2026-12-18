// laporan-hitung.js
// ============================================================
// Mesin laporan (PHASE 11). Semua fungsi MURNI: menerima data
// operasional nyata dari Firestore, mengembalikan "model laporan"
// yang sama persis dipakai untuk pratinjau di layar dan untuk PDF.
//
// Model laporan:
//   {
//     id, judul, periodeTeks, kosong,
//     ringkasan: [{ label, nilai }],
//     bagian: [{
//       judul,
//       kolom: [{ judul, rata: "kiri" | "kanan" | "tengah" }],
//       baris: [ [teks, ...] | { sel: [teks, ...], tebal: true } ],
//       catatan
//     }],
//     catatan: [teks]
//   }
//
// Semua teks di model sudah diformat (Rp, satuan, tanggal), jadi
// pratinjau dan PDF selalu menampilkan angka yang sama.
// ============================================================

import { rp, num } from "./format.js";
import {
  hitungSelisih,
  nilaiSelisih,
  ringkasSesi,
  PETA_ALASAN,
  STATUS,
} from "./opname.js";
import {
  buatPetaBahan,
  hitungHPP,
  hitungMargin,
  kelasMargin,
} from "./resep.js";
import {
  MIN,
  AMBANG_Z,
  awalHari,
  tambahHari,
  daftarHari,
  usageValid,
  wasteValid,
  hariPertama,
  deretPemakaian,
  ringkasDeret,
  labelCV,
  ringkasWaste,
  deteksiAnomali,
  prakiraan,
  sisaHari,
} from "./analisis-hitung.js";
import { mean } from "./stats.js";

// ------------------------------------------------------------
// Label
// ------------------------------------------------------------

export const JENIS_LAPORAN = [
  {
    id: "inventaris",
    langkah: "11.1",
    judul: "Laporan Inventaris",
    ikon: "fa-boxes-stacked",
    deskripsi: "Stok, nilai persediaan, dan status semua bahan baku hari ini.",
    pakaiPeriode: false,
  },
  {
    id: "pembelian",
    langkah: "11.2",
    judul: "Laporan Pembelian",
    ikon: "fa-cart-shopping",
    deskripsi: "Belanja bahan per bahan, per supplier, dan rincian nota.",
    pakaiPeriode: true,
  },
  {
    id: "pemakaian",
    langkah: "11.3",
    judul: "Laporan Pemakaian Bahan",
    ikon: "fa-mug-hot",
    deskripsi: "Bahan yang terpakai, menu terjual, dan pemakaian manual.",
    pakaiPeriode: true,
  },
  {
    id: "waste",
    langkah: "11.4",
    judul: "Laporan Waste",
    ikon: "fa-trash-can",
    deskripsi: "Bahan terbuang, penyebab, dan total kerugian.",
    pakaiPeriode: true,
  },
  {
    id: "opname",
    langkah: "11.5",
    judul: "Laporan Stock Opname",
    ikon: "fa-scale-balanced",
    deskripsi: "Sesi opname, selisih stok, dan penyebabnya.",
    pakaiPeriode: true,
  },
  {
    id: "costing",
    langkah: "11.6",
    judul: "Laporan Recipe Costing",
    ikon: "fa-calculator",
    deskripsi: "HPP, margin, dan komposisi biaya setiap menu.",
    pakaiPeriode: false,
  },
  {
    id: "statistik",
    langkah: "11.7",
    judul: "Laporan Analisis Statistik",
    ikon: "fa-chart-line",
    deskripsi: "Statistik pemakaian, anomali, dan prakiraan stok.",
    pakaiPeriode: true,
  },
];

const LABEL_KATEGORI_MANUAL = {
  sampel: "Sampel produk",
  testing: "Testing resep",
  internal: "Konsumsi internal",
  catatan: "Catatan tertulis (foto)",
  lainnya: "Operasional lainnya",
};

const LABEL_WASTE = {
  spillage: "Bahan tumpah",
  production_error: "Kesalahan produksi",
  expired: "Kedaluwarsa",
  damaged: "Bahan rusak",
  storage_error: "Kesalahan penyimpanan",
  other: "Lainnya",
};

// ------------------------------------------------------------
// Format teks
// ------------------------------------------------------------

export function tgl(d) {
  if (!d) return "-";
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function tglPanjang(d) {
  if (!d) return "-";
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

// 12500 g -> "12,5 kg"; 300 pcs -> "300 pcs"
export function fmtJumlah(v, satuan) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  if (satuan === "pcs") return num(v, v % 1 === 0 ? 0 : 1) + " pcs";
  if (Math.abs(v) >= 1000)
    return num(v / 1000, 1) + (satuan === "g" ? " kg" : " L");
  return num(v, Math.abs(v) < 10 && v % 1 !== 0 ? 1 : 0) + " " + satuan;
}

// Harga per satuan dasar -> mudah dibaca: Rp 250 / g -> "Rp 250.000 / kg"
export function fmtHarga(h, satuan) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "-";
  if (satuan === "g") return rp(h * 1000) + " / kg";
  if (satuan === "ml") return rp(h * 1000) + " / L";
  return rp(h) + " / pcs";
}

function rpBertanda(n) {
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return "Rp 0";
  return (n < 0 ? "-" : "+") + rp(Math.abs(n));
}

function jumlahBertanda(v, satuan) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  if (v === 0) return "0 " + (satuan === "pcs" ? "pcs" : satuan);
  return (v < 0 ? "-" : "+") + fmtJumlah(Math.abs(v), satuan);
}

const persen = (v, d = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "-" : num(v, d) + "%";

function urut(a, b) {
  return String(a).localeCompare(String(b), "id", { sensitivity: "base" });
}

// ------------------------------------------------------------
// Periode
// ------------------------------------------------------------

export const PILIHAN_PERIODE = [
  { kode: "bulan-ini", label: "Bulan ini" },
  { kode: "bulan-lalu", label: "Bulan lalu" },
  { kode: "7", label: "7 hari terakhir" },
  { kode: "30", label: "30 hari terakhir" },
  { kode: "90", label: "90 hari terakhir" },
  { kode: "kustom", label: "Pilih tanggal sendiri" },
];

function dariTeks(t) {
  // "2026-11-16" -> Date lokal
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(t || ""));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

// Mengembalikan { dari, sampai, jumlahHari, teks, galat }
export function buatPeriode(kode, dariT, sampaiT, hariIni) {
  const hari = awalHari(hariIni || new Date());
  let dari;
  let sampai;
  if (kode === "bulan-ini") {
    dari = new Date(hari.getFullYear(), hari.getMonth(), 1);
    sampai = hari;
  } else if (kode === "bulan-lalu") {
    dari = new Date(hari.getFullYear(), hari.getMonth() - 1, 1);
    sampai = new Date(hari.getFullYear(), hari.getMonth(), 0);
  } else if (kode === "kustom") {
    dari = dariTeks(dariT);
    sampai = dariTeks(sampaiT);
    if (!dari || !sampai)
      return {
        dari: null,
        sampai: null,
        jumlahHari: 0,
        teks: "",
        galat: "Isi tanggal mulai dan tanggal akhir.",
      };
    if (dari > sampai)
      return {
        dari: null,
        sampai: null,
        jumlahHari: 0,
        teks: "",
        galat: "Tanggal mulai tidak boleh setelah tanggal akhir.",
      };
    if (sampai > hari) sampai = hari;
  } else {
    const n = Number(kode) || 30;
    sampai = hari;
    dari = tambahHari(hari, -(n - 1));
  }
  const jumlahHari = Math.round((sampai - dari) / 86400000) + 1;
  return {
    dari: dari,
    sampai: sampai,
    jumlahHari: jumlahHari,
    teks:
      tglPanjang(dari) +
      " - " +
      tglPanjang(sampai) +
      " (" +
      jumlahHari +
      " hari)",
    galat: "",
  };
}

function dalam(tanggal, p) {
  if (!tanggal) return false;
  const h = awalHari(tanggal);
  return h >= p.dari && h <= p.sampai;
}

// ------------------------------------------------------------
// Pembuat model
// ------------------------------------------------------------

function kolom(judul, rata) {
  return { judul: judul, rata: rata || "kiri" };
}
const K = (j) => kolom(j, "kiri");
const R = (j) => kolom(j, "kanan");
const T = (j) => kolom(j, "tengah");

function dasar(jenis, periodeTeks) {
  const info = JENIS_LAPORAN.find((x) => x.id === jenis);
  return {
    id: jenis,
    judul: info.judul,
    periodeTeks: periodeTeks,
    kosong: false,
    ringkasan: [],
    bagian: [],
    catatan: [],
  };
}

// ---------- 11.1 Inventaris ----------
export function laporanInventaris(data, p, hariIni) {
  const m = dasar(
    "inventaris",
    "Kondisi stok per " + tglPanjang(hariIni || new Date()),
  );
  const aktif = data.bahan.filter((b) => b.aktif);
  if (!aktif.length) {
    m.kosong = true;
    m.catatan.push(
      "Belum ada bahan baku aktif. Tambahkan bahan di halaman Bahan Baku.",
    );
    return m;
  }
  const status = (b) =>
    b.currentStock <= 0
      ? "Habis"
      : b.currentStock <= b.minStock
        ? "Menipis"
        : "Aman";
  const urutan = [...aktif].sort(
    (a, b) => urut(a.kategori, b.kategori) || urut(a.nama, b.nama),
  );
  const nilai = (b) => b.currentStock * b.hargaPerSatuan;
  const total = aktif.reduce((s, b) => s + nilai(b), 0);
  const menipis = aktif.filter((b) => status(b) === "Menipis");
  const habis = aktif.filter((b) => status(b) === "Habis");

  m.ringkasan = [
    { label: "Bahan aktif", nilai: aktif.length + " jenis" },
    { label: "Nilai persediaan", nilai: rp(total) },
    { label: "Stok menipis", nilai: menipis.length + " bahan" },
    { label: "Stok habis", nilai: habis.length + " bahan" },
  ];

  m.bagian.push({
    judul: "Daftar stok bahan baku",
    kolom: [
      K("Bahan"),
      K("Kategori"),
      R("Stok"),
      R("Minimum"),
      R("Harga"),
      R("Nilai"),
      T("Status"),
    ],
    baris: urutan
      .map((b) => [
        b.nama,
        b.kategori || "-",
        fmtJumlah(b.currentStock, b.satuan),
        fmtJumlah(b.minStock, b.satuan),
        fmtHarga(b.hargaPerSatuan, b.satuan),
        rp(nilai(b)),
        status(b),
      ])
      .concat([
        {
          sel: ["Total nilai persediaan", "", "", "", "", rp(total), ""],
          tebal: true,
        },
      ]),
  });

  const perKategori = new Map();
  aktif.forEach(function (b) {
    const k = b.kategori || "Lainnya";
    const x = perKategori.get(k) || { n: 0, nilai: 0 };
    x.n += 1;
    x.nilai += nilai(b);
    perKategori.set(k, x);
  });
  m.bagian.push({
    judul: "Nilai persediaan per kategori",
    kolom: [K("Kategori"), R("Jumlah bahan"), R("Nilai"), R("Porsi")],
    baris: [...perKategori.entries()]
      .sort((a, b) => b[1].nilai - a[1].nilai)
      .map(([k, x]) => [
        k,
        String(x.n),
        rp(x.nilai),
        total > 0 ? persen((x.nilai / total) * 100) : "-",
      ]),
  });

  const perlu = [...habis, ...menipis];
  m.bagian.push({
    judul: "Bahan yang perlu segera dibeli",
    kolom: [K("Bahan"), R("Stok"), R("Minimum"), R("Kekurangan"), T("Status")],
    baris: perlu.length
      ? perlu.map((b) => [
          b.nama,
          fmtJumlah(b.currentStock, b.satuan),
          fmtJumlah(b.minStock, b.satuan),
          fmtJumlah(Math.max(0, b.minStock - b.currentStock), b.satuan),
          status(b),
        ])
      : [],
    catatan: perlu.length ? "" : "Semua bahan masih di atas stok minimum.",
  });
  m.catatan.push(
    "Nilai = stok x harga per satuan saat ini. Status Menipis berarti stok sudah sama dengan atau di bawah minimum.",
  );
  return m;
}

// ---------- 11.2 Pembelian ----------
export function laporanPembelian(data, p) {
  const m = dasar("pembelian", p.teks);
  const baris = data.stockIn.filter((s) => !s.batal && dalam(s.tanggal, p));
  if (!baris.length) {
    m.kosong = true;
    m.catatan.push("Tidak ada pembelian pada periode ini.");
    return m;
  }
  const nota = new Set(baris.map((s) => s.notaId || s.id));
  const berHarga = baris.filter((s) => s.totalHarga !== null);
  const total = berHarga.reduce((s, x) => s + x.totalHarga, 0);
  const tanpaHarga = baris.length - berHarga.length;

  m.ringkasan = [
    { label: "Total belanja", nilai: rp(total) },
    { label: "Jumlah nota", nilai: nota.size + " nota" },
    { label: "Baris pembelian", nilai: baris.length + " baris" },
    { label: "Tanpa harga", nilai: tanpaHarga + " baris" },
  ];

  const perBahan = new Map();
  baris.forEach(function (s) {
    const k = s.bahanId || s.bahanNama;
    const x = perBahan.get(k) || {
      nama: s.bahanNama,
      satuan: s.satuan,
      jumlah: 0,
      kali: 0,
      total: 0,
      jumlahBerHarga: 0,
    };
    x.jumlah += s.jumlah;
    x.kali += 1;
    if (s.totalHarga !== null) {
      x.total += s.totalHarga;
      x.jumlahBerHarga += s.jumlah;
    }
    perBahan.set(k, x);
  });
  m.bagian.push({
    judul: "Pembelian per bahan",
    kolom: [
      K("Bahan"),
      R("Jumlah dibeli"),
      R("Frekuensi"),
      R("Total belanja"),
      R("Harga rata-rata"),
    ],
    baris: [...perBahan.values()]
      .sort((a, b) => b.total - a.total)
      .map((x) => [
        x.nama,
        fmtJumlah(x.jumlah, x.satuan),
        x.kali + "x",
        x.jumlahBerHarga > 0 ? rp(x.total) : "-",
        x.jumlahBerHarga > 0
          ? fmtHarga(x.total / x.jumlahBerHarga, x.satuan)
          : "-",
      ])
      .concat([
        { sel: ["Total", "", baris.length + "x", rp(total), ""], tebal: true },
      ]),
  });

  const perSupplier = new Map();
  const notaPerSupplier = new Map();
  baris.forEach(function (s) {
    const k = s.supplier.trim() || "(tanpa supplier)";
    const x = perSupplier.get(k) || { total: 0 };
    if (s.totalHarga !== null) x.total += s.totalHarga;
    perSupplier.set(k, x);
    const set = notaPerSupplier.get(k) || new Set();
    set.add(s.notaId || s.id);
    notaPerSupplier.set(k, set);
  });
  m.bagian.push({
    judul: "Pembelian per supplier",
    kolom: [K("Supplier"), R("Jumlah nota"), R("Total belanja"), R("Porsi")],
    baris: [...perSupplier.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .map(([k, x]) => [
        k,
        String(notaPerSupplier.get(k).size),
        rp(x.total),
        total > 0 ? persen((x.total / total) * 100) : "-",
      ]),
  });

  m.bagian.push({
    judul: "Rincian pembelian",
    kolom: [
      K("Tanggal"),
      K("Bahan"),
      R("Jumlah"),
      R("Total harga"),
      K("Supplier"),
    ],
    baris: [...baris]
      .sort((a, b) => a.tanggal - b.tanggal || urut(a.bahanNama, b.bahanNama))
      .map((s) => [
        tgl(s.tanggal),
        s.bahanNama,
        fmtJumlah(s.jumlah, s.satuan),
        s.totalHarga === null ? "-" : rp(s.totalHarga),
        s.supplier || "-",
      ]),
  });
  m.catatan.push("Pembelian yang dibatalkan tidak dihitung.");
  if (tanpaHarga > 0)
    m.catatan.push(
      tanpaHarga +
        " baris dicatat tanpa harga, jadi tidak masuk total belanja.",
    );
  return m;
}

// ---------- 11.3 Pemakaian bahan ----------
export function laporanPemakaian(data, p) {
  const m = dasar("pemakaian", p.teks);
  const usage = usageValid(data.usage).filter((u) => dalam(u.tanggal, p));
  if (!usage.length) {
    m.kosong = true;
    m.catatan.push("Tidak ada pemakaian bahan pada periode ini.");
    return m;
  }
  const peta = buatPetaBahan(data.bahan);
  const perBahan = new Map();
  const harian = new Map();
  usage.forEach(function (u) {
    u.rincian.forEach(function (r) {
      const k = r.bahanId || r.bahanNama;
      const b = peta.get(r.bahanId);
      const x = perBahan.get(k) || {
        nama: b ? b.nama : r.bahanNama,
        satuan: b ? b.satuan : r.satuan,
        harga: b ? b.hargaPerSatuan : 0,
        total: 0,
        catatan: 0,
      };
      x.total += r.jumlah;
      x.catatan += 1;
      perBahan.set(k, x);
      const hk = k + "|" + awalHari(u.tanggal).getTime();
      harian.set(hk, true);
    });
  });
  const hariAktifPer = new Map();
  harian.forEach((_, hk) => {
    const k = hk.split("|")[0];
    hariAktifPer.set(k, (hariAktifPer.get(k) || 0) + 1);
  });

  const nilaiTotal = [...perBahan.values()].reduce(
    (s, x) => s + x.total * x.harga,
    0,
  );
  const otomatis = usage.filter((u) => u.jenis !== "manual");
  const manual = usage.filter((u) => u.jenis === "manual");
  const porsi = otomatis.reduce(
    (s, u) => s + u.items.reduce((a, it) => a + it.jumlah, 0),
    0,
  );

  m.ringkasan = [
    { label: "Nilai bahan terpakai", nilai: rp(nilaiTotal) },
    { label: "Catatan pemakaian", nilai: usage.length + " catatan" },
    { label: "Porsi menu terjual", nilai: num(porsi, 0) + " porsi" },
    { label: "Jenis bahan dipakai", nilai: perBahan.size + " bahan" },
  ];

  m.bagian.push({
    judul: "Pemakaian per bahan",
    kolom: [
      K("Bahan"),
      R("Total dipakai"),
      R("Rata-rata / hari"),
      R("Hari terpakai"),
      R("Nilai"),
    ],
    baris: [...perBahan.entries()]
      .sort((a, b) => b[1].total * b[1].harga - a[1].total * a[1].harga)
      .map(([k, x]) => [
        x.nama,
        fmtJumlah(x.total, x.satuan),
        fmtJumlah(x.total / p.jumlahHari, x.satuan),
        (hariAktifPer.get(k) || 0) + " dari " + p.jumlahHari,
        rp(x.total * x.harga),
      ])
      .concat([
        { sel: ["Total nilai", "", "", "", rp(nilaiTotal)], tebal: true },
      ]),
  });

  const perMenu = new Map();
  otomatis.forEach((u) =>
    u.items.forEach(function (it) {
      const x = perMenu.get(it.nama) || { porsi: 0, pesanan: 0 };
      x.porsi += it.jumlah;
      x.pesanan += 1;
      perMenu.set(it.nama, x);
    }),
  );
  m.bagian.push({
    judul: "Menu terjual (dari pesanan)",
    kolom: [K("Menu"), R("Porsi terjual"), R("Muncul di pesanan")],
    baris: [...perMenu.entries()]
      .sort((a, b) => b[1].porsi - a[1].porsi)
      .map(([k, x]) => [k, num(x.porsi, 0), x.pesanan + "x"]),
    catatan: perMenu.size ? "" : "Belum ada pemakaian otomatis dari pesanan.",
  });

  m.bagian.push({
    judul: "Pemakaian manual",
    kolom: [K("Tanggal"), K("Keperluan"), K("Bahan dipakai"), K("Alasan")],
    baris: manual
      .sort((a, b) => a.tanggal - b.tanggal)
      .map((u) => [
        tgl(u.tanggal),
        LABEL_KATEGORI_MANUAL[u.kategori] || "Penggunaan manual",
        u.rincian
          .map((r) => r.bahanNama + " " + fmtJumlah(r.jumlah, r.satuan))
          .join(", "),
        u.alasan || "-",
      ]),
    catatan: manual.length
      ? ""
      : "Tidak ada pemakaian manual pada periode ini.",
  });
  m.catatan.push(
    "Nilai pemakaian dihitung dengan harga bahan saat ini. Catatan yang dibatalkan atau dilewati tidak dihitung.",
  );
  return m;
}

// ---------- 11.4 Waste ----------
export function laporanWaste(data, p) {
  const m = dasar("waste", p.teks);
  const w = wasteValid(data.waste).filter((x) => dalam(x.tanggal, p));
  if (!w.length) {
    m.kosong = true;
    m.catatan.push("Tidak ada waste tercatat pada periode ini.");
    return m;
  }
  const total = w.reduce((s, x) => s + x.kerugian, 0);
  const perKat = new Map();
  const perBahan = new Map();
  w.forEach(function (x) {
    const k = perKat.get(x.kategori) || { n: 0, rugi: 0 };
    k.n += 1;
    k.rugi += x.kerugian;
    perKat.set(x.kategori, k);
    const key = x.bahanId || x.bahanNama;
    const b = perBahan.get(key) || {
      nama: x.bahanNama,
      satuan: x.satuan,
      n: 0,
      jumlah: 0,
      rugi: 0,
    };
    b.n += 1;
    b.jumlah += x.jumlah;
    b.rugi += x.kerugian;
    perBahan.set(key, b);
  });
  const katUrut = [...perKat.entries()].sort((a, b) => b[1].rugi - a[1].rugi);

  m.ringkasan = [
    { label: "Total kerugian", nilai: rp(total) },
    { label: "Kejadian waste", nilai: w.length + " kali" },
    { label: "Bahan terdampak", nilai: perBahan.size + " bahan" },
    {
      label: "Penyebab terbesar",
      nilai: LABEL_WASTE[katUrut[0][0]] || "Lainnya",
    },
  ];
  m.bagian.push({
    judul: "Kerugian per penyebab",
    kolom: [K("Penyebab"), R("Kejadian"), R("Kerugian"), R("Porsi")],
    baris: katUrut
      .map(([k, x]) => [
        LABEL_WASTE[k] || "Lainnya",
        String(x.n),
        rp(x.rugi),
        total > 0 ? persen((x.rugi / total) * 100) : "-",
      ])
      .concat([
        { sel: ["Total", String(w.length), rp(total), ""], tebal: true },
      ]),
  });
  m.bagian.push({
    judul: "Kerugian per bahan",
    kolom: [
      K("Bahan"),
      R("Kejadian"),
      R("Jumlah terbuang"),
      R("Kerugian"),
      R("Porsi"),
    ],
    baris: [...perBahan.values()]
      .sort((a, b) => b.rugi - a.rugi)
      .map((b) => [
        b.nama,
        String(b.n),
        fmtJumlah(b.jumlah, b.satuan),
        rp(b.rugi),
        total > 0 ? persen((b.rugi / total) * 100) : "-",
      ]),
  });
  m.bagian.push({
    judul: "Rincian kejadian waste",
    kolom: [
      K("Tanggal"),
      K("Bahan"),
      R("Jumlah"),
      K("Penyebab"),
      R("Kerugian"),
    ],
    baris: [...w]
      .sort((a, b) => a.tanggal - b.tanggal)
      .map((x) => [
        tgl(x.tanggal),
        x.bahanNama,
        fmtJumlah(x.jumlah, x.satuan),
        LABEL_WASTE[x.kategori] || "Lainnya",
        rp(x.kerugian),
      ]),
  });
  m.catatan.push(
    "Waste yang dibatalkan tidak dihitung. Selisih Stock Opname tidak otomatis dihitung sebagai waste.",
  );
  return m;
}

// ---------- 11.5 Stock Opname ----------
export function laporanOpname(data, p) {
  const m = dasar("opname", p.teks);
  const sesi = data.opnames.filter((s) => dalam(s.tanggal, p));
  if (!sesi.length) {
    m.kosong = true;
    m.catatan.push("Tidak ada sesi Stock Opname pada periode ini.");
    return m;
  }
  const selesai = sesi.filter((s) => s.status === "selesai");
  const lain = sesi.length - selesai.length;
  let diperiksa = 0;
  let berselisih = 0;
  let bersih = 0;
  selesai.forEach(function (s) {
    const r = ringkasSesi(s.items);
    diperiksa += r.terisi;
    berselisih += r.berselisih;
    bersih += r.nilaiBersih;
  });

  m.ringkasan = [
    { label: "Sesi selesai", nilai: selesai.length + " sesi" },
    { label: "Bahan diperiksa", nilai: diperiksa + " bahan" },
    { label: "Bahan berselisih", nilai: berselisih + " bahan" },
    { label: "Nilai selisih bersih", nilai: rpBertanda(bersih) },
  ];

  m.bagian.push({
    judul: "Daftar sesi opname",
    kolom: [
      K("Tanggal"),
      K("Pemeriksa"),
      T("Status"),
      R("Diperiksa"),
      R("Berselisih"),
      R("Selisih kurang"),
      R("Selisih lebih"),
      R("Bersih"),
    ],
    baris: [...sesi]
      .sort((a, b) => a.tanggal - b.tanggal)
      .map(function (s) {
        const r = ringkasSesi(s.items);
        const final = s.status === "selesai";
        return [
          tgl(s.tanggal),
          s.pemeriksa || "-",
          (STATUS[s.status] || STATUS.draft).teks,
          final ? String(r.terisi) : "-",
          final ? String(r.berselisih) : "-",
          final ? rpBertanda(r.nilaiKurang) : "-",
          final ? rpBertanda(r.nilaiLebih) : "-",
          final ? rpBertanda(r.nilaiBersih) : "-",
        ];
      }),
  });

  const rincian = [];
  const perAlasan = new Map();
  [...selesai]
    .sort((a, b) => a.tanggal - b.tanggal)
    .forEach(function (s) {
      s.items.forEach(function (it) {
        const sel = hitungSelisih(it);
        if (sel === null || sel === 0) return;
        const alasan = PETA_ALASAN.has(it.alasan)
          ? PETA_ALASAN.get(it.alasan).label
          : "Belum dipilih";
        const ket =
          it.alasan === "other" && it.keterangan
            ? alasan + ": " + it.keterangan
            : alasan;
        rincian.push([
          tgl(s.tanggal),
          it.nama,
          fmtJumlah(it.stokSistem, it.satuan),
          fmtJumlah(it.fisik, it.satuan),
          jumlahBertanda(sel, it.satuan),
          rpBertanda(nilaiSelisih(it)),
          ket,
        ]);
        const a = perAlasan.get(alasan) || { n: 0, nilai: 0 };
        a.n += 1;
        a.nilai += nilaiSelisih(it);
        perAlasan.set(alasan, a);
      });
    });
  m.bagian.push({
    judul: "Rincian selisih stok (sesi selesai)",
    kolom: [
      K("Tanggal"),
      K("Bahan"),
      R("Stok sistem"),
      R("Stok fisik"),
      R("Selisih"),
      R("Nilai"),
      K("Penyebab"),
    ],
    baris: rincian,
    catatan: rincian.length ? "" : "Tidak ada selisih pada sesi yang selesai.",
  });
  m.bagian.push({
    judul: "Ringkasan penyebab selisih",
    kolom: [K("Penyebab"), R("Jumlah bahan"), R("Nilai bersih")],
    baris: [...perAlasan.entries()]
      .sort((a, b) => Math.abs(b[1].nilai) - Math.abs(a[1].nilai))
      .map(([k, x]) => [k, String(x.n), rpBertanda(x.nilai)]),
    catatan: perAlasan.size ? "" : "Belum ada selisih untuk diringkas.",
  });
  m.catatan.push(
    "Selisih = stok fisik - stok sistem. Tanda minus berarti stok asli lebih sedikit dari catatan. Nilai memakai harga bahan saat sesi dibuat.",
  );
  if (lain > 0)
    m.catatan.push(
      lain +
        " sesi belum selesai atau dibatalkan, tidak dihitung di ringkasan.",
    );
  return m;
}

// ---------- 11.6 Recipe Costing ----------
export function laporanCosting(data, p, hariIni) {
  const m = dasar(
    "costing",
    "Berdasarkan harga bahan per " + tglPanjang(hariIni || new Date()),
  );
  const menus = data.menus.filter((x) => x.aktif && !x.contoh);
  if (!menus.length) {
    m.kosong = true;
    m.catatan.push("Belum ada menu aktif. Atur resep di halaman Resep & Menu.");
    return m;
  }
  const peta = buatPetaBahan(data.bahan);
  const hitung = menus
    .map(function (mn) {
      const ada = mn.resep.length > 0;
      const h = ada ? hitungHPP(mn.resep, peta) : null;
      const mg = ada ? hitungMargin(mn.hargaJual, h.total) : null;
      return { mn: mn, h: h, mg: mg };
    })
    .sort(
      (a, b) =>
        urut(a.mn.kategori, b.mn.kategori) || urut(a.mn.nama, b.mn.nama),
    );
  const adaResep = hitung.filter((x) => x.h);
  const label = (persenM) => {
    const k = kelasMargin(persenM);
    return k === "ok"
      ? "Sehat"
      : k === "warn"
        ? "Cukup"
        : k === "danger"
          ? "Rendah"
          : "-";
  };

  const rataMargin = adaResep.filter((x) => x.mg.persen !== null);
  const rendah = adaResep.filter((x) => kelasMargin(x.mg.persen) === "danger");
  const hppMax = [...adaResep].sort((a, b) => b.h.total - a.h.total)[0];

  m.ringkasan = [
    { label: "Menu aktif", nilai: menus.length + " menu" },
    {
      label: "Menu belum ada resep",
      nilai: hitung.length - adaResep.length + " menu",
    },
    {
      label: "Rata-rata margin",
      nilai: rataMargin.length
        ? persen(mean(rataMargin.map((x) => x.mg.persen)))
        : "-",
    },
    { label: "Margin rendah", nilai: rendah.length + " menu" },
  ];

  m.bagian.push({
    judul: "HPP dan margin per menu",
    kolom: [
      K("Menu"),
      K("Kategori"),
      R("Harga jual"),
      R("HPP"),
      R("Margin (Rp)"),
      R("Margin"),
      T("Status"),
    ],
    baris: hitung.map((x) =>
      x.h
        ? [
            x.mn.nama,
            x.mn.kategori || "-",
            rp(x.mn.hargaJual),
            rp(x.h.total),
            rp(x.mg.rupiah),
            persen(x.mg.persen),
            label(x.mg.persen),
          ]
        : [
            x.mn.nama,
            x.mn.kategori || "-",
            rp(x.mn.hargaJual),
            "-",
            "-",
            "-",
            "Belum ada resep",
          ],
    ),
  });

  const rinci = [];
  adaResep.forEach(function (x) {
    x.h.rincian.forEach(function (r) {
      rinci.push([
        x.mn.nama,
        r.nama + (r.hilang ? " (dihapus)" : r.nonaktif ? " (nonaktif)" : ""),
        fmtJumlah(r.jumlah, r.satuan),
        fmtHarga(r.hargaPerSatuan, r.satuan),
        rp(r.biaya),
      ]);
    });
    rinci.push({
      sel: ["Total HPP " + x.mn.nama, "", "", "", rp(x.h.total)],
      tebal: true,
    });
  });
  m.bagian.push({
    judul: "Komposisi biaya bahan per menu",
    kolom: [K("Menu"), K("Bahan"), R("Takaran"), R("Harga bahan"), R("Biaya")],
    baris: rinci,
    catatan: rinci.length ? "" : "Belum ada menu yang punya resep.",
  });
  if (hppMax)
    m.catatan.push(
      "HPP per porsi tertinggi: " +
        hppMax.mn.nama +
        " (" +
        rp(hppMax.h.total) +
        ").",
    );
  m.catatan.push(
    "HPP = jumlah (takaran x harga bahan saat ini). Margin = (harga jual - HPP) / harga jual. Sehat 60% ke atas, Cukup 40-59%, Rendah di bawah 40%.",
  );
  return m;
}

// ---------- 11.7 Analisis Statistik ----------
export function laporanStatistik(data, p, hariIni) {
  const m = dasar("statistik", p.teks);
  const usage = usageValid(data.usage);
  const waste = wasteValid(data.waste);
  const awal = hariPertama(usage, waste);
  if (!awal) {
    m.kosong = true;
    m.catatan.push("Belum ada data Stock Usage atau Waste untuk dianalisis.");
    return m;
  }
  const mulai = awal > p.dari ? awal : p.dari;
  if (mulai > p.sampai) {
    m.kosong = true;
    m.catatan.push(
      "Belum ada data pada periode ini. Data pertama tercatat " +
        tglPanjang(awal) +
        ".",
    );
    return m;
  }
  const hari = daftarHari(mulai, p.sampai);
  const peta = buatPetaBahan(data.bahan);

  const bahan = new Map();
  data.bahan.filter((b) => b.aktif).forEach((b) => bahan.set(b.id, b));
  usage.forEach((u) =>
    u.rincian.forEach(function (r) {
      if (r.bahanId && !bahan.has(r.bahanId)) {
        bahan.set(
          r.bahanId,
          peta.get(r.bahanId) || {
            id: r.bahanId,
            nama: r.bahanNama,
            satuan: r.satuan,
            currentStock: null,
            hargaPerSatuan: 0,
          },
        );
      }
    }),
  );
  const seri = new Map();
  const ring = new Map();
  bahan.forEach(function (b, id) {
    const s = deretPemakaian(usage, id, hari);
    seri.set(id, s);
    ring.set(id, ringkasDeret(s));
  });
  const dipakai = [...bahan.values()].filter((b) => ring.get(b.id).total > 0);
  const rw = ringkasWaste(waste, hari);

  const kurangData = hari.length < MIN.deskriptif;
  const anomaliSemua = [];
  dipakai.forEach(function (b) {
    const an = deteksiAnomali(seri.get(b.id), hari);
    an.anomali.forEach((x) => anomaliSemua.push({ b: b, x: x, mean: an.mean }));
  });
  anomaliSemua.sort((a, b) => Math.abs(b.x.z) - Math.abs(a.x.z));
  const fluktuatif = dipakai.filter((b) => {
    const c = ring.get(b.id).cv;
    return c !== null && c >= 60;
  });

  m.ringkasan = [
    { label: "Hari data dianalisis", nilai: hari.length + " hari" },
    { label: "Bahan dianalisis", nilai: dipakai.length + " bahan" },
    {
      label: "Hari pemakaian tidak wajar",
      nilai:
        hari.length >= MIN.anomali ? anomaliSemua.length + " kejadian" : "-",
    },
    { label: "Kerugian waste", nilai: rp(rw.total) },
  ];

  if (kurangData) {
    m.bagian.push({
      judul: "Statistik pemakaian per bahan",
      kolom: [K("Keterangan")],
      baris: [
        [
          "Data belum cukup. Statistik butuh minimal " +
            MIN.deskriptif +
            " hari data, saat ini baru " +
            hari.length +
            " hari.",
        ],
      ],
    });
  } else {
    m.bagian.push({
      judul: "Statistik pemakaian harian per bahan",
      kolom: [
        K("Bahan"),
        R("Total"),
        R("Mean"),
        R("Median"),
        R("Std. deviasi"),
        R("CV"),
        T("Kestabilan"),
      ],
      baris: dipakai
        .sort((a, b) => (ring.get(b.id).cv ?? -1) - (ring.get(a.id).cv ?? -1))
        .map(function (b) {
          const r = ring.get(b.id);
          const sebaranCukup = hari.length >= MIN.sebaran;
          const lab = sebaranCukup ? labelCV(r.cv) : null;
          return [
            b.nama,
            fmtJumlah(r.total, b.satuan),
            fmtJumlah(r.mean, b.satuan),
            fmtJumlah(r.median, b.satuan),
            sebaranCukup ? fmtJumlah(r.sd, b.satuan) : "-",
            sebaranCukup ? persen(r.cv) : "-",
            lab ? lab.teks : "-",
          ];
        }),
      catatan:
        hari.length >= MIN.sebaran
          ? ""
          : "Standar deviasi dan CV butuh minimal " +
            MIN.sebaran +
            " hari data.",
    });
  }

  m.bagian.push({
    judul: "Hari pemakaian tidak wajar (z-score di luar +/-" + AMBANG_Z + ")",
    kolom: [
      K("Tanggal"),
      K("Bahan"),
      R("Pemakaian"),
      R("Rata-rata"),
      R("z-score"),
      T("Arah"),
    ],
    baris:
      hari.length >= MIN.anomali
        ? anomaliSemua
            .slice(0, 25)
            .map((a) => [
              tgl(a.x.hari),
              a.b.nama,
              fmtJumlah(a.x.nilai, a.b.satuan),
              fmtJumlah(a.mean, a.b.satuan),
              (a.x.z > 0 ? "+" : "") + num(a.x.z, 2),
              a.x.arah === "tinggi" ? "Terlalu tinggi" : "Terlalu rendah",
            ])
        : [],
    catatan:
      hari.length < MIN.anomali
        ? "Deteksi anomali butuh minimal " +
          MIN.anomali +
          " hari data, saat ini baru " +
          hari.length +
          " hari."
        : anomaliSemua.length
          ? anomaliSemua.length > 25
            ? "Menampilkan 25 dari " +
              anomaliSemua.length +
              " kejadian dengan z-score terbesar."
            : ""
          : "Tidak ada hari yang menyimpang jauh dari kebiasaan.",
  });

  // Prakiraan & stok bertahan
  const stokRows = [];
  dipakai.forEach(function (b) {
    const s = seri.get(b.id);
    if (hari.length < 7) return;
    const rata7 = mean(s.slice(-7));
    const pr = prakiraan(s);
    const stok = b.currentStock;
    const sisa =
      stok === null || stok === undefined ? null : sisaHari(stok, rata7);
    stokRows.push({ b: b, rata7: rata7, pr: pr, stok: stok, sisa: sisa });
  });
  stokRows.sort((a, b) => (a.sisa ?? 1e9) - (b.sisa ?? 1e9));
  m.bagian.push({
    judul: "Prakiraan kebutuhan 7 hari dan stok bertahan",
    kolom: [
      K("Bahan"),
      R("Stok"),
      R("Rata-rata 7 hari terakhir"),
      R("Prakiraan 7 hari"),
      R("Stok bertahan"),
      T("Status"),
    ],
    baris: stokRows.map(function (x) {
      const st =
        x.sisa === null
          ? "-"
          : x.sisa < 3
            ? "Kritis"
            : x.sisa < 7
              ? "Segera beli"
              : "Aman";
      return [
        x.b.nama,
        x.stok === null || x.stok === undefined
          ? "-"
          : fmtJumlah(x.stok, x.b.satuan),
        fmtJumlah(x.rata7, x.b.satuan) + " / hari",
        x.pr ? fmtJumlah(x.pr.total, x.b.satuan) : "-",
        x.sisa === null ? "-" : num(x.sisa, 1) + " hari",
        st,
      ];
    }),
    catatan:
      hari.length < 7
        ? "Perkiraan stok bertahan butuh minimal 7 hari data, saat ini baru " +
          hari.length +
          " hari."
        : hari.length < MIN.prakiraan
          ? "Prakiraan 7 hari butuh minimal " +
            MIN.prakiraan +
            " hari data, saat ini baru " +
            hari.length +
            " hari. Stok bertahan dihitung dari rata-rata 7 hari terakhir."
          : "",
  });

  m.catatan.push(
    "Hari tanpa pemakaian dihitung 0. Data pertama tercatat " +
      tglPanjang(awal) +
      ".",
  );
  m.catatan.push(
    "Prakiraan memakai garis tren kalau tren cukup jelas (R2 0,3 ke atas), selain itu memakai rata-rata 7 hari terakhir.",
  );
  return m;
}

// ------------------------------------------------------------
// Pintu masuk
// ------------------------------------------------------------
export function buatLaporan(jenis, data, p, hariIni) {
  switch (jenis) {
    case "inventaris":
      return laporanInventaris(data, p, hariIni);
    case "pembelian":
      return laporanPembelian(data, p);
    case "pemakaian":
      return laporanPemakaian(data, p);
    case "waste":
      return laporanWaste(data, p);
    case "opname":
      return laporanOpname(data, p);
    case "costing":
      return laporanCosting(data, p, hariIni);
    case "statistik":
      return laporanStatistik(data, p, hariIni);
    default:
      throw new Error("Jenis laporan tidak dikenal: " + jenis);
  }
}
