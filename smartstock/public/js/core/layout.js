// layout.js
// ============================================================
// Kerangka halaman (sidebar + topbar) yang dipakai semua halaman
// setelah login. Cara pakai di halaman:
//
//   <aside id="sidebar"></aside>
//   <header id="topbar"></header>
//
//   renderShell({ aktif: "dashboard", user, profil });
//
// Menu yang halamannya belum dibuat otomatis menampilkan
// notifikasi "segera hadir" saat diklik. Kalau halaman baru
// sudah jadi, tambahkan id-nya ke HALAMAN_TERSEDIA.
// ============================================================

import { keluarRoadside } from "./roadside-auth.js";
import { mulaiSinkronLatar } from "./sinkron-latar.js";
import "./preferensi.js"; // menerapkan tema & preferensi tampilan di semua halaman
import { auth, db } from "./firebase-config.js";
import { signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { tanggalPanjang, periodeBulan } from "./format.js";

// ownerSaja: true -> menu hanya tampil untuk role owner. Ini hanya
// menyembunyikan menu di tampilan, bukan pengaman data (pengaman data
// tetap di firestore.rules).
const MENU = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: "fa-house",
    href: "dashboard.html",
  },
  {
    id: "keuangan",
    label: "Keuangan",
    icon: "fa-money-bill-trend-up",
    href: "keuangan.html",
    ownerSaja: true, // staff tidak melihat menu ini
  },
  {
    id: "bahan-baku",
    label: "Bahan Baku",
    icon: "fa-box-open",
    href: "bahan-baku.html",
  },
  {
    id: "resep-menu",
    label: "Resep & Menu",
    icon: "fa-book-open",
    href: "resep-menu.html",
  },
  {
    id: "stock-in",
    label: "Pembelian (Stock In)",
    icon: "fa-cart-shopping",
    href: "stock-in.html",
  },
  {
    id: "stock-usage",
    label: "Penggunaan (Stock Usage)",
    icon: "fa-mug-hot",
    href: "stock-usage.html",
  },
  {
    id: "waste",
    label: "Waste Management",
    icon: "fa-trash-can",
    href: "waste.html",
  },
  {
    id: "stock-opname",
    label: "Stock Opname",
    icon: "fa-clipboard-check",
    href: "stock-opname.html",
  },
  {
    id: "analisis",
    label: "Analisis Statistik",
    icon: "fa-chart-column",
    href: "analisis.html",
  },
  {
    id: "laporan",
    label: "Laporan",
    icon: "fa-file-lines",
    href: "laporan.html",
    ownerSaja: true, // staff tidak melihat menu ini
  },
  {
    id: "pengaturan",
    label: "Pengaturan",
    icon: "fa-gear",
    href: "pengaturan.html",
  },
];

// Tambahkan id halaman di sini begitu file HTML-nya sudah dibuat
const HALAMAN_TERSEDIA = new Set([
  "dashboard",
  "keuangan",
  "bahan-baku",
  "resep-menu",
  "stock-in",
  "stock-usage",
  "waste",
  "stock-opname",
  "analisis",
  "laporan",
  "pengaturan",
]);

// Nama cadangan, dipakai sampai nama toko dari dokumen shops/{shopId} terbaca
// (atau kalau owner belum mengisi nama toko di Pengaturan)
const NAMA_TOKO_SEMENTARA = "Toko Anda";

const LOGO_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15"></path><path d="M5 19c3-4 6-7 10-9"></path></svg>';

// ------------------------------------------------------------
// Toast kecil di bawah layar
// ------------------------------------------------------------
let timerToast = null;
export function tampilkanToast(pesan) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = pesan;
  el.classList.add("show");
  clearTimeout(timerToast);
  timerToast = setTimeout(function () {
    el.classList.remove("show");
  }, 2600);
}

