// pwa.js
// ============================================================
// Mendaftarkan service worker dan menampilkan tombol "Pasang
// aplikasi". Cukup dimuat dengan:
//   <script src="/js/core/pwa.js" defer></script>
// ============================================================

(function () {
  // 1) Service worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(function (e) {
        console.warn("[PWA] Gagal mendaftarkan service worker:", e);
      });
    });
  }

  // 2) Tombol pasang
  var KUNCI_TUTUP = "smartstock_pwa_tutup";
  var promptTertunda = null;
  var tombol = null;

  function sudahTerpasang() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function sudahDitutup() {
    try { return !!localStorage.getItem(KUNCI_TUTUP); } catch (e) { return false; }
  }

  function buatTombol(teks, aksi) {
    if (tombol || sudahTerpasang() || sudahDitutup()) return;
    tombol = document.createElement("div");
    tombol.setAttribute("role", "dialog");
    tombol.style.cssText =
      "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(16px + env(safe-area-inset-bottom,0px));" +
      "z-index:99999;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);" +
      "background:#226847;color:#fff;padding:10px 12px 10px 16px;border-radius:14px;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.25);font:600 14px system-ui,sans-serif;";
    var span = document.createElement("span");
    span.textContent = teks;
    tombol.appendChild(span);

    if (aksi) {
      var pasang = document.createElement("button");
      pasang.type = "button";
      pasang.textContent = "Pasang";
      pasang.style.cssText =
        "border:0;border-radius:9px;padding:8px 14px;background:#fff;color:#226847;font:700 14px system-ui,sans-serif;cursor:pointer;";
      pasang.addEventListener("click", aksi);
      tombol.appendChild(pasang);
    }

    var tutup = document.createElement("button");
    tutup.type = "button";
    tutup.setAttribute("aria-label", "Tutup");
    tutup.textContent = "\u00d7";
    tutup.style.cssText =
      "border:0;background:transparent;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:0 4px;";
    tutup.addEventListener("click", function () {
      try { localStorage.setItem(KUNCI_TUTUP, "1"); } catch (e) {}
      hilangkan();
    });
    tombol.appendChild(tutup);
    document.body.appendChild(tombol);
  }

  function hilangkan() {
    if (tombol) { tombol.remove(); tombol = null; }
  }

  // Chrome / Edge / Android
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    promptTertunda = e;
    buatTombol("Pasang SmartStock di perangkat Anda", function () {
      if (!promptTertunda) return;
      promptTertunda.prompt();
      promptTertunda.userChoice.finally(function () {
        promptTertunda = null;
        hilangkan();
      });
    });
  });

  window.addEventListener("appinstalled", function () {
    promptTertunda = null;
    hilangkan();
  });

  // iPhone / iPad (Safari tidak punya prompt otomatis)
  window.addEventListener("load", function () {
    var ua = navigator.userAgent;
    var iOS = /iphone|ipad|ipod/i.test(ua);
    var safari = /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
    if (iOS && safari) {
      buatTombol("Untuk memasang: tekan Bagikan, lalu \u201cTambah ke Layar Utama\u201d", null);
    }
  });
})();
