// analisis.js
// ============================================================
// Perhitungan untuk halaman Analisis Statistik (PHASE 10).
// Semua fungsi MURNI (tidak menyentuh Firestore/DOM) dan hanya
// memakai data operasional nyata: catatan Stock Usage dan Waste.
// Rumus dasar (mean, median, stdev, zScores, regresi, rata-rata
// bergerak) diambil dari core/stats.js.
//
// Konsep:
//   deret harian = jumlah pemakaian satu bahan per hari, dari hari
//   pertama ada pencatatan Stock Usage sampai hari ini. Hari tanpa
//   pemakaian dihitung 0 (itu data nyata: bahan tidak terpakai).
// ============================================================

import {
  mean,
  median,
  stdev,
  zScores,
  linearRegression,
  movingAverage,
} from "./stats.js";

// Batas data minimal supaya statistik tidak menyesatkan
export const MIN = {
  deskriptif: 3, // mean, median, min, max
  sebaran: 5, // varians, standar deviasi, CV
  anomali: 7, // z-score butuh data cukup
  bergerak: 7, // rata-rata bergerak 7 hari
  prakiraan: 14, // prakiraan (2 minggu data)
};

export const AMBANG_Z = 2; // |z| >= 2 dianggap anomali
export const HARI_PRAKIRAAN = 7;

// ------------------------------------------------------------
// Tanggal
// ------------------------------------------------------------
const dua = (n) => String(n).padStart(2, "0");

// Date -> "2026-11-16" (zona waktu perangkat)
export function kunciHari(d) {
  return d.getFullYear() + "-" + dua(d.getMonth() + 1) + "-" + dua(d.getDate());
}

