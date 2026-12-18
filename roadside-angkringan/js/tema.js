/* ============================================================
   Roadside — tema.js
   Mode tampilan Gelap (bawaan, coklat) / Terang (hijau-putih).
   Ditiru dari sistem preferensi SmartStock:
     - pilihan disimpan di perangkat (localStorage)
     - "gelap" | "terang" | "sistem"  (bawaan: gelap)
   Dipakai di halaman pelanggan DAN admin/kasir.

   PENTING: file ini dipasang di <head> sebagai script biasa
   (bukan type="module") supaya tema langsung terpasang sebelum
   halaman tergambar -> tidak ada layar berkedip.
   <script src="/js/tema.js"></script>
   ============================================================ */
(function () {
  "use strict";

  var KUNCI = "roadside:tema";
  var BAWAAN = "gelap";
  var VALID = ["gelap", "terang", "sistem"];
  var WARNA_BAR = { gelap: "#170f0a", terang: "#f3f8f4" };

  var NAMA = { gelap: "Gelap", terang: "Terang", sistem: "Ikuti perangkat" };
  var IKON = {
    gelap: "fa-moon",
    terang: "fa-sun",
    sistem: "fa-circle-half-stroke",
  };

  /* ---------- baca / simpan ---------- */
  function baca() {
    try {
      var v = localStorage.getItem(KUNCI);
      return VALID.indexOf(v) > -1 ? v : BAWAAN;
    } catch (e) {
      return BAWAAN;
    }
  }

  function efektif(pilihan) {
    if (pilihan === "sistem") {
      return window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: light)").matches
        ? "terang"
        : "gelap";
    }
    return pilihan;
  }

  function terapkan(pilihan) {
    var e = efektif(pilihan);
    var root = document.documentElement;
    root.setAttribute("data-tema", e);
    // Mode gelap = tampilan asli (tidak diubah). color-scheme hanya
    // dipasang untuk terang, supaya scrollbar & dropdown bawaan browser terang.
    root.style.colorScheme = e === "terang" ? "light" : "";

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", WARNA_BAR[e]);

    gantiLogo(e);
  }

  // Logo asli berwarna krem (hanya terlihat di latar gelap). Di tema terang
  // dipakai versi hitamnya. Hanya logo header/sidebar; logo di kertas struk
  // tidak disentuh.
  var LOGO_GELAP = "logo-roadside.png";
  var LOGO_TERANG = "/assets/img/logo-roadside-hitam.png";
  function gantiLogo(e) {
    if (!document.body) return; // dipanggil lagi saat DOMContentLoaded
    var daftar = document.querySelectorAll(".topbar-logo, .sidebar-brand img");
    for (var i = 0; i < daftar.length; i++) {
      var img = daftar[i];
      var asli = img.getAttribute("data-logo-asli");
      if (!asli) {
        asli = img.getAttribute("src") || "";
        if (asli.indexOf(LOGO_GELAP) === -1) continue; // bukan logo Roadside
        img.setAttribute("data-logo-asli", asli);
      }
      // sidebar admin berlatar hijau tua -> logo krem asli tetap dipakai
      var dalamSidebar = !!img.closest(".sidebar");
      img.setAttribute(
        "src",
        e === "terang" && !dalamSidebar ? LOGO_TERANG : asli,
      );
    }
  }

  function simpan(pilihan) {
    if (VALID.indexOf(pilihan) === -1) pilihan = BAWAAN;
    try {
      localStorage.setItem(KUNCI, pilihan);
    } catch (e) {
      /* mode privat / penyimpanan penuh: tema tetap berlaku di sesi ini */
    }
    terapkan(pilihan);
    segarkanUI();
    return pilihan;
  }

  // Terapkan secepat mungkin (sebelum <body> ada)
  terapkan(baca());

  // meta theme-color baru ada setelah <head> selesai dibaca -> ulangi
  document.addEventListener("DOMContentLoaded", function () {
    terapkan(baca());
    pasangUI();
  });

  // Ikuti perubahan pengaturan perangkat (kalau pilih "Ikuti perangkat")
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: light)");
    var onMq = function () {
      if (baca() === "sistem") {
        terapkan("sistem");
        segarkanUI();
      }
    };
    if (mq.addEventListener) mq.addEventListener("change", onMq);
    else if (mq.addListener) mq.addListener(onMq);
  }

  // Sinkron antar tab / jendela
  window.addEventListener("storage", function (ev) {
    if (ev.key === KUNCI) {
      terapkan(baca());
      segarkanUI();
    }
  });

  /* ============================================================
     UI — dipasang otomatis, tanpa perlu ubah HTML tiap halaman
       Admin / kasir : kotak "Tampilan" di sidebar (atas Logout)
       Pelanggan     : tombol bulat di topbar + menu pilihan
     ============================================================ */
  var tombolPelanggan = null;
  var menuPelanggan = null;
  var segAdmin = null;

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function pasangUI() {
    if (document.getElementById("temaUIPasang")) return;

    var logout = document.querySelector(".sidebar .btn-logout");
    if (logout) {
      pasangAdmin(logout);
    } else {
      var sisi = document.querySelector(".topbar .topbar-side");
      if (sisi) pasangPelanggan(sisi);
    }
    segarkanUI();
  }

  /* ---------- Admin: segmented control di sidebar ---------- */
  function pasangAdmin(logout) {
    var box = el("div", "tema-box");
    box.id = "temaUIPasang";
    box.appendChild(el("p", "tema-box-judul", "Tampilan"));

    segAdmin = el("div", "tema-seg");
    segAdmin.setAttribute("role", "radiogroup");
    segAdmin.setAttribute("aria-label", "Tema tampilan");

    VALID.forEach(function (v) {
      var b = el(
        "button",
        "tema-seg-btn",
        '<i class="fa-solid ' +
          IKON[v] +
          '" aria-hidden="true"></i><span>' +
          (v === "sistem" ? "Auto" : NAMA[v]) +
          "</span>",
      );
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("data-tema-pilih", v);
      b.title = NAMA[v];
      b.addEventListener("click", function () {
        simpan(v);
      });
      segAdmin.appendChild(b);
    });

    box.appendChild(segAdmin);
    logout.parentNode.insertBefore(box, logout);
  }

  /* ---------- Pelanggan: tombol bulat + menu ---------- */
  function pasangPelanggan(sisi) {
    tombolPelanggan = el("button", "tema-btn", "");
    tombolPelanggan.id = "temaUIPasang";
    tombolPelanggan.type = "button";
    tombolPelanggan.setAttribute("aria-haspopup", "menu");
    tombolPelanggan.setAttribute("aria-expanded", "false");
    tombolPelanggan.setAttribute("aria-label", "Ubah tema tampilan");
    sisi.appendChild(tombolPelanggan);

    tombolPelanggan.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (menuPelanggan) tutupMenu();
      else bukaMenu();
    });
  }

  function bukaMenu() {
    menuPelanggan = el("div", "tema-menu");
    menuPelanggan.setAttribute("role", "menu");
    menuPelanggan.appendChild(el("p", "tema-menu-judul", "Tampilan"));

    VALID.forEach(function (v) {
      var b = el(
        "button",
        "tema-menu-item",
        '<i class="fa-solid ' +
          IKON[v] +
          ' tema-menu-ikon" aria-hidden="true"></i>' +
          '<span class="tema-menu-nama">' +
          NAMA[v] +
          "</span>" +
          '<i class="fa-solid fa-check tema-menu-cek" aria-hidden="true"></i>',
      );
      b.type = "button";
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("data-tema-pilih", v);
      b.addEventListener("click", function (ev) {
        ev.stopPropagation();
        simpan(v);
        tutupMenu();
      });
      menuPelanggan.appendChild(b);
    });

    document.body.appendChild(menuPelanggan);
    posisiMenu();
    segarkanUI();
    tombolPelanggan.setAttribute("aria-expanded", "true");

    setTimeout(function () {
      document.addEventListener("click", tutupMenuLuar);
      document.addEventListener("keydown", tutupMenuEsc);
      window.addEventListener("resize", tutupMenu);
      window.addEventListener("scroll", tutupMenu, { passive: true });
    }, 0);
  }

  function posisiMenu() {
    if (!menuPelanggan || !tombolPelanggan) return;
    var r = tombolPelanggan.getBoundingClientRect();
    var lebar = menuPelanggan.offsetWidth || 200;
    var kiri = r.left;
    // kalau tombol ada di sisi kanan layar, rata kanan
    if (r.left + lebar > window.innerWidth - 12) {
      kiri = r.right - lebar;
    }
    kiri = Math.max(12, Math.min(kiri, window.innerWidth - lebar - 12));
    menuPelanggan.style.top = r.bottom + 8 + "px";
    menuPelanggan.style.left = kiri + "px";
  }

  function tutupMenuLuar(ev) {
    if (menuPelanggan && !menuPelanggan.contains(ev.target)) tutupMenu();
  }
  function tutupMenuEsc(ev) {
    if (ev.key === "Escape") tutupMenu();
  }
  function tutupMenu() {
    if (menuPelanggan) {
      menuPelanggan.remove();
      menuPelanggan = null;
    }
    if (tombolPelanggan) tombolPelanggan.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", tutupMenuLuar);
    document.removeEventListener("keydown", tutupMenuEsc);
    window.removeEventListener("resize", tutupMenu);
    window.removeEventListener("scroll", tutupMenu);
  }

  /* ---------- sinkron tampilan tombol dengan pilihan ---------- */
  function segarkanUI() {
    var p = baca();

    if (tombolPelanggan) {
      var e = efektif(p);
      tombolPelanggan.innerHTML =
        '<i class="fa-solid ' +
        (e === "terang" ? "fa-sun" : "fa-moon") +
        '" aria-hidden="true"></i>';
      tombolPelanggan.title = "Tema: " + NAMA[p];
    }

    var semua = document.querySelectorAll("[data-tema-pilih]");
    for (var i = 0; i < semua.length; i++) {
      var aktif = semua[i].getAttribute("data-tema-pilih") === p;
      semua[i].classList.toggle("aktif", aktif);
      semua[i].setAttribute("aria-checked", aktif ? "true" : "false");
    }
  }

  /* ---------- API publik (kalau perlu dipanggil dari JS lain) ---------- */
  window.RoadsideTema = {
    baca: baca,
    efektif: function () {
      return efektif(baca());
    },
    atur: simpan,
  };
})();
