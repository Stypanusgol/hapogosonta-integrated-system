import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  sendPasswordResetEmail,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { verifikasiKodeAkses } from "./kode-akses.js";

// ------------------------------------------------------------
// Halaman tujuan setelah login berhasil
// ------------------------------------------------------------
const HALAMAN_DASHBOARD = "dashboard.html";

document.addEventListener("DOMContentLoaded", function () {
  const form = document.getElementById("formLogin");
  const inputEmail = document.getElementById("inputEmail");
  const inputPassword = document.getElementById("inputPassword");
  const emailWrap = inputEmail.closest(".input-wrap");
  const passwordWrap = inputPassword.closest(".input-wrap");
  const pesanErrorEmail = document.getElementById("pesanErrorEmail");
  const pesanErrorPassword = document.getElementById("pesanErrorPassword");

  const btnTogglePassword = document.getElementById("btnTogglePassword");
  const checkIngat = document.getElementById("checkIngat");
  const btnLupaPassword = document.getElementById("btnLupaPassword");
  const btnLogin = document.getElementById("btnLogin");
  const btnLoginGoogle = document.getElementById("btnLoginGoogle");

  const inputKodeAksesGoogle = document.getElementById("inputKodeAksesGoogle");
  const kodeAksesGoogleWrap = inputKodeAksesGoogle.closest(".input-wrap");
  const pesanErrorKodeAksesGoogle = document.getElementById(
    "pesanErrorKodeAksesGoogle",
  );
  const iconKodeAksesGoogleCek = document.getElementById(
    "iconKodeAksesGoogleCek",
  );

  inputKodeAksesGoogle.addEventListener("input", function () {
    kodeAksesGoogleWrap.classList.remove("error");
    pesanErrorKodeAksesGoogle.classList.remove("show");
  });

  // ------------------------------------------------------------
  // 0b. Cek kode akses developer secara live sambil ngetik
  //     (debounce dikit biar gak spam Firestore tiap huruf).
  //     Kalau cocok -> border ijo + animasi centang muncul.
  // ------------------------------------------------------------
  let timerCekKodeGoogle = null;
  let idPengecekanTerakhirGoogle = 0;

  function sembunyikanCentangKodeGoogle() {
    kodeAksesGoogleWrap.classList.remove("kode-valid");
    iconKodeAksesGoogleCek.classList.remove("show", "spin");
  }

  inputKodeAksesGoogle.addEventListener("input", function () {
    sembunyikanCentangKodeGoogle();
    clearTimeout(timerCekKodeGoogle);

    const nilai = inputKodeAksesGoogle.value.trim();
    if (!nilai) return;

    const idPengecekanIni = ++idPengecekanTerakhirGoogle;

    timerCekKodeGoogle = setTimeout(async function () {
      iconKodeAksesGoogleCek.classList.add("show", "spin");
      const hasil = await verifikasiKodeAkses(nilai);

      if (idPengecekanIni !== idPengecekanTerakhirGoogle) return;

      iconKodeAksesGoogleCek.classList.remove("spin");
      if (hasil.valid) {
        kodeAksesGoogleWrap.classList.add("kode-valid");
        iconKodeAksesGoogleCek.classList.add("show");
      } else {
        iconKodeAksesGoogleCek.classList.remove("show");
      }
    }, 500);
  });

  // ------------------------------------------------------------
  // 0. Kalau ternyata sesi admin masih aktif (sudah login
  //    sebelumnya & belum logout), langsung lempar ke dashboard,
  //    nggak perlu isi form lagi.
  // ------------------------------------------------------------
  onAuthStateChanged(auth, function (user) {
    if (user) {
      window.location.replace(HALAMAN_DASHBOARD);
    }
  });

  // ------------------------------------------------------------
  // 1. Popup notifikasi (sukses / gagal), gaya sama seperti
  //    welcome.js biar konsisten sama halaman lain.
  // ------------------------------------------------------------
  function tampilkanPopup(judul, pesan, sukses) {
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
  pasangResetError(inputEmail, emailWrap, pesanErrorEmail);
  pasangResetError(inputPassword, passwordWrap, pesanErrorPassword);

  // ------------------------------------------------------------
  // 3. Toggle tampil/sembunyi password
  // ------------------------------------------------------------
  btnTogglePassword.addEventListener("click", function () {
    const tampil = inputPassword.type === "text";
    inputPassword.type = tampil ? "password" : "text";
    btnTogglePassword.innerHTML = tampil
      ? '<i class="fa-solid fa-eye"></i>'
      : '<i class="fa-solid fa-eye-slash"></i>';
    btnTogglePassword.setAttribute(
      "aria-label",
      tampil ? "Tampilkan password" : "Sembunyikan password",
    );
  });

  // ------------------------------------------------------------
  // 4b. Pastikan ada dokumen di koleksi "admin" untuk user yang
  //     login pakai Google. Kalau belum ada (baru pertama kali
  //     login Google), buatkan otomatis dari data akun Google-nya.
  // ------------------------------------------------------------
  async function pastikanDataAdminAda(user) {
    const adminRef = doc(db, "admin", user.uid);
    const adminSnap = await getDoc(adminRef);

    if (!adminSnap.exists()) {
      const namaLengkap = (user.displayName || "Admin").trim();
      const bagianNama = namaLengkap.split(" ");
      const namaDepan = bagianNama.shift() || "Admin";
      const namaBelakang = bagianNama.join(" ");

      await setDoc(adminRef, {
        namaDepan: namaDepan,
        namaBelakang: namaBelakang,
        email: user.email,
        passwordHash: null,
        provider: "google",
        dibuatPada: serverTimestamp(),
      });
    }
  }

  // ------------------------------------------------------------
  // 5. Terjemahkan kode error Firebase Auth ke bahasa manusia
  // ------------------------------------------------------------
  function pesanErrorFirebase(err) {
    switch (err.code) {
      case "auth/invalid-email":
        return "Format email-nya kayaknya belum bener nih, coba cek lagi ya.";
      case "auth/user-not-found":
      case "auth/invalid-credential":
      case "auth/wrong-password":
        return "Email atau password-nya nggak cocok nih. Coba periksa lagi ya 🙏";
      case "auth/too-many-requests":
        return "Udah beberapa kali gagal login. Coba tunggu sebentar sebelum mencoba lagi ya.";
      case "auth/network-request-failed":
        return "Koneksi ke server lagi bermasalah. Cek internetnya lalu coba lagi ya.";
      case "auth/popup-closed-by-user":
        return "Popup login Google-nya ketutup duluan. Coba lagi ya.";
      default:
        return "Waduh, ada masalah pas mencoba login. Coba lagi sebentar lagi ya.";
    }
  }

  // ------------------------------------------------------------
  // 5b. Submit form: validasi ringan lalu login email/password
  // ------------------------------------------------------------
  form.addEventListener("submit", async function (e) {
    e.preventDefault();

    const email = inputEmail.value.trim();
    const password = inputPassword.value;

    const emailKosong = email === "";
    const passwordKosong = password === "";

    emailWrap.classList.toggle("error", emailKosong);
    pesanErrorEmail.classList.toggle("show", emailKosong);

    passwordWrap.classList.toggle("error", passwordKosong);
    pesanErrorPassword.classList.toggle("show", passwordKosong);

    if (emailKosong || passwordKosong) return;

    const teksAsli = btnLogin.innerHTML;
    btnLogin.disabled = true;
    btnLogin.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> <span>Memproses...</span>';

    try {
      // "Ingat saya" dicentang -> sesi tetap ada walau browser
      // ditutup (local). Kalau nggak dicentang -> sesi hilang
      // begitu tab/browser ditutup (session only).
      await setPersistence(
        auth,
        checkIngat.checked
          ? browserLocalPersistence
          : browserSessionPersistence,
      );

      await signInWithEmailAndPassword(auth, email, password);

      window.location.href = HALAMAN_DASHBOARD;
    } catch (err) {
      console.error("Gagal login admin:", err);
      btnLogin.disabled = false;
      btnLogin.innerHTML = teksAsli;
      tampilkanPopup("Login gagal", pesanErrorFirebase(err), false);
    }
  });

  // ------------------------------------------------------------
  // 6. Login pakai akun Google
  // ------------------------------------------------------------
  btnLoginGoogle.addEventListener("click", async function () {
    const kodeAkses = inputKodeAksesGoogle.value.trim();

    if (kodeAkses === "") {
      kodeAksesGoogleWrap.classList.add("error");
      pesanErrorKodeAksesGoogle.textContent =
        "Kode akses developer jangan kosong ya.";
      pesanErrorKodeAksesGoogle.classList.add("show");
      inputKodeAksesGoogle.focus();
      return;
    }

    const teksAsli = btnLoginGoogle.innerHTML;
    btnLoginGoogle.disabled = true;
    btnLoginGoogle.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> <span>Memeriksa kode akses...</span>';

    const hasilKode = await verifikasiKodeAkses(kodeAkses);
    if (!hasilKode.valid) {
      kodeAksesGoogleWrap.classList.add("error");
      pesanErrorKodeAksesGoogle.textContent = hasilKode.pesan;
      pesanErrorKodeAksesGoogle.classList.add("show");
      btnLoginGoogle.disabled = false;
      btnLoginGoogle.innerHTML = teksAsli;
      tampilkanPopup("Login gagal", hasilKode.pesan, false);
      return;
    }

    btnLoginGoogle.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> <span>Memproses...</span>';

    try {
      await setPersistence(
        auth,
        checkIngat.checked
          ? browserLocalPersistence
          : browserSessionPersistence,
      );

      const provider = new GoogleAuthProvider();
      const hasil = await signInWithPopup(auth, provider);

      await pastikanDataAdminAda(hasil.user);

      window.location.href = HALAMAN_DASHBOARD;
    } catch (err) {
      console.error("Gagal login Google:", err);
      tampilkanPopup("Login gagal", pesanErrorFirebase(err), false);
    } finally {
      btnLoginGoogle.disabled = false;
      btnLoginGoogle.innerHTML = teksAsli;
    }
  });

  // ------------------------------------------------------------
  // 7. Lupa password -> kirim email reset lewat Firebase Auth
  // ------------------------------------------------------------
  btnLupaPassword.addEventListener("click", async function () {
    const email = inputEmail.value.trim();

    if (email === "") {
      emailWrap.classList.add("error");
      pesanErrorEmail.textContent =
        'Isi dulu email kamu di atas, baru klik "Lupa password?" ya.';
      pesanErrorEmail.classList.add("show");
      inputEmail.focus();
      return;
    }

    try {
      await sendPasswordResetEmail(auth, email);
      tampilkanPopup(
        "Email terkirim",
        "Link reset password sudah dikirim ke <strong>" +
          email +
          "</strong>. Cek inbox (atau folder spam) kamu ya 📩",
        true,
      );
    } catch (err) {
      console.error("Gagal mengirim email reset password:", err);
      tampilkanPopup("Gagal mengirim email", pesanErrorFirebase(err), false);
    }
  });
});
