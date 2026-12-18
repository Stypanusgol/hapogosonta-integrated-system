// ============================================================
//  akun-nav.js
//  Dipasang di semua halaman admin. Kalau admin sudah punya foto
//  profil, ikon "Akun Saya" di sidebar diganti fotonya.
// ============================================================
import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

onAuthStateChanged(auth, function (user) {
  if (!user || !user.photoURL) return;
  const item = document.querySelector('.sidebar .nav-item[href="akun.html"]');
  const ikon = item && item.querySelector("i");
  if (!ikon) return;

  const img = document.createElement("img");
  img.src = user.photoURL;
  img.alt = "";
  img.referrerPolicy = "no-referrer";
  img.style.cssText =
    "width:20px;height:20px;border-radius:50%;object-fit:cover;flex-shrink:0;";
  ikon.replaceWith(img);
});
