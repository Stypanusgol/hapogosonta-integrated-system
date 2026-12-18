// stats.js
// ============================================================
// Rumus statistik dasar (Probability & Statistics) yang dipakai
// dashboard dan halaman Analisis Statistik. Semua fungsi menerima
// array angka biasa, jadi gampang dites dan dipakai ulang.
// ============================================================

// Mean = jumlah semua nilai / banyak data
export function mean(a) {
  return a.reduce((s, x) => s + x, 0) / a.length;
}

// Median = nilai tengah setelah data diurutkan
export function median(a) {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Standar deviasi sampel (dibagi n-1)
export function stdev(a) {
  const m = mean(a);
  const jumlahKuadrat = a.reduce((s, x) => s + (x - m) ** 2, 0);
  return Math.sqrt(jumlahKuadrat / (a.length - 1));
}

// Varians sampel = kuadrat dari standar deviasi (dibagi n-1)
export function variance(a) {
  const m = mean(a);
  const jumlahKuadrat = a.reduce((s, x) => s + (x - m) ** 2, 0);
  return jumlahKuadrat / (a.length - 1);
}

// Modus = nilai yang paling sering muncul. Data desimal dibulatkan dulu
// (default 1 angka di belakang koma) supaya nilai yang hampir sama dihitung
// satu. Kalau tidak ada nilai yang berulang, daftar nilai dikembalikan kosong.
export function modus(a, desimal = 1) {
  const f = 10 ** desimal;
  const hitung = new Map();
  a.forEach((x) => {
    const k = Math.round(x * f) / f;
    hitung.set(k, (hitung.get(k) || 0) + 1);
  });
  let maks = 0;
  hitung.forEach((n) => {
    if (n > maks) maks = n;
  });
  if (maks < 2) return { nilai: [], frekuensi: 0 };
  const nilai = [...hitung]
    .filter(([, n]) => n === maks)
    .map(([k]) => k)
    .sort((x, y) => x - y);
  return { nilai: nilai, frekuensi: maks };
}

// Koefisien variasi (%) = SD / mean x 100
export function cv(a) {
  return (stdev(a) / mean(a)) * 100;
}

// Z-score tiap data = (nilai - mean) / SD
export function zScores(a) {
  const m = mean(a);
  const sd = stdev(a);
  return a.map((x) => (x - m) / sd);
}

// Regresi linear sederhana, x = 0,1,2,... (urutan hari)
// Mengembalikan kemiringan (slope), titik potong, dan R kuadrat.
export function linearRegression(y) {
  const n = y.length;
  const xs = [...Array(n).keys()];
  const mx = mean(xs);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (y[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2 };
}

// Rata-rata bergerak (window w). Data awal yang belum cukup = null.
export function movingAverage(a, w) {
  return a.map((_, i) => (i < w - 1 ? null : mean(a.slice(i - w + 1, i + 1))));
}
