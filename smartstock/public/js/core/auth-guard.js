// auth-guard.js
// ============================================================
// Penjaga halaman: dipanggil di semua halaman yang butuh login.
// - Belum login            -> lempar ke login.html
// - Akun tidak "active"    -> logout + lempar ke login.html
// - Staff buka halaman khusus owner -> lempar ke dashboard.html
// - Lolos                  -> panggil onSiap({ user, profil })
// ============================================================

import { auth, db } from "./firebase-config.js";
import { pastikanSplash } from "./splash.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "login.html";
const HALAMAN_BERANDA = "dashboard.html";

// Halaman yang hanya boleh dibuka owner (nama file HTML-nya, tanpa .html).
// Ini pengaman tampilan; pengaman data yang sebenarnya ada di
// firestore.rules.
const HALAMAN_OWNER_SAJA = ["keuangan", "laporan"];

function halamanIniKhususOwner() {
  const nama = window.location.pathname
    .split("/")
    .pop()
    .replace(/\.html$/i, "")
    .toLowerCase();
  return HALAMAN_OWNER_SAJA.includes(nama);
}

export function lindungiHalaman(onSiap) {
  // Splash screen tampil dulu setiap SmartStock dibuka
  if (pastikanSplash()) return;

  let sudahDipanggil = false;

  onAuthStateChanged(auth, async function (user) {
    if (!user) {
      window.location.replace(HALAMAN_LOGIN);
      return;
    }

    try {
      const snap = await getDoc(doc(db, "users", user.uid));

      if (!snap.exists() || snap.data().status !== "active") {
        await signOut(auth);
        window.location.replace(HALAMAN_LOGIN);
        return;
      }

      // Staff tidak boleh membuka halaman khusus owner
      if (snap.data().role !== "owner" && halamanIniKhususOwner()) {
        window.location.replace(HALAMAN_BERANDA);
        return;
      }

      if (sudahDipanggil) return;
      sudahDipanggil = true;
      onSiap({ user: user, profil: snap.data() });
    } catch (err) {
      console.error("Gagal memeriksa akun:", err);
    }
  });
}