// ------------------------------------------------------------
// Render sidebar + topbar
// ------------------------------------------------------------
export function renderShell({ aktif, user, profil }) {
  // Sinkronisasi stok dari pesanan Roadside berjalan di semua halaman
  try {
    mulaiSinkronLatar({ user: user, profil: profil, aktif: aktif });
  } catch (err) {
    console.warn("Sinkron latar tidak bisa dimulai:", err);
  }

  const namaLengkap =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email;
  const roleLabel = profil.role === "owner" ? "Owner" : "Staff";
  const inisial = namaLengkap.charAt(0).toUpperCase();

  // ---------- Sidebar ----------
  const sidebar = document.getElementById("sidebar");
  sidebar.innerHTML =
    '<div class="sb-brand">' +
    '<a href="dashboard.html" class="sb-logo-gambar" aria-label="SmartStock, ke Dashboard">' +
    '<img class="sb-logo-penuh" src="../assets/img/Smart1.png" alt="SmartStock — Inventory Intelligence" />' +
    '<img class="sb-logo-ikon" src="../assets/img/tab-icon.png" alt="" aria-hidden="true" />' +
    "</a>" +
    "</div>" +
    '<nav class="sb-nav" aria-label="Menu utama"><ul>' +
    MENU.filter(function (m) {
      return !m.ownerSaja || profil.role === "owner";
    })
      .map(function (m) {
        return (
          '<li><a href="' +
          m.href +
          '" data-menu="' +
          m.id +
          '" data-tip="' +
          m.label +
          '"' +
          (m.id === aktif ? ' class="aktif" aria-current="page"' : "") +
          '><i class="fa-solid ' +
          m.icon +
          '"></i><span>' +
          m.label +
          "</span></a></li>"
        );
      })
      .join("") +
    "</ul></nav>" +
    '<div class="sb-bawah">' +
    '<div class="sb-toko" id="sbToko" data-tip="' +
    NAMA_TOKO_SEMENTARA +
    '"><div class="sb-toko-ikon"><i class="fa-solid fa-store"></i></div>' +
    '<div><p class="sb-toko-nama">' +
    NAMA_TOKO_SEMENTARA +
    "</p>" +
    '<p class="sb-toko-paket"><i class="fa-solid fa-crown"></i> Versi MVP</p></div></div>' +
    '<button type="button" class="sb-user" id="btnUserBawah" aria-haspopup="menu" data-tip="Akun">' +
    '<span class="avatar" id="avatarBawah"></span>' +
    '<span class="sb-user-teks"><span class="sb-user-nama" id="namaBawah"></span>' +
    '<span class="sb-user-role" id="roleBawah"></span></span>' +
    '<i class="fa-solid fa-chevron-right"></i></button>' +
    "</div>";

  // ---------- Topbar ----------
  const topbar = document.getElementById("topbar");
  const hariIni = new Date();
  topbar.innerHTML =
    '<button type="button" class="btn-hamburger" id="btnHamburger" aria-label="Buka menu"><i class="fa-solid fa-bars"></i></button>' +
    '<label class="cari"><i class="fa-solid fa-magnifying-glass"></i>' +
    '<input type="search" id="inputCari" placeholder="' +
    (profil.role === "owner"
      ? "Cari bahan baku, menu, atau laporan..."
      : "Cari bahan baku atau menu...") +
    '" /></label>' +
    '<div class="topbar-kanan">' +
    '<button type="button" class="btn-lonceng" id="btnLonceng" aria-label="Notifikasi"><i class="fa-regular fa-bell"></i><span class="badge-lonceng" id="badgeLonceng" hidden></span></button>' +
    '<div class="topbar-tanggal"><strong>' +
    tanggalPanjang(hariIni) +
    "</strong><span>Periode: " +
    periodeBulan(hariIni) +
    "</span></div>" +
    '<button type="button" class="topbar-user" id="btnUserAtas" aria-haspopup="menu">' +
    '<span class="avatar" id="avatarAtas"></span>' +
    '<span class="topbar-user-teks"><strong id="namaAtas"></strong><span id="roleAtas"></span></span>' +
    '<i class="fa-solid fa-chevron-down"></i></button>' +
    "</div>";

  // Isi nama lewat textContent (aman dari karakter aneh)
  ["Bawah", "Atas"].forEach(function (s) {
    document.getElementById("avatar" + s).textContent = inisial;
    document.getElementById("nama" + s).textContent = namaLengkap;
    document.getElementById("role" + s).textContent = roleLabel;
  });

  // ---------- Foto profil & data toko (dari Pengaturan) ----------
  // Foto disimpan sebagai data URL kecil di users/{uid}.fotoProfil.
  function pasangFotoAvatar(foto, inisialBaru) {
    ["Bawah", "Atas"].forEach(function (s) {
      const el = document.getElementById("avatar" + s);
      if (!el) return;
      if (foto && String(foto).indexOf("data:image/") === 0) {
        el.textContent = "";
        el.style.backgroundImage = 'url("' + foto + '")';
        el.style.backgroundSize = "cover";
        el.style.backgroundPosition = "center";
      } else {
        el.textContent = inisialBaru;
        el.style.backgroundImage = "";
      }
    });
  }
  function pasangToko(nama, logo) {
    const elNama = document.querySelector(".sb-toko-nama");
    if (elNama && nama) elNama.textContent = nama;
    const elToko = document.getElementById("sbToko");
    if (elToko && nama) elToko.setAttribute("data-tip", nama);
    const elIkon = document.querySelector(".sb-toko-ikon");
    if (!elIkon) return;
    if (logo && String(logo).indexOf("data:image/") === 0) {
      elIkon.innerHTML = "";
      elIkon.style.backgroundImage = 'url("' + logo + '")';
      elIkon.style.backgroundSize = "cover";
      elIkon.style.backgroundPosition = "center";
    } else {
      elIkon.style.backgroundImage = "";
      elIkon.innerHTML = '<i class="fa-solid fa-store"></i>';
    }
  }

  pasangFotoAvatar(profil.fotoProfil, inisial);
  if (profil.shopId) {
    getDoc(doc(db, "shops", profil.shopId))
      .then(function (s) {
        if (!s.exists()) return;
        const x = s.data();
        pasangToko(x.nama || x.namaToko || x.namaUsaha, x.logo);
      })
      .catch(function () {});
  }

  // Halaman Pengaturan memberi kabar lewat event ini setelah data disimpan
  window.addEventListener("smartstock:profil-berubah", function (e) {
    const d = e.detail || {};
    const nama = d.nama || namaLengkap;
    ["Bawah", "Atas"].forEach(function (s) {
      document.getElementById("nama" + s).textContent = nama;
    });
    pasangFotoAvatar(d.foto, nama.charAt(0).toUpperCase());
  });
  window.addEventListener("smartstock:toko-berubah", function (e) {
    const d = e.detail || {};
    pasangToko(d.nama, d.logo);
  });

  // ---------- Overlay (mobile) ----------
  let overlay = document.getElementById("sbOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "sbOverlay";
    overlay.className = "sb-overlay";
    document.body.appendChild(overlay);
  }
  const app = document.querySelector(".app");
  const root = document.documentElement; // kelas sb-kecil ada di <html>
  function tutupSidebar() {
    app.classList.remove("sb-buka");
  }

  // Sidebar bisa dikecilkan (hanya ikon) di layar lebar. Pilihan disimpan
  // di localStorage supaya tetap sama saat pindah halaman / buka ulang.
  const KUNCI_SB_KECIL = "smartstock_sidebar_kecil";
  const layarLebar = window.matchMedia("(min-width: 1025px)");
  const btnHamburger = document.getElementById("btnHamburger");
  function sidebarKecilTersimpan() {
    try {
      return localStorage.getItem(KUNCI_SB_KECIL) === "1";
    } catch (e) {
      return false;
    }
  }
  function perbaruiTombol() {
    const kecil = root.classList.contains("sb-kecil");
    if (layarLebar.matches) {
      btnHamburger.setAttribute(
        "aria-label",
        kecil ? "Perbesar sidebar" : "Kecilkan sidebar",
      );
      btnHamburger.setAttribute("aria-expanded", String(!kecil));
      btnHamburger.title = kecil ? "Perbesar sidebar" : "Kecilkan sidebar";
    } else {
      btnHamburger.setAttribute("aria-label", "Buka menu");
      btnHamburger.removeAttribute("aria-expanded");
      btnHamburger.title = "Buka menu";
    }
  }
  if (sidebarKecilTersimpan()) root.classList.add("sb-kecil");
  perbaruiTombol();
  if (layarLebar.addEventListener) {
    layarLebar.addEventListener("change", perbaruiTombol);
  }

  btnHamburger.addEventListener("click", function () {
    if (layarLebar.matches) {
      root.classList.add("sb-anim"); // aktifkan transisi halus (setelah klik pertama)
      tip.hidden = true;
      const kecil = root.classList.toggle("sb-kecil");
      try {
        localStorage.setItem(KUNCI_SB_KECIL, kecil ? "1" : "0");
      } catch (e) {}
      perbaruiTombol();
    } else {
      app.classList.toggle("sb-buka");
    }
  });
  overlay.addEventListener("click", tutupSidebar);

  // ---------- Tooltip nama menu (saat sidebar dikecilkan) ----------
  // Satu elemen tooltip di <body> + posisi fixed, supaya tidak terpotong
  // oleh overflow sidebar dan muncul di sisi kanan ikon.
  let tip = document.getElementById("sbTip");
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "sbTip";
    tip.className = "sb-tip";
    tip.setAttribute("role", "tooltip");
    tip.hidden = true;
    document.body.appendChild(tip);
  }
  function tampilTip(el) {
    if (!root.classList.contains("sb-kecil") || !layarLebar.matches) return;
    const teks = el.getAttribute("data-tip");
    if (!teks) return;
    tip.textContent = teks;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const sb = sidebar.getBoundingClientRect();
    tip.style.left = sb.right + 12 + "px";
    tip.style.top = r.top + r.height / 2 - tip.offsetHeight / 2 + "px";
  }
  function sembunyiTip() {
    tip.hidden = true;
  }
  sidebar.querySelectorAll("[data-tip]").forEach(function (el) {
    el.addEventListener("mouseenter", function () {
      tampilTip(el);
    });
    el.addEventListener("focus", function () {
      tampilTip(el);
    });
    el.addEventListener("mouseleave", sembunyiTip);
    el.addEventListener("blur", sembunyiTip);
    el.addEventListener("click", sembunyiTip);
  });
  sidebar.addEventListener("scroll", sembunyiTip);

  // ---------- Klik menu yang belum tersedia ----------
  sidebar.querySelectorAll("a[data-menu]").forEach(function (a) {
    a.addEventListener("click", function (e) {
      const id = a.getAttribute("data-menu");
      if (!HALAMAN_TERSEDIA.has(id)) {
        e.preventDefault();
        tampilkanToast('Halaman "' + a.textContent.trim() + '" segera hadir.');
        tutupSidebar();
      }
    });
  });

  // ---------- Pencarian (belum aktif) ----------
  document
    .getElementById("inputCari")
    .addEventListener("keydown", function (e) {
      if (e.key === "Enter")
        tampilkanToast("Pencarian belum tersedia, segera hadir.");
    });

  // ---------- Menu profil (lihat profil + logout) ----------
  let menu = document.getElementById("menuProfil");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "menuProfil";
    menu.className = "menu-profil";
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    menu.innerHTML =
      '<button type="button" role="menuitem" id="btnLihatProfil"><i class="fa-regular fa-user"></i> Lihat profil</button>' +
      '<button type="button" role="menuitem" id="btnLogout" class="bahaya"><i class="fa-solid fa-right-from-bracket"></i> Logout</button>';
    document.body.appendChild(menu);
  }

  function bukaMenu(pemicu, ataskan) {
    if (!menu.hidden) {
      menu.hidden = true;
      return;
    }
    menu.hidden = false;
    const r = pemicu.getBoundingClientRect();
    const lebar = menu.offsetWidth;
    menu.style.left =
      Math.max(8, Math.min(r.left, window.innerWidth - lebar - 8)) + "px";
    menu.style.top = ataskan
      ? r.top - menu.offsetHeight - 8 + "px"
      : r.bottom + 8 + "px";
  }
  document
    .getElementById("btnUserAtas")
    .addEventListener("click", function (e) {
      e.stopPropagation();
      bukaMenu(e.currentTarget, false);
    });
  document
    .getElementById("btnUserBawah")
    .addEventListener("click", function (e) {
      e.stopPropagation();
      bukaMenu(e.currentTarget, true);
    });
  document.addEventListener("click", function () {
    menu.hidden = true;
  });
  document
    .getElementById("btnLihatProfil")
    .addEventListener("click", function () {
      menu.hidden = true;
      // Menuju Pengaturan > Profil Saya (di halaman Pengaturan hanya ganti #)
      window.location.href = "pengaturan.html#profil";
    });
  document
    .getElementById("btnLogout")
    .addEventListener("click", async function () {
      await keluarRoadside();
      await signOut(auth);
      window.location.replace("login.html");
    });
}

// ------------------------------------------------------------
// Atur angka merah di lonceng notifikasi
// ------------------------------------------------------------
export function setJumlahNotifikasi(jumlah, onKlik) {
  const badge = document.getElementById("badgeLonceng");
  const btn = document.getElementById("btnLonceng");
  if (!badge || !btn) return;
  badge.hidden = !jumlah;
  badge.textContent = jumlah;
  if (onKlik) btn.addEventListener("click", onKlik);
}
