// splash.js
// ============================================================
// Pastikan splash screen (index.html) tampil sekali setiap
// SmartStock dibuka. Dipanggil di awal halaman login dan semua
// halaman yang dijaga auth-guard.js.
//
// - Sesi baru (tab/aplikasi baru dibuka) -> arahkan ke splash,
//   lalu splash mengembalikan ke halaman yang dibuka tadi.
// - Pindah antar halaman di sesi yang sama -> tidak diputar lagi.
// ============================================================

const KUNCI = "smartstock_splash_selesai"; // sama dengan di index.html

// true = sedang dialihkan ke splash (hentikan proses halaman ini)
export function pastikanSplash() {
  try {
    if (sessionStorage.getItem(KUNCI)) return false;
  } catch (e) {
    return false; // storage diblokir: lewati splash, jangan sampai looping
  }
  const lokasi = window.location.pathname + window.location.search;
  const next = /^\/pages\/[A-Za-z0-9_-]+\.html/.test(lokasi)
    ? "?next=" + encodeURIComponent(lokasi + window.location.hash)
    : "";
  window.location.replace("/index.html" + next);
  return true;
}
