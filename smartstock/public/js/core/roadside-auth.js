// roadside-auth.js
// ============================================================
// Menghubungkan SmartStock ke akun ADMIN Roadside. Wajib, karena rules
// Roadside hanya mengizinkan admin melihat daftar Pesanan. Cukup sekali
// per browser; sesinya tersimpan. SmartStock tetap hanya MEMBACA.
// ============================================================

import { authRoadside, dbRoadside } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Selesai begitu sesi tersimpan sudah dipulihkan (login ataupun tidak)
export const siapRoadside = new Promise(function (selesai) {
  const berhenti = onAuthStateChanged(authRoadside, function () {
    selesai();
    setTimeout(() => berhenti(), 0);
  });
});

// Dipakai form login SmartStock: coba email + kata sandi yang sama di
// Roadside. Gagal (akun/sandi beda) tidak menghalangi login SmartStock.
export async function sambungkanRoadside(email, sandi, ingat) {
  const proses = (async function () {
    await setPersistence(
      authRoadside,
      ingat ? browserLocalPersistence : browserSessionPersistence,
    );
    const { user } = await signInWithEmailAndPassword(
      authRoadside,
      email,
      sandi,
    );
    const admin = await getDoc(doc(dbRoadside, "admin", user.uid));
    if (!admin.exists()) await signOut(authRoadside);
  })().catch((err) =>
    console.warn("Roadside tidak tersambung otomatis:", err.code),
  );
  // jangan sampai login tertahan lama kalau Roadside lambat
  await Promise.race([proses, new Promise((r) => setTimeout(r, 6000))]);
}

export function keluarRoadside() {
  return signOut(authRoadside).catch(() => {});
}

export async function putuskanRoadside() {
  await signOut(authRoadside);
  location.reload();
}

export function bukaHubungkanRoadside() {
  const d = document.createElement("dialog");
  d.className = "modal kecil";
  d.innerHTML = `
    <form>
      <div class="modal-kepala"><h2>Hubungkan Roadside</h2></div>
      <div class="modal-isi">
        <p class="modal-pesan">Masuk dengan akun <strong>admin Roadside Angkringan</strong>.</p>
        <div class="field" style="margin-top: 12px">
          <label for="rsEmail">Email</label>
          <input type="email" id="rsEmail" autocomplete="username" />
        </div>
        <div class="field" style="margin-top: 12px">
          <label for="rsSandi">Kata sandi</label>
          <input type="password" id="rsSandi" autocomplete="current-password" />
        </div>
        <p class="galat-umum" hidden></p>
      </div>
      <div class="modal-kaki">
        <button type="button" class="btn-garis" data-rs="batal">Batal</button>
        <button type="button" class="btn-garis" data-rs="google">Masuk dengan Google</button>
        <button type="submit" class="btn-utama">Hubungkan</button>
      </div>
    </form>`;
  document.body.appendChild(d);
  d.addEventListener("close", () => d.remove());

  const galat = d.querySelector(".galat-umum");
  async function masuk(caraMasuk) {
    galat.hidden = true;
    try {
      const { user } = await caraMasuk();
      const admin = await getDoc(doc(dbRoadside, "admin", user.uid));
      if (!admin.exists()) {
        await signOut(authRoadside);
        throw { code: "bukan-admin" };
      }
      location.reload(); // semua pembaca pesanan mulai ulang
    } catch (err) {
      console.error("Gagal menghubungkan Roadside:", err);
      galat.textContent =
        err.code === "bukan-admin"
          ? "Akun ini bukan admin Roadside."
          : err.code === "auth/unauthorized-domain"
            ? "Domain SmartStock belum diizinkan. Tambahkan di Firebase Console project roadside-angkringan > Authentication > Settings > Authorized domains."
            : "Gagal masuk. Periksa email, kata sandi, atau koneksi.";
      galat.hidden = false;
    }
  }

  d.querySelector("form").addEventListener("submit", function (e) {
    e.preventDefault();
    masuk(() =>
      signInWithEmailAndPassword(
        authRoadside,
        d.querySelector("#rsEmail").value.trim(),
        d.querySelector("#rsSandi").value,
      ),
    );
  });
  d.querySelector('[data-rs="google"]').addEventListener("click", () =>
    masuk(() => signInWithPopup(authRoadside, new GoogleAuthProvider())),
  );
  d.querySelector('[data-rs="batal"]').addEventListener("click", () =>
    d.close(),
  );
  d.showModal();
}
