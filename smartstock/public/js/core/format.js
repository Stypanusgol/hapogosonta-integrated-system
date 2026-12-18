// format.js
// ============================================================
// Helper format angka/tanggal gaya Indonesia (koma desimal,
// titik pemisah ribuan). Dipakai semua halaman.
// ============================================================

const nf0 = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

// 1250000 -> "Rp 1.250.000"
export function rp(n) {
  return "Rp " + nf0.format(Math.round(n));
}

// 4.2 -> "4,2" (jumlah desimal bisa diatur)
export function num(n, desimal = 1) {
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: desimal,
    maximumFractionDigits: desimal,
  }).format(n);
}

// Ubah gram/ml besar jadi kg/L biar mudah dibaca: 12000 g -> "12,0 kg"
export function qty(nilai, satuan) {
  if (satuan === "g" && nilai >= 1000) return num(nilai / 1000, 1) + " kg";
  if (satuan === "ml" && nilai >= 1000) return num(nilai / 1000, 1) + " L";
  return nf0.format(Math.round(nilai)) + " " + satuan;
}

// "15 Nov"
export function tanggalPendek(d) {
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

// "Min, 15 Nov 2026"
export function tanggalPanjang(d) {
  return d.toLocaleDateString("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// "Nov 2026"
export function periodeBulan(d) {
  return d.toLocaleDateString("id-ID", { month: "short", year: "numeric" });
}
