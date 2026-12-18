// ============================================================
//  badge-pesanan.js
//  Dipasang di SEMUA halaman admin (dashboard, kelola menu,
//  pesanan masuk, riwayat, pengunjung, akun).
//
//  Fungsi: angka di menu "Pesanan Masuk" (sidebar) update REAL TIME
//  begitu ada pesanan baru masuk -- di halaman admin mana pun yang
//  lagi dibuka, nggak perlu buka halaman Pesanan Masuk dulu.
//
//  Yang dihitung = pesanan yang sudah dibayar & MASIH HARUS DIKERJAKAN
//  (status "diproses"). Begitu di-"Tandai Selesai" (jadi "selesai"),
//  pesanan keluar dari hitungan dan angka berkurang otomatis.
//  Kalau 0, badge disembunyikan.
// ============================================================
import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  query,
  where,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const NAMA_KOLEKSI = "Pesanan";
const STATUS_HARUS_DIKERJAKAN = ["diproses"];

// ------------------------------------------------------------
// CSS badge + titik merah (disuntik dari sini, jadi tidak perlu
// edit CSS tiap halaman)
// ------------------------------------------------------------
function pasangCss() {
  if (document.getElementById("cssBadgePesanan")) return;
  const style = document.createElement("style");
  style.id = "cssBadgePesanan";
  style.textContent = `
    .badge-jumlah-aktif {
      position: relative;
      margin-left: auto;
      min-width: 22px;
      height: 22px;
      padding: 0 7px;
      border-radius: 999px;
      background: #e5484d;
      color: #fff;
      font-size: 11px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .badge-jumlah-aktif[hidden] { display: none; }
    /* titik merah di ujung angka */
    .badge-jumlah-aktif::after {
      content: "";
      position: absolute;
      top: -4px;
      right: -4px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #ff2d2d;
      border: 2px solid #170f0a;
      animation: badgeTitikDenyut 1.4s ease-in-out infinite;
    }
    .nav-item.aktif .badge-jumlah-aktif {
      background: #1a0f04;
      color: #ffd9a0;
    }
    .nav-item.aktif .badge-jumlah-aktif::after {
      border-color: var(--accent, #e0a458);
    }
    .badge-jumlah-aktif.naik {
      animation: badgeLompat 0.45s ease;
    }
    @keyframes badgeTitikDenyut {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.35); opacity: 0.7; }
    }
    @keyframes badgeLompat {
      0% { transform: scale(1); }
      40% { transform: scale(1.35); }
      100% { transform: scale(1); }
    }
  `;
  document.head.appendChild(style);
}

// ------------------------------------------------------------
// Cari / buat elemen badge di menu "Pesanan Masuk"
// ------------------------------------------------------------
function ambilBadge() {
  let badge = document.getElementById("badgeJumlahAktif");
  if (badge) return badge;

  const item = document.querySelector(
    '.sidebar .nav-item[href="pesanan.html"]',
  );
  if (!item) return null;

  badge = document.createElement("span");
  badge.className = "badge-jumlah-aktif";
  badge.id = "badgeJumlahAktif";
  badge.hidden = true;
  badge.textContent = "0";
  item.appendChild(badge);
  return badge;
}

function tampilkan(badge, jumlah, jumlahSebelumnya) {
  badge.textContent = jumlah > 99 ? "99+" : String(jumlah);
  badge.hidden = jumlah === 0;
  if (jumlah > jumlahSebelumnya) {
    badge.classList.remove("naik");
    void badge.offsetWidth; // restart animasi
    badge.classList.add("naik");
  }
}

// ------------------------------------------------------------
// Dengarkan Firestore realtime
// ------------------------------------------------------------
let berhenti = null;

function mulai() {
  pasangCss();
  const badge = ambilBadge();
  if (!badge) return;

  let sebelumnya = 0;

  onAuthStateChanged(auth, function (user) {
    if (berhenti) {
      berhenti();
      berhenti = null;
    }
    if (!user) {
      badge.hidden = true;
      return;
    }

    const q = query(
      collection(db, NAMA_KOLEKSI),
      where("status", "in", STATUS_HARUS_DIKERJAKAN),
    );

    berhenti = onSnapshot(
      q,
      function (snap) {
        const jumlah = snap.size;
        tampilkan(badge, jumlah, sebelumnya);
        sebelumnya = jumlah;
      },
      function (err) {
        console.error("badge-pesanan: gagal memuat jumlah pesanan:", err);
      },
    );
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mulai);
} else {
  mulai();
}