export function awalHari(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function tambahHari(d, n) {
  const x = awalHari(d);
  x.setDate(x.getDate() + n);
  return x;
}

// Daftar hari dari `dari` sampai `sampai` (inklusif)
export function daftarHari(dari, sampai) {
  const hasil = [];
  let d = awalHari(dari);
  const akhir = awalHari(sampai);
  while (d <= akhir) {
    hasil.push(d);
    d = tambahHari(d, 1);
  }
  return hasil;
}

// ------------------------------------------------------------
// Penyaringan catatan nyata
// ------------------------------------------------------------

// Catatan Stock Usage yang benar-benar mengurangi stok
export function usageValid(daftar) {
  return daftar.filter((u) => u.tanggal && !u.batal && !u.dilewati);
}

export function wasteValid(daftar) {
  return daftar.filter((w) => w.tanggal && !w.batal);
}

// Hari pertama ada pencatatan (null kalau belum ada data)
export function hariPertama(usage, waste) {
  const semua = [];
  usage.forEach((u) => semua.push(u.tanggal));
  waste.forEach((w) => semua.push(w.tanggal));
  if (!semua.length) return null;
  return awalHari(new Date(Math.min(...semua.map((d) => d.getTime()))));
}

// ------------------------------------------------------------
// Deret harian
// ------------------------------------------------------------

// Rentang hari analisis: mulai = max(hari pertama data, hari ini - (periode-1))
export function rentangHari(awalData, periode, hariIni) {
  const akhir = awalHari(hariIni);
  if (!awalData) return [];
  const batasPeriode = tambahHari(akhir, -(periode - 1));
  const mulai = awalData > batasPeriode ? awalData : batasPeriode;
  return daftarHari(mulai, akhir);
}

// Pemakaian harian satu bahan: array angka, urut sesuai `hari`
export function deretPemakaian(usage, bahanId, hari) {
  const peta = new Map(hari.map((d, i) => [kunciHari(d), i]));
  const seri = hari.map(() => 0);
  usage.forEach(function (u) {
    const i = peta.get(kunciHari(u.tanggal));
    if (i === undefined) return;
    u.rincian.forEach(function (r) {
      if (r.bahanId === bahanId) seri[i] += r.jumlah;
    });
  });
  return seri.map((x) => Math.round(x * 1e6) / 1e6);
}

// Kerugian waste harian (Rp)
export function deretWaste(waste, hari) {
  const peta = new Map(hari.map((d, i) => [kunciHari(d), i]));
  const seri = hari.map(() => 0);
  waste.forEach(function (w) {
    const i = peta.get(kunciHari(w.tanggal));
    if (i !== undefined) seri[i] += w.kerugian;
  });
  return seri;
}

// ------------------------------------------------------------
// STEP 10.1 - 10.3: statistik deskriptif
// ------------------------------------------------------------

// Kuantil dengan interpolasi linear (q = 0..1)
export function kuantil(a, q) {
  const s = [...a].sort((x, y) => x - y);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * q;
  const bawah = Math.floor(pos);
  const atas = Math.ceil(pos);
  return s[bawah] + (s[atas] - s[bawah]) * (pos - bawah);
}

// Varians sampel = jumlah (x - mean)^2 / (n - 1)
export function varians(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
}

// Ringkasan lengkap satu deret. Nilai yang belum bisa dihitung = null.
export function ringkasDeret(a) {
  const n = a.length;
  const hasil = {
    n: n,
    total: a.reduce((s, x) => s + x, 0),
    hariAktif: a.filter((x) => x > 0).length,
    min: null,
    maks: null,
    rentang: null,
    mean: null,
    median: null,
    q1: null,
    q3: null,
    iqr: null,
    varians: null,
    sd: null,
    cv: null,
  };
  if (n >= 1) {
    hasil.min = Math.min(...a);
    hasil.maks = Math.max(...a);
    hasil.rentang = hasil.maks - hasil.min;
    hasil.mean = mean(a);
    hasil.median = median(a);
  }
  if (n >= 2) {
    hasil.q1 = kuantil(a, 0.25);
    hasil.q3 = kuantil(a, 0.75);
    hasil.iqr = hasil.q3 - hasil.q1;
    hasil.varians = varians(a);
    hasil.sd = stdev(a);
    hasil.cv = hasil.mean > 0 ? (hasil.sd / hasil.mean) * 100 : null;
  }
  return hasil;
}

// Label stabilitas dari koefisien variasi (CV %)
export function labelCV(cv) {
  if (cv === null || cv === undefined || !isFinite(cv)) return null;
  if (cv < 30) return { teks: "Stabil", kelas: "ok" };
  if (cv < 60) return { teks: "Cukup fluktuatif", kelas: "warn" };
  return { teks: "Sangat fluktuatif", kelas: "danger" };
}

// Arah kemiringan: mean vs median
export function bacaMeanMedian(m, md) {
  if (m === null || md === null || m === 0) return "";
  const beda = (m - md) / m;
  if (Math.abs(beda) < 0.05)
    return "Mean dan median hampir sama, artinya pemakaian harian cukup seimbang.";
  if (beda > 0)
    return "Mean lebih besar dari median, artinya ada beberapa hari pemakaian yang sangat tinggi dan menarik rata-rata ke atas.";
  return "Mean lebih kecil dari median, artinya ada beberapa hari pemakaian yang sangat rendah dan menarik rata-rata ke bawah.";
}

// ------------------------------------------------------------
// STEP 10.4: waste
// ------------------------------------------------------------

export function ringkasWaste(waste, hari) {
  const awal = hari.length ? hari[0] : null;
  const dalam = awal ? waste.filter((w) => awalHari(w.tanggal) >= awal) : [];
  const perKategori = new Map();
  const perBahan = new Map();
  let total = 0;
  dalam.forEach(function (w) {
    total += w.kerugian;
    const k = perKategori.get(w.kategori) || { kerugian: 0, kejadian: 0 };
    k.kerugian += w.kerugian;
    k.kejadian += 1;
    perKategori.set(w.kategori, k);
    const b = perBahan.get(w.bahanId || w.bahanNama) || {
      bahanId: w.bahanId,
      nama: w.bahanNama,
      satuan: w.satuan,
      jumlah: 0,
      kerugian: 0,
      kejadian: 0,
    };
    b.jumlah += w.jumlah;
    b.kerugian += w.kerugian;
    b.kejadian += 1;
    perBahan.set(w.bahanId || w.bahanNama, b);
  });
  return {
    kejadian: dalam.length,
    total: total,
    perKategori: perKategori,
    perBahan: [...perBahan.values()].sort((a, b) => b.kerugian - a.kerugian),
  };
}

// Nilai pemakaian (Rp) = jumlah dipakai x harga bahan saat ini.
// Dipakai untuk membandingkan waste dengan total pemakaian.
export function nilaiPemakaian(usage, petaBahan, hari) {
  if (!hari.length) return 0;
  const awal = hari[0];
  let total = 0;
  usage.forEach(function (u) {
    if (awalHari(u.tanggal) < awal) return;
    u.rincian.forEach(function (r) {
      const b = petaBahan.get(r.bahanId);
      total += r.jumlah * (b ? b.hargaPerSatuan : 0);
    });
  });
  return total;
}

// ------------------------------------------------------------
// STEP 10.5: deteksi anomali (z-score)
// ------------------------------------------------------------
// Anomali = hari dengan |z| >= AMBANG_Z. Data harus punya sebaran
// (SD > 0) dan minimal MIN.anomali hari.
export function deteksiAnomali(a, hari) {
  if (a.length < MIN.anomali) return { cukup: false, anomali: [], z: [] };
  const sd = stdev(a);
  if (!(sd > 0)) return { cukup: true, anomali: [], z: a.map(() => 0), sd: 0 };
  const z = zScores(a);
  const anomali = [];
  z.forEach(function (nilaiZ, i) {
    if (Math.abs(nilaiZ) >= AMBANG_Z) {
      anomali.push({
        indeks: i,
        hari: hari[i],
        nilai: a[i],
        z: nilaiZ,
        arah: nilaiZ > 0 ? "tinggi" : "rendah",
      });
    }
  });
  return { cukup: true, anomali: anomali, z: z, sd: sd, mean: mean(a) };
}

// ------------------------------------------------------------
// STEP 10.6: rata-rata bergerak
// ------------------------------------------------------------
export function rataBergerak(a, w) {
  return movingAverage(a, w);
}

// Arah tren dari dua nilai rata-rata bergerak (terakhir vs w hari sebelumnya)
export function arahTren(ma) {
  const valid = ma.filter((x) => x !== null);
  if (valid.length < 2) return null;
  const sekarang = valid[valid.length - 1];
  const dulu = valid[Math.max(0, valid.length - 8)];
  if (!(dulu > 0)) return null;
  const persen = ((sekarang - dulu) / dulu) * 100;
  if (Math.abs(persen) < 5) return { arah: "datar", persen: persen };
  return { arah: persen > 0 ? "naik" : "turun", persen: persen };
}

// ------------------------------------------------------------
// STEP 10.7: prakiraan (forecast)
// ------------------------------------------------------------
// Metode dipilih dari data:
//   - Kalau tren linear cukup kuat (R^2 >= 0,3): garis regresi linear.
//   - Kalau tidak: rata-rata 7 hari terakhir (datar). Ini lebih jujur
//     daripada memaksa garis tren dari data yang acak.
// Prakiraan tidak pernah negatif.
export function prakiraan(a, hariKe = HARI_PRAKIRAAN) {
  if (a.length < MIN.prakiraan) return null;
  const reg = linearRegression(a);
  const datar = mean(a.slice(-7));
  const pakaiTren = isFinite(reg.slope) && reg.r2 >= 0.3;
  const nilai = [];
  for (let i = 0; i < hariKe; i++) {
    const x = a.length + i;
    const f = pakaiTren ? reg.intercept + reg.slope * x : datar;
    nilai.push(Math.max(0, f));
  }
  const total = nilai.reduce((s, x) => s + x, 0);
  return {
    metode: pakaiTren ? "tren" : "rata7",
    slope: reg.slope,
    r2: reg.r2,
    nilai: nilai,
    total: total,
    rataHarian: total / hariKe,
  };
}

// Berapa hari stok cukup, berdasarkan rata-rata harian
export function sisaHari(stok, rataHarian) {
  if (!(rataHarian > 0)) return null;
  return stok / rataHarian;
}
