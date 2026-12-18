// ============================================================
// service-worker.js — Roadside Coffee PWA
// ------------------------------------------------------------
// Tugas Service Worker ini CUMA soal "app shell" (HTML, CSS, JS,
// icon, font, gambar statis) supaya web bisa:
//   1. Diinstall sebagai aplikasi (syarat wajib PWA).
//   2. Tetap kebuka walau koneksi lambat/putus-putus.
//
// PENTING — yang SENGAJA TIDAK disentuh Service Worker ini:
//   - Semua request ke Firebase (Auth, Firestore, gstatic SDK)
//   - Semua request ke Cloudinary (upload/gambar menu dinamis)
//   - Semua request selain GET (POST/PUT dsb)
// supaya login admin, data real-time Firestore, dan upload
// gambar menu TETAP jalan normal seperti sebelum ada PWA ini.
// ============================================================

const SW_VERSION = "v32";
const STATIC_CACHE = `roadside-static-${SW_VERSION}`;
const RUNTIME_CACHE = `roadside-runtime-${SW_VERSION}`;

// Domain yang SENGAJA dilewatkan (bypass) dari Service Worker,
// biar Firebase Auth/Firestore & Cloudinary tetap real-time & apa
// adanya — tidak boleh ke-cache atau "ditahan" oleh SW.
const BYPASS_HOSTS = [
  "firestore.googleapis.com",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "www.googleapis.com",
  "firebaseinstallations.googleapis.com",
  "res.cloudinary.com",
  "api.cloudinary.com",
];

// App shell inti yang WAJIB kepasang di cache saat instalasi,
// supaya halaman-halaman utama tetap kebuka walau offline/lemot.
// (Hanya asset first-party / same-origin — CDN eksternal dicache
// belakangan lewat runtime cache, biar instalasi SW tidak gagal
// gara-gara satu CDN eksternal lambat/gagal diambil.)
const PRECACHE_URLS = [
  "/",
  "/welcome.html",
  "/menu.html",
  "/keranjang.html",
  "/qrcode.html",
  "/struk.html",
  "/manifest.webmanifest",

  "/css/welcome.css",
  "/css/menu.css",
  "/css/keranjang.css",
  "/css/qrcode.css",
  "/css/struk.css",
  "/css/tema-terang.css",

  "/js/firebase-config.js",
  "/js/welcome.js",
  "/js/menu.js",
  "/js/keranjang.js",
  "/js/qrcode.js",
  "/js/struk.js",
  "/js/load-menu.js",
  "/js/suhu-menu.js",
  "/js/load-kategori.js",
  "/js/pwa-install.js",
  "/js/tema.js",

  "/assets/img/logo-roadside.png",
  "/assets/img/logo-roadside-hitam.png",
  "/assets/img/bg-coffe.png",
  "/assets/img/panah.png",
  "/assets/audio/notif.MP3",

  "/icons/icon-72x72.png",
  "/icons/icon-96x96.png",
  "/icons/icon-128x128.png",
  "/icons/icon-144x144.png",
  "/icons/icon-152x152.png",
  "/icons/icon-192x192.png",
  "/icons/icon-384x384.png",
  "/icons/icon-512x512.png",
  "/icons/maskable-icon-192x192.png",
  "/icons/maskable-icon-512x512.png",
  "/icons/apple-touch-icon.png",
];

// ------------------------------------------------------------
// INSTALL — precache app shell.
// Dipakai { cache: "reload" } biar SW selalu ambil versi terbaru
// dari network waktu instalasi, bukan dari HTTP cache browser.
// ------------------------------------------------------------
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(async (cache) => {
      // addAll akan gagal total kalau SATU saja gagal, jadi kita
      // ambil satu-satu dan lewati yang gagal (misal file belum
      // ada di sebagian deploy) supaya instalasi SW tetap sukses.
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const req = new Request(url, { cache: "reload" });
            const res = await fetch(req);
            if (res && res.ok) {
              await cache.put(url, res);
            }
          } catch (err) {
            console.warn("[SW] gagal precache:", url, err);
          }
        }),
      );
    }),
  );
  // Jangan tunggu tab lama ditutup — SW baru langsung siap dipakai
  // saat "aktivasi" (dikontrol lewat pesan SKIP_WAITING dari halaman).
  self.skipWaiting();
});

