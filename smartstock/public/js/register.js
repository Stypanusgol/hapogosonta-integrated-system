import { auth, db } from "./core/firebase-config.js";
import {
  createUserWithEmailAndPassword,
  updateProfile,
  deleteUser,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  setDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { verifikasiKodeAkses } from "./core/kode-akses.js";

// ------------------------------------------------------------
// Halaman tujuan setelah registrasi berhasil (balik ke login
// supaya user login manual pakai email & password barunya)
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

  const inputKodeToko = document.getElementById("inputKodeToko");
  const kodeTokoWrap = inputKodeToko.closest(".input-wrap");
  const pesanErrorKodeToko = document.getElementById("pesanErrorKodeToko");

  function peranDipilih() {
    const r = document.querySelector('input[name="peranDaftar"]:checked');
    return r ? r.value : "owner";
  }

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
  pasangResetError(inputKodeToko, kodeTokoWrap, pesanErrorKodeToko);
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
  // 6. Submit form registrasi
  // ------------------------------------------------------------
  form.addEventListener("submit", async function (e) {
    e.preventDefault();

    const staff = peranDipilih() === "staff";
    const kodeAkses = inputKodeAkses.value.trim();
    const kodeToko = inputKodeToko.value.trim();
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
      !staff && kodeAkses === "",
      "Kode akses developer jangan kosong ya.",
    );
    tandaiError(
      kodeTokoWrap,
      pesanErrorKodeToko,
      staff && kodeToko === "",
      "Kode toko jangan kosong ya. Minta ke Owner toko.",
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

    if (staff) {
      await daftarStaff();
      return;
    }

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

    await daftarOwner();

    async function daftarStaff() {
      btnRegister.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> <span>Mengirim pendaftaran...</span>';
      try {
        const kredensial = await createUserWithEmailAndPassword(
          auth,
          email,
          password,
        );
        const user = kredensial.user;

        try {
          await updateProfile(user, {
            displayName: namaDepan + " " + namaBelakang,
          });
          // Status "pending": belum bisa login sampai Owner mengonfirmasi.
          await setDoc(doc(db, "users", user.uid), {
            namaDepan: namaDepan,
            namaBelakang: namaBelakang,
            email: email,
            provider: "password",
            role: "staff",
            shopId: kodeToko,
            status: "pending",
            dibuatPada: serverTimestamp(),
          });
        } catch (errProfil) {
          // Kode toko salah / ditolak rules: hapus akun login supaya
          // email bisa dipakai mendaftar lagi.
          try {
            await deleteUser(user);
          } catch (errHapus) {
            console.error("Gagal membatalkan akun:", errHapus);
          }
          kodeTokoWrap.classList.add("error");
          pesanErrorKodeToko.textContent =
            "Kode toko tidak ditemukan. Cek lagi kode dari Owner ya.";
          pesanErrorKodeToko.classList.add("show");
          throw errProfil;
        }

        await signOut(auth);

        tampilkanPopup(
          "Pendaftaran terkirim",
          "Akun <strong>" +
            email +
            "</strong> sudah dibuat dan <strong>menunggu konfirmasi Owner</strong>. Kamu bisa login setelah Owner menyetujui akunmu.",
          true,
          function () {
            window.location.href = HALAMAN_LOGIN + "?peran=staff";
          },
        );
      } catch (err) {
        console.error("Gagal registrasi staff:", err);
        btnRegister.disabled = false;
        btnRegister.innerHTML = teksAsli;
        const kodeTokoSalah = kodeTokoWrap.classList.contains("error");
        tampilkanPopup(
          "Pendaftaran gagal",
          kodeTokoSalah
            ? "Kode toko tidak ditemukan. Cek lagi kode dari Owner ya."
            : pesanErrorFirebase(err),
          false,
        );
      }
    }

    async function daftarOwner() {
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

        // Simpan profil ke koleksi "users" di Firestore, id dokumen
        // memakai uid Firebase Auth biar terhubung 1-1 dengan akun
        // Auth-nya. Field HARUS persis sama dengan yang diizinkan
        // Firestore Rules: role "owner", shopId = uid, status "active".
        // (Password TIDAK disimpan di Firestore, Firebase Auth yang
        // mengurusnya dengan aman.)
        await setDoc(doc(db, "users", user.uid), {
          namaDepan: namaDepan,
          namaBelakang: namaBelakang,
          email: email,
          provider: "password",
          role: "owner",
          shopId: user.uid,
          status: "active",
          dibuatPada: serverTimestamp(),
        });

        // createUserWithEmailAndPassword otomatis membuat sesi login,
        // jadi kita sign out dulu supaya user login manual dari
        // halaman login (sesuai alur yang diminta).
        await signOut(auth);

        tampilkanPopup(
          "Registrasi berhasil",
          "Akun <strong>" +
            email +
            "</strong> berhasil dibuat. Silakan login memakai email dan password kamu ya.",
          true,
          function () {
            window.location.href = HALAMAN_LOGIN;
          },
        );
      } catch (err) {
        console.error("Gagal registrasi:", err);
        btnRegister.disabled = false;
        btnRegister.innerHTML = teksAsli;
        tampilkanPopup("Registrasi gagal", pesanErrorFirebase(err), false);
      }
    }
  });
});
