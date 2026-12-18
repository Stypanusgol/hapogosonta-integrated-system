// ============================================================
//  suhu-menu.js — aturan suhu & harga, dipakai bersama oleh
//  Kelola Menu, Kasir, dan menu.html pelanggan.
// ============================================================

// Suhu apa saja yang dijual untuk satu menu.
// Data lama bersuhu "Panas" tapi punya harga Dingin dianggap dua-duanya.
export function suhuTersedia(item) {
  if (item.suhu === "Dingin") return ["Dingin"];
  if (item.suhu === "Panas & Dingin" || Number(item.hargaDingin) > 0) {
    return ["Panas", "Dingin"];
  }
  return ["Panas"];
}

export function hargaSesuaiSuhu(item, suhu) {
  if (suhu === "Dingin" && Number(item.hargaDingin) > 0) {
    return Number(item.hargaDingin);
  }
  return Number(item.harga) || 0;
}

// 22000 -> "22.000"
export function formatRibuan(angka) {
  return Number(angka || 0).toLocaleString("id-ID");
}

// Satu baris: (ikon) Panas Rp 22.000 — warna diatur CSS .harga-suhu
export function barisHargaHtml(item, suhu) {
  const dingin = suhu === "Dingin";
  return (
    '<span class="harga-suhu ' +
    (dingin ? "dingin" : "panas") +
    '"><i class="fa-solid ' +
    (dingin ? "fa-snowflake" : "fa-fire") +
    '"></i> ' +
    suhu +
    " Rp " +
    formatRibuan(hargaSesuaiSuhu(item, suhu)) +
    "</span>"
  );
}

// Harga saja, tanpa tulisan/ikon Panas-Dingin (dipakai kartu menu pelanggan).
// Suhu tetap ditentukan toggle Panas/Dingin, jadi harga yang tampil
// otomatis harga varian yang sedang aktif.
export function hargaSaja(item, suhu) {
  return (
    '<span class="harga-suhu">Rp ' +
    formatRibuan(hargaSesuaiSuhu(item, suhu)) +
    "</span>"
  );
}