// ------------------------------------------------------------
// ACTIVATE — bersihkan cache versi lama.
// ------------------------------------------------------------
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Halaman bisa kirim { type: "SKIP_WAITING" } supaya SW baru
// langsung aktif tanpa nunggu semua tab ditutup (dipakai pwa-install.js
// saat mendeteksi update tersedia).
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// ------------------------------------------------------------
// FETCH — router strategi cache.
// ------------------------------------------------------------
self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Cuma tangani GET. POST/PUT (mis. submit form / upload) lewatin
  // apa adanya ke network supaya nggak ganggu logika aplikasi.
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Lewatin (bypass) total request ke Firebase & Cloudinary — biar
  // Auth, Firestore real-time, dan upload gambar tetap 100% asli,
  // tidak dicampuri Service Worker sama sekali.
  if (BYPASS_HOSTS.some((host) => url.hostname === host)) {
    return;
  }

  // Navigasi antar halaman (klik link / ketik URL) → Network First,
  // supaya konten selalu terbaru saat online, tapi tetap kebuka
  // dari cache saat offline/koneksi jelek.
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  // Asset statis first-party (css/js/gambar/icon/font lokal) →
  // Cache First, karena isinya jarang berubah & biar super cepat.
  if (
    url.origin === self.location.origin &&
    /\.(css|js|png|jpg|jpeg|webp|svg|ico|mp3|woff2?|ttf)$/i.test(url.pathname)
  ) {
    event.respondWith(cacheFirst(request));
    return;
  }

  // Font & library eksternal (Google Fonts, cdnfonts, FontAwesome,
  // html2canvas) → Stale-While-Revalidate: langsung kasih dari
  // cache biar cepat, sambil diam-diam update ke versi terbaru
  // di background buat kunjungan berikutnya.
  if (
    url.hostname.includes("fonts.googleapis.com") ||
    url.hostname.includes("fonts.gstatic.com") ||
    url.hostname.includes("fonts.cdnfonts.com") ||
    url.hostname.includes("cdnjs.cloudflare.com")
  ) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Default lainnya (mis. request same-origin lain-lain) → Network
  // First dengan fallback cache, biar tetap aman kalau offline.
  event.respondWith(networkFirst(request));
});

// ------------------------------------------------------------
// Strategi: Cache First
// ------------------------------------------------------------
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    // { cache: "no-store" } WAJIB di sini -- tanpa ini, fetch() masih
    // boleh dijawab dari HTTP cache browser (lihat header Cache-Control
    // max-age=86400 buat .css/.js di firebase.json), jadi cache SW versi
    // baru bisa ke-isi ulang dengan file LAMA yang masih nyangkut di
    // HTTP cache, walau nama cache Cache Storage-nya udah berubah (v2).
    const response = await fetch(request, { cache: "no-store" });
    if (response && response.ok) {
      const cache = await caches.open(STATIC_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Kalau offline total dan belum sempat ke-cache, ya sudah —
    // browser yang akan tampilkan error normal buat asset ini.
    throw err;
  }
}

// ------------------------------------------------------------
// Strategi: Network First (dengan fallback ke cache & ke welcome.html)
// ------------------------------------------------------------
async function networkFirst(request) {
  try {
    // Sama seperti cacheFirst -- paksa ke server, jangan ke HTTP cache.
    const response = await fetch(request, { cache: "no-store" });
    if (response && response.ok) {
      const cache = await caches.open(RUNTIME_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;

    // Fallback terakhir buat navigasi halaman: tampilkan welcome.html
    // dari cache dari pada layar putih/error browser waktu offline.
    if (request.mode === "navigate") {
      const fallback = await caches.match("/welcome.html");
      if (fallback) return fallback;
    }
    throw err;
  }
}

// ------------------------------------------------------------
// Strategi: Stale While Revalidate
// ------------------------------------------------------------
async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);

  const networkFetch = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => cached);

  return cached || networkFetch;
}
