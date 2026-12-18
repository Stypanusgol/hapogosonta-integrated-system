import { auth, db } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  setDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { verifikasiKodeAkses } from "./kode-akses.js";

// ------------------------------------------------------------
// Halaman tujuan setelah registrasi berhasil (balik ke login
// supaya admin login manual pakai email & password barunya)
// ------------------------------------------------------------
const HALAMAN_LOGIN = "login.html";

document.addEventListener("DOMContentLoaded", function () {
  const form = document.getElementById("formRegister");

  const inputKodeAkses = document.getElementById("inputKodeAkses");
  const inputNamaDepan = document.getElementById("inputNamaDepan");
  const inputNamaBelakang = document.getElementById("inputNamaBelakang");
  const inputEmail = document.getElementById("inputEmail");
  const inputPassword = document.getElementById("inputPassword");
  const inputKonfirmasiPassword = document.getElementById(
    "inputKonfirmasiPassword",
  );

  const kodeAksesWrap = inputKodeAkses.closest(".input-wrap");
  const iconKodeAksesCek = document.getElementById("iconKodeAksesCek");
  const namaDepanWrap = inputNamaDepan.closest(".input-wrap");
  const namaBelakangWrap = inputNamaBelakang.closest(".input-wrap");
  const emailWrap = inputEmail.closest(".input-wrap");
  const passwordWrap = inputPassword.closest(".input-wrap");
  const konfirmasiWrap = inputKonfirmasiPassword.closest(".input-wrap");

  const pesanErrorKodeAkses = document.getElementById("pesanErrorKodeAkses");
  const pesanErrorNamaDepan = document.getElementById("pesanErrorNamaDepan");
  const pesanErrorNamaBelakang = document.getElementById(
    "pesanErrorNamaBelakang",
  );
  const pesanErrorEmail = document.getElementById("pesanErrorEmail");
  const pesanErrorPassword = document.getElementById("pesanErrorPassword");
  const pesanErrorKonfirmasiPassword = document.getElementById(
    "pesanErrorKonfirmasiPassword",
  );

  const btnTogglePassword = document.getElementById("btnTogglePassword");
  const btnToggleKonfirmasiPassword = document.getElementById(
    "btnToggleKonfirmasiPassword",
  );
  const btnRegister = document.getElementById("btnRegister");

  // ------------------------------------------------------------
  // 1. Popup notifikasi (sukses / gagal), gaya sama seperti login.js
  // ------------------------------------------------------------
  function tampilkanPopup(judul, pesan, sukses, onTutup) {
    const existing = document.querySelector(".modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML =
      '<div class="modal-popup">' +
      '<div class="modal-icon' +
      (sukses ? " sukses" : "") +
      '"><i class="fa-solid ' +
      (sukses ? "fa-circle-check" : "fa-triangle-exclamation") +
      '"></i></div>' +
      '<p class="modal-title">' +
      judul +
      "</p>" +
      '<p class="modal-text">' +
      pesan +
      "</p>" +
      '<button type="button" class="modal-btn-close">Oke, mengerti</button>' +
      "</div>";

    document.body.appendChild(overlay);
    requestAnimationFrame(function () {
      overlay.classList.add("show");
    });

    function tutupPopup() {
      overlay.classList.remove("show");
      setTimeout(function () {
        overlay.remove();
        if (typeof onTutup === "function") onTutup();
      }, 250);
    }

    overlay
      .querySelector(".modal-btn-close")
      .addEventListener("click", tutupPopup);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) tutupPopup();
    });

    return tutupPopup;
  }

  // ------------------------------------------------------------
  // 2. Reset status error saat user mulai mengetik lagi
  // ------------------------------------------------------------
  function pasangResetError(input, wrap, pesanError) {
    input.addEventListener("input", function () {
      wrap.classList.remove("error");
      pesanError.classList.remove("show");
    });
  }
  pasangResetError(inputKodeAkses, kodeAksesWrap, pesanErrorKodeAkses);
  pasangResetError(inputNamaDepan, namaDepanWrap, pesanErrorNamaDepan);
  pasangResetError(inputNamaBelakang, namaBelakangWrap, pesanErrorNamaBelakang);
  pasangResetError(inputEmail, emailWrap, pesanErrorEmail);
  pasangResetError(inputPassword, passwordWrap, pesanErrorPassword);
  pasangResetError(
    inputKonfirmasiPassword,
    konfirmasiWrap,
    pesanErrorKonfirmasiPassword,
  );

  // ------------------------------------------------------------
  // 2b. Cek kode akses developer secara live sambil ngetik
  //     (debounce dikit biar gak spam Firestore tiap huruf).
  //     Kalau cocok -> border ijo + animasi centang muncul.
  // ------------------------------------------------------------
  let timerCekKode = null;
  let idPengecekanTerakhir = 0;

  function sembunyikanCentangKode() {
    kodeAksesWrap.classList.remove("kode-valid");
    iconKodeAksesCek.classList.remove("show", "spin");
  }

  inputKodeAkses.addEventListener("input", function () {
    sembunyikanCentangKode();
    clearTimeout(timerCekKode);

    const nilai = inputKodeAkses.value.trim();
    if (!nilai) return;

    const idPengecekanIni = ++idPengecekanTerakhir;

    timerCekKode = setTimeout(async function () {
      iconKodeAksesCek.classList.add("show", "spin");
      const hasil = await verifikasiKodeAkses(nilai);

      // Kalau user udah lanjut ngetik lagi selagi nunggu, abaikan
      // hasil yang telat ini biar gak nimpa status terbaru.
      if (idPengecekanIni !== idPengecekanTerakhir) return;

      iconKodeAksesCek.classList.remove("spin");
      if (hasil.valid) {
        kodeAksesWrap.classList.add("kode-valid");
        iconKodeAksesCek.classList.add("show");
      } else {
        iconKodeAksesCek.classList.remove("show");
      }
    }, 500);
  });

  // ------------------------------------------------------------
  // 3. Toggle tampil/sembunyi password (dipakai di 2 field)
  // ------------------------------------------------------------
  function pasangTogglePassword(btn, input) {
    btn.addEventListener("click", function () {
      const tampil = input.type === "text";
      input.type = tampil ? "password" : "text";
      btn.innerHTML = tampil
        ? '<i class="fa-solid fa-eye"></i>'
        : '<i class="fa-solid fa-eye-slash"></i>';
      btn.setAttribute(
        "aria-label",
        tampil ? "Tampilkan password" : "Sembunyikan password",
      );
    });
  }
  pasangTogglePassword(btnTogglePassword, inputPassword);
  pasangTogglePassword(btnToggleKonfirmasiPassword, inputKonfirmasiPassword);

  // ------------------------------------------------------------
  // 4. Terjemahkan kode error Firebase Auth ke bahasa manusia
  // ------------------------------------------------------------
  function pesanErrorFirebase(err) {
    switch (err.code) {
      case "auth/email-already-in-use":
        return "Email ini sudah terdaftar. Coba login atau pakai email lain ya.";
      case "auth/invalid-email":
        return "Format email-nya kayaknya belum bener nih, coba cek lagi ya.";
      case "auth/weak-password":
        return "Password terlalu lemah, minimal 6 karakter ya.";
      case "auth/network-request-failed":
        return "Koneksi ke server lagi bermasalah. Cek internetnya lalu coba lagi ya.";
      default:
        return "Waduh, ada masalah pas mendaftarkan akun. Coba lagi sebentar lagi ya.";
    }
  }

  // ------------------------------------------------------------
  // 5. Hash password (SHA-256) hanya untuk disimpan sebagai catatan
  //    di Firestore. CATATAN PENTING: hash ini TIDAK dipakai untuk
  //    proses login/autentikasi — autentikasi & penyimpanan password
  //    yang sesungguhnya sepenuhnya ditangani secara aman oleh
  //    Firebase Authentication. Jangan pernah mengandalkan field ini
  //    untuk mengecek/memverifikasi login.
  // ------------------------------------------------------------
  async function hashSHA256(teks) {
    const data = new TextEncoder().encode(teks);
    const bufferHash = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(bufferHash))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  // ------------------------------------------------------------
  // 6. Submit form registrasi
  // ------------------------------------------------------------
  form.addEventListener("submit", async function (e) {
    e.preventDefault();

    const kodeAkses = inputKodeAkses.value.trim();
    const namaDepan = inputNamaDepan.value.trim();
    const namaBelakang = inputNamaBelakang.value.trim();
    const email = inputEmail.value.trim();
    const password = inputPassword.value;
    const konfirmasiPassword = inputKonfirmasiPassword.value;

    let adaError = false;

    function tandaiError(wrap, pesanError, kondisi, teksPesan) {
      wrap.classList.toggle("error", kondisi);
      if (teksPesan) pesanError.textContent = teksPesan;
      pesanError.classList.toggle("show", kondisi);
      if (kondisi) adaError = true;
    }

    tandaiError(
      kodeAksesWrap,
      pesanErrorKodeAkses,
      kodeAkses === "",
      "Kode akses developer jangan kosong ya.",
    );
    tandaiError(namaDepanWrap, pesanErrorNamaDepan, namaDepan === "");
    tandaiError(namaBelakangWrap, pesanErrorNamaBelakang, namaBelakang === "");
    tandaiError(emailWrap, pesanErrorEmail, email === "");
    tandaiError(
      passwordWrap,
      pesanErrorPassword,
      password === "" || password.length < 6,
      password === ""
        ? "Password jangan kosong ya, isi dulu buat lanjut daftar."
        : "Password minimal 6 karakter ya.",
    );
    tandaiError(
      konfirmasiWrap,
      pesanErrorKonfirmasiPassword,
      konfirmasiPassword === "" || konfirmasiPassword !== password,
      konfirmasiPassword === ""
        ? "Konfirmasi password jangan kosong ya."
        : "Konfirmasi password belum cocok nih.",
    );

    if (adaError) return;

    const teksAsli = btnRegister.innerHTML;
    btnRegister.disabled = true;
    btnRegister.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> <span>Memeriksa kode akses...</span>';

    // ------------------------------------------------------------
    // 6b. Cek dulu kode akses developer-nya bener sebelum lanjut
    //     bikin akun Firebase Auth.
    // ------------------------------------------------------------
    const hasilKode = await verifikasiKodeAkses(kodeAkses);
    if (!hasilKode.valid) {
      kodeAksesWrap.classList.add("error");
      pesanErrorKodeAkses.textContent = hasilKode.pesan;
      pesanErrorKodeAkses.classList.add("show");
      btnRegister.disabled = false;
      btnRegister.innerHTML = teksAsli;
      tampilkanPopup("Registrasi gagal", hasilKode.pesan, false);
      return;
    }

    btnRegister.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> <span>Memproses...</span>';

    try {
      const kredensial = await createUserWithEmailAndPassword(
        auth,
        email,
        password,
      );
      const user = kredensial.user;

      await updateProfile(user, {
        displayName: namaDepan + " " + namaBelakang,
      });

      const passwordHash = await hashSHA256(password);

      // Simpan data registrasi ke koleksi "admin" di Firestore,
      // id dokumen memakai uid Firebase Auth biar terhubung 1-1
      // dengan akun Auth-nya.
      await setDoc(doc(db, "admin", user.uid), {
        namaDepan: namaDepan,
        namaBelakang: namaBelakang,
        email: email,
        passwordHash: passwordHash,
        provider: "password",
        dibuatPada: serverTimestamp(),
      });

      // createUserWithEmailAndPassword otomatis membuat sesi login,
      // jadi kita sign out dulu supaya admin login manual dari
      // halaman login (sesuai alur yang diminta).
      await signOut(auth);

      tampilkanPopup(
        "Registrasi berhasil",
        "Akun admin <strong>" +
          email +
          "</strong> berhasil dibuat. Silakan login memakai email dan password kamu ya.",
        true,
        function () {
          window.location.href = HALAMAN_LOGIN;
        },
      );
    } catch (err) {
      console.error("Gagal registrasi admin:", err);
      btnRegister.disabled = false;
      btnRegister.innerHTML = teksAsli;
      tampilkanPopup("Registrasi gagal", pesanErrorFirebase(err), false);
    }
  });
});
