// ============================================================
// pwa-install.js — Modul "Install App" Roadside Coffee
// ------------------------------------------------------------
// Isinya:
//   1. Registrasi Service Worker (+ auto-update kalau ada versi baru)
//   2. Tombol mengambang "Install Aplikasi" (cuma muncul kalau
//      browser mendukung instalasi via beforeinstallprompt)
//   3. Popup ajakan install yang muncul otomatis sekali
//   4. Deteksi otomatis kalau app SUDAH berjalan sebagai PWA
//      (display-mode: standalone) → tombol & popup disembunyikan
//
// Cara pakai: tinggal import & panggil initPwaInstall() sekali di
// halaman yang mau punya tombol/popup install (biasanya cukup di
// welcome.html buat customer & dashboard.html buat admin).
// Halaman lain cukup panggil registerServiceWorker() saja lewat
// <script type="module"> kecil di HTML masing-masing (lihat
// snippet yang ditambahkan di tiap file .html).
// ============================================================

const LS_KEY_DISMISSED = "roadside_pwa_popup_dismissed";
const LS_KEY_INSTALLED = "roadside_pwa_installed";

let deferredPrompt = null; // nampung event beforeinstallprompt

// ------------------------------------------------------------
// 1. Registrasi Service Worker
// ------------------------------------------------------------
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/service-worker.js")
      .then((reg) => {
        // Kalau ada Service Worker versi baru ke-deteksi, langsung
        // suruh dia aktif (skipWaiting) begitu selesai di-install,
        // supaya user selalu pakai versi terbaru tanpa perlu uninstall.
        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener("statechange", () => {
            if (
              newWorker.state === "installed" &&
              navigator.serviceWorker.controller
            ) {
              newWorker.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });
      })
      .catch((err) => {
        console.warn("[PWA] Registrasi Service Worker gagal:", err);
      });
  });
}

// ------------------------------------------------------------
// Util: apakah app SEDANG berjalan dalam mode standalone
// (sudah diinstall & dibuka dari icon, bukan dari browser tab)
// ------------------------------------------------------------
function cekModeStandalone() {
  const standaloneMedia = window.matchMedia(
    "(display-mode: standalone)",
  ).matches;
  // iOS Safari punya properti khusus, belum support matchMedia display-mode
  const iosStandalone = window.navigator.standalone === true;
  return standaloneMedia || iosStandalone;
}

// ------------------------------------------------------------
// 2 & 3. Tombol Install + Popup ajakan install
// ------------------------------------------------------------
export function initPwaInstall() {
  registerServiceWorker();

  // Kalau app udah jalan sebagai PWA (standalone), nggak perlu
  // nampilin apa-apa soal install — langsung berhenti di sini.
  if (cekModeStandalone()) {
    localStorage.setItem(LS_KEY_INSTALLED, "1");
    return;
  }

  // Kalau browser sebelumnya udah pernah kasih tau app ini SUDAH
  // diinstall (event appinstalled), jangan ganggu user lagi.
  if (localStorage.getItem(LS_KEY_INSTALLED) === "1") {
    return;
  }

  const tombolInstall = buatTombolInstall();
  const popupInstall = buatPopupInstall();
  document.body.appendChild(tombolInstall);
  document.body.appendChild(popupInstall);

  // Browser (Chrome/Edge/Android) akan nembak event ini kalau
  // situs ini MEMENUHI syarat installable (manifest valid, SW
  // aktif, disajikan via HTTPS, dsb). Sebelum event ini nembak,
  // tombol & popup tetap disembunyikan (sesuai requirement).
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault(); // cegah mini-infobar bawaan browser
    deferredPrompt = event;

    tombolInstall.classList.add("pwa-install-btn--show");

    // Tampilkan popup ajakan sekali aja per browser (bukan tiap
    // buka halaman baru), pakai localStorage sebagai penanda.
    const sudahDismiss = localStorage.getItem(LS_KEY_DISMISSED) === "1";
    if (!sudahDismiss) {
      // Delay dikit biar nggak "nge-jump-scare" pas halaman baru kebuka.
      setTimeout(() => popupInstall.classList.add("pwa-popup--show"), 1200);
    }
  });

  tombolInstall.addEventListener("click", () =>
    trigerInstall(tombolInstall, popupInstall),
  );

  popupInstall
    .querySelector(".pwa-popup__btn-install")
    .addEventListener("click", () =>
      trigerInstall(tombolInstall, popupInstall),
    );

  popupInstall
    .querySelector(".pwa-popup__btn-nanti")
    .addEventListener("click", () => {
      localStorage.setItem(LS_KEY_DISMISSED, "1");
      tutupPopup(popupInstall);
    });

  popupInstall
    .querySelector(".pwa-popup__close")
    .addEventListener("click", () => {
      localStorage.setItem(LS_KEY_DISMISSED, "1");
      tutupPopup(popupInstall);
    });

  // Begitu app SELESAI diinstall (baik dari tombol kita atau dari
  // menu browser sendiri), sembunyikan tombol+popup selamanya.
  window.addEventListener("appinstalled", () => {
    localStorage.setItem(LS_KEY_INSTALLED, "1");
    localStorage.removeItem(LS_KEY_DISMISSED);
    sembunyikanTombol(tombolInstall);
    tutupPopup(popupInstall);
    deferredPrompt = null;
  });
}

async function trigerInstall(tombolInstall, popupInstall) {
  tutupPopup(popupInstall);

  if (!deferredPrompt) return;

  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;

  if (outcome === "accepted") {
    sembunyikanTombol(tombolInstall);
  } else {
    // User pilih "Cancel" di prompt native — tombol tetap ada
    // biar bisa dicoba lagi nanti, tapi prompt cuma bisa dipakai
    // sekali, jadi kita reset deferredPrompt.
  }
  deferredPrompt = null;
}

function sembunyikanTombol(tombolInstall) {
  tombolInstall.classList.remove("pwa-install-btn--show");
  tombolInstall.classList.add("pwa-install-btn--hide");
}

function tutupPopup(popupInstall) {
  popupInstall.classList.remove("pwa-popup--show");
}

// ------------------------------------------------------------
// Bikin elemen tombol install (floating action button)
// ------------------------------------------------------------
function buatTombolInstall() {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pwa-install-btn";
  btn.setAttribute("aria-label", "Install Aplikasi Roadside");
  btn.innerHTML = `
    <i class="fa-solid fa-download pwa-install-btn__icon" aria-hidden="true"></i>
    <span>Install Aplikasi</span>
  `;
  return btn;
}

// ------------------------------------------------------------
// Bikin elemen popup ajakan install
// ------------------------------------------------------------
function buatPopupInstall() {
  const wrap = document.createElement("div");
  wrap.className = "pwa-popup";
  wrap.innerHTML = `
    <div class="pwa-popup__card" role="dialog" aria-live="polite" aria-label="Ajakan install aplikasi">
      <button type="button" class="pwa-popup__close" aria-label="Tutup">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
      <div class="pwa-popup__icon">
        <img src="/icons/icon-96x96.png" alt="Roadside" width="48" height="48" />
      </div>
      <p class="pwa-popup__judul">☕ Roadside Coffee</p>
      <p class="pwa-popup__desc">
        Install aplikasi ini biar lebih cepat diakses,
        kayak aplikasi Android beneran.
      </p>
      <div class="pwa-popup__aksi">
        <button type="button" class="pwa-popup__btn-install">Install Sekarang</button>
        <button type="button" class="pwa-popup__btn-nanti">Nanti</button>
      </div>
    </div>
  `;
  return wrap;
}
