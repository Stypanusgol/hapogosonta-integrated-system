// sw.js — Service worker SmartStock
// Ubah VERSI kalau ingin memaksa semua cache lama dibuang.
const VERSI = "v13";
const CACHE_SHELL = `smartstock-shell-${VERSI}`;
const CACHE_ASET = `smartstock-aset-${VERSI}`;
const CACHE_CDN = `smartstock-cdn-${VERSI}`;
const SEMUA_CACHE = [CACHE_SHELL, CACHE_ASET, CACHE_CDN];

// File minimal agar aplikasi bisa terbuka saat offline
const PRECACHE = [
  "/offline.html",
  "/manifest.webmanifest",
  "/assets/icons/icon-192.png",
  "/assets/icons/icon-512.png",
  "/assets/font/fonts.css",
  "/css/app.css",
  "/css/login.css",
  "/pages/login.html",
];

// Library pihak ketiga (Firebase SDK, Chart.js, font, ikon, dll.)
const HOST_CDN = [
  "www.gstatic.com",
  "cdnjs.cloudflare.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_SHELL)
      .then((cache) =>
        Promise.all(PRECACHE.map((u) => cache.add(u).catch(() => {}))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((nama) =>
        Promise.all(
          nama
            .filter(
              (n) => n.startsWith("smartstock-") && !SEMUA_CACHE.includes(n),
            )
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function bolehDisimpan(res) {
  return res && (res.ok || res.type === "opaque");
}

// Network-first: ambil terbaru; kalau offline pakai cache
async function networkFirst(req, namaCache) {
  const cache = await caches.open(namaCache);
  try {
    const res = await fetch(req);
    if (bolehDisimpan(res)) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    throw e;
  }
}

// Cache-first: untuk gambar/font yang jarang berubah
async function cacheFirst(req, namaCache) {
  const cache = await caches.open(namaCache);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (bolehDisimpan(res)) cache.put(req, res.clone());
  return res;
}

// Stale-while-revalidate: cepat dari cache, diperbarui di belakang layar
async function staleWhileRevalidate(req, namaCache) {
  const cache = await caches.open(namaCache);
  const cached = await cache.match(req);
  const jaringan = fetch(req)
    .then((res) => {
      if (bolehDisimpan(res)) cache.put(req, res.clone());
      return res;
    })
    .catch(() => null);
  return cached || (await jaringan) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.headers.has("range")) return; // video splash: biarkan browser menangani

  const url = new URL(req.url);

  // Pihak ketiga yang aman di-cache
  if (HOST_CDN.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req, CACHE_CDN));
    return;
  }

  // Selain origin sendiri (Firestore, Auth, dsb.) -> jangan disentuh
  if (url.origin !== self.location.origin) return;

  // Jangan cache service worker sendiri
  if (url.pathname === "/sw.js") return;

  // Pindah halaman
  if (req.mode === "navigate") {
    event.respondWith(
      networkFirst(req, CACHE_SHELL).catch(
        async () => (await caches.match("/offline.html")) || Response.error(),
      ),
    );
    return;
  }

  // Video: tidak di-cache (besar)
  if (/\.(mp4|webm)$/i.test(url.pathname)) return;

  // Gambar & font
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(req, CACHE_ASET));
    return;
  }

  // CSS / JS / lainnya: selalu coba versi terbaru dulu
  event.respondWith(networkFirst(req, CACHE_SHELL));
});
