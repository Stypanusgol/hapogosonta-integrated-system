import { auth, db, authRoadside, dbRoadside } from "./core/firebase-config.js";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  deleteUser,
  GoogleAuthProvider,
  signInWithPopup,
  sendPasswordResetEmail,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { verifikasiKodeAkses } from "./core/kode-akses.js";
import { pastikanSplash } from "./core/splash.js";
import { sambungkanRoadside } from "./core/roadside-auth.js";

// ------------------------------------------------------------
// MASUK DENGAN AKUN ADMIN ROADSIDE
// Kalau email + kata sandi belum punya akun SmartStock tetapi cocok
// dengan akun ADMIN Roadside Angkringan, akun SmartStock-nya dibuatkan
// otomatis sebagai OWNER toko (shopId = uid), persis seperti hasil
// registrasi owner. Keamanan:
//  - Kecocokan diperiksa oleh Firebase Auth project Roadside, dan harus
//    ada dokumen admin/{uid} di Firestore Roadside (rules Roadside hanya
//    mengizinkan pemilik uid itu membacanya).
//  - Kata sandi hanya dipakai di memori untuk dua panggilan itu; tidak
//    disimpan di kode, Firestore, maupun penyimpanan browser.
//  - Hanya untuk peran Owner. Akun Staff tetap dibuat oleh Owner.
//  - Tiap admin Roadside yang masuk begini mendapat toko SmartStock
//    sendiri (shopId = uid-nya), sama seperti registrasi owner biasa.
// Mengembalikan kredensial SmartStock, atau null kalau akun ini bukan
// admin Roadside (kegagalan masuk yang asli yang ditampilkan).
// ------------------------------------------------------------
async function masukDariAkunRoadside(email, password, ingat) {
  let userRoadside;
  try {
    await setPersistence(
      authRoadside,
      ingat ? browserLocalPersistence : browserSessionPersistence,
    );
    const hasil = await signInWithEmailAndPassword(
      authRoadside,
      email,
      password,
    );
    userRoadside = hasil.user;
  } catch (err) {
    return null; // bukan akun Roadside juga
  }

  let dataAdmin = null;
  try {
    const snap = await getDoc(doc(dbRoadside, "admin", userRoadside.uid));
    if (snap.exists()) dataAdmin = snap.data();
  } catch (err) {
    console.warn("Gagal memeriksa admin Roadside:", err);
  }
  if (!dataAdmin) {
    await signOut(authRoadside).catch(() => {});
    return null; // akun Roadside biasa, bukan admin
  }

  let kredensial;
  try {
    kredensial = await createUserWithEmailAndPassword(auth, email, password);
  } catch (err) {
    if (err.code === "auth/email-already-in-use") {
      // Email sudah punya akun SmartStock dengan kata sandi lain
      throw { code: "app/sandi-beda" };
    }
    throw err;
  }

  const user = kredensial.user;
  const namaDepan =
    String(dataAdmin.namaDepan || "")
      .trim()
      .slice(0, 50) || "Owner";
  const namaBelakang = String(dataAdmin.namaBelakang || "")
    .trim()
    .slice(0, 50);
  try {
    await updateProfile(user, {
      displayName: (namaDepan + " " + namaBelakang).trim(),
    });
    // Field HARUS persis yang diizinkan Firestore Rules untuk owner baru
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
  } catch (err) {
    // Jangan tinggalkan akun tanpa profil (nanti tidak bisa masuk)
    await deleteUser(user).catch(() => {});
    throw err;
  }
  return kredensial;
}

// Tandai bahwa user baru masuk, supaya dashboard memutar animasi sambutan
function tandaiSambutan() {
  try {
    sessionStorage.setItem("smartstock_sambutan", "1");
  } catch (e) {
    /* abaikan */
  }
}

// ------------------------------------------------------------
// Halaman tujuan setelah login berhasil
// ------------------------------------------------------------
const HALAMAN_DASHBOARD = "dashboard.html";

document.addEventListener("DOMContentLoaded", function () {
  // Splash screen tampil dulu setiap SmartStock dibuka
  if (pastikanSplash()) return;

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

  // ------------------------------------------------------------
  // 0a. Pilihan peran: Owner atau Staff.
  //     - Owner: email/password atau Google (dengan kode akses).
  //     - Staff: hanya email/password. Akun Staff dibuat oleh Owner
  //       di Pengaturan, jadi tidak ada login Google dan pendaftaran.
  //     Setelah login, peran di profil akun harus sama dengan pilihan.
  // ------------------------------------------------------------
  const radioPeran = document.querySelectorAll('input[name="peran"]');
  const blokGoogle = document.getElementById("blokGoogle");
  const linkDaftar = document.getElementById("linkDaftar");
  const catatanStaff = document.getElementById("catatanStaff");
  const infoPeran = document.getElementById("infoPeran");

  function peranDipilih() {
    const r = document.querySelector('input[name="peran"]:checked');
    return r ? r.value : "owner";
  }

  function labelPeran(p) {
    return p === "owner" ? "Owner" : "Staff";
  }

  function terapkanPeran() {
    const owner = peranDipilih() === "owner";
    blokGoogle.hidden = !owner;
    linkDaftar.hidden = !owner;
    catatanStaff.hidden = owner;
    infoPeran.textContent = owner
      ? "Masuk sebagai pemilik toko dengan akses penuh."
      : "Masuk sebagai karyawan untuk kegiatan operasional harian.";
  }

  radioPeran.forEach(function (r) {
    r.addEventListener("change", terapkanPeran);
  });

  // Dari halaman daftar: login.html?peran=staff
  if (new URLSearchParams(window.location.search).get("peran") === "staff") {
    const rs = document.querySelector('input[name="peran"][value="staff"]');
    if (rs) rs.checked = true;
  }
  terapkanPeran();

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
  // 0. Kalau sesi masih aktif (sudah login sebelumnya & belum
  //    logout) DAN akunnya berstatus "active", langsung lempar ke
  //    dashboard. Akun yang tidak "active" tidak dialihkan supaya
  //    tidak terjadi loop login <-> dashboard.
  //    sedangProsesLogin dipakai supaya listener ini tidak
  //    bentrok dengan alur submit manual di bawah.
  // ------------------------------------------------------------
  let sedangProsesLogin = false;

  onAuthStateChanged(auth, async function (user) {
    if (!user || sedangProsesLogin) return;
    try {
      const snap = await getDoc(doc(db, "users", user.uid));
      if (snap.exists() && snap.data().status === "active") {
        tandaiSambutan();
        window.location.replace(HALAMAN_DASHBOARD);
      }
    } catch (err) {
      console.error("Gagal memeriksa sesi login:", err);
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
  // 4b. Pastikan ada dokumen profil di koleksi "users" untuk user
  //     yang login pakai Google. Kalau belum ada (baru pertama kali
  //     login Google), buatkan otomatis dari data akun Google-nya.
  //     Sesuai Firestore Rules: akun baru WAJIB role "owner",
  //     shopId = uid, status "active".
  //     Field di sini harus persis sama dengan yang diizinkan rules.
  // ------------------------------------------------------------
  async function pastikanDataUserAda(user) {
    const userRef = doc(db, "users", user.uid);
    const userSnap = await getDoc(userRef);

    if (!userSnap.exists()) {
      const namaLengkap = (user.displayName || "Owner").trim();
      const bagianNama = namaLengkap.split(" ");
      const namaDepan = bagianNama.shift() || "Owner";
      const namaBelakang = bagianNama.join(" ");

      await setDoc(userRef, {
        namaDepan: namaDepan,
        namaBelakang: namaBelakang,
        email: user.email,
        provider: "google",
        role: "owner",
        shopId: user.uid,
        status: "active",
        dibuatPada: serverTimestamp(),
      });
    }
  }

  // ------------------------------------------------------------
  // 4c. Cek status akun setelah berhasil login di Firebase Auth.
  //     Hanya akun berstatus "active" yang boleh masuk dashboard.
  //     Kalau tidak: logout lagi + tampilkan popup penjelasan.
  //     Mengembalikan true kalau boleh lanjut.
  // ------------------------------------------------------------
  async function akunBolehMasuk(user, peran) {
    const snap = await getDoc(doc(db, "users", user.uid));

    if (!snap.exists()) {
      await signOut(auth);
      tampilkanPopup(
        "Profil akun tidak ditemukan",
        peran === "staff"
          ? "Akun ini belum punya profil Staff di SmartStock. Hubungi Owner toko untuk menambahkannya."
          : "Akun ini belum punya profil di SmartStock. Silakan daftar dulu lewat halaman registrasi, atau hubungi developer.",
        false,
      );
      return false;
    }

    // Peran di profil harus sama dengan peran yang dipilih di halaman login
    const peranAkun = snap.data().role === "owner" ? "owner" : "staff";
    if (peranAkun !== peran) {
      await signOut(auth);
      tampilkanPopup(
        "Peran tidak sesuai",
        "Akun ini terdaftar sebagai <strong>" +
          labelPeran(peranAkun) +
          "</strong>. Pilih peran " +
          labelPeran(peranAkun) +
          " di bagian atas, lalu login lagi.",
        false,
      );
      return false;
    }

    const status = snap.data().status;

    if (status === "active") return true;

    await signOut(auth);

    if (status === "pending") {
      tampilkanPopup(
        "Menunggu konfirmasi",
        "Pendaftaran kamu sudah masuk dan <strong>menunggu konfirmasi Owner</strong>. Coba login lagi setelah Owner menyetujui akunmu.",
        false,
      );
    } else if (status === "rejected") {
      tampilkanPopup(
        "Pendaftaran ditolak",
        "Owner menolak pendaftaran akun ini. Hubungi Owner toko jika ini keliru.",
        false,
      );
    } else if (status === "disabled") {
      tampilkanPopup(
        "Akun dinonaktifkan",
        "Akun kamu sedang dinonaktifkan. Hubungi owner atau developer untuk mengaktifkannya kembali.",
        false,
      );
    } else {
      tampilkanPopup(
        "Akun belum aktif",
        "Status akun kamu belum aktif. Hubungi developer, lalu coba login lagi ya.",
        false,
      );
    }
    return false;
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
      case "permission-denied":
        return "Akses ke data ditolak oleh server. Hubungi developer ya.";
      case "auth/popup-closed-by-user":
        return "Popup login Google-nya ketutup duluan. Coba lagi ya.";
      case "app/sandi-beda":
        return 'Email ini sudah punya akun SmartStock dengan kata sandi yang berbeda dari Roadside. Masuk dengan kata sandi SmartStock, atau klik "Lupa password".';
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
    sedangProsesLogin = true;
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

      let kredensial;
      let roadsideTersambung = false;
      try {
        kredensial = await signInWithEmailAndPassword(auth, email, password);
      } catch (errMasuk) {
        // Belum punya akun SmartStock? Owner yang email + kata sandinya
        // cocok dengan admin Roadside otomatis dibuatkan akun Owner.
        const bisaCoba =
          peranDipilih() === "owner" &&
          [
            "auth/invalid-credential",
            "auth/user-not-found",
            "auth/wrong-password",
          ].includes(errMasuk.code);
        if (!bisaCoba) throw errMasuk;
        kredensial = await masukDariAkunRoadside(
          email,
          password,
          checkIngat.checked,
        );
        if (!kredensial) throw errMasuk;
        roadsideTersambung = true; // sesi Roadside sudah terbentuk
      }

      if (!(await akunBolehMasuk(kredensial.user, peranDipilih()))) {
        sedangProsesLogin = false;
        btnLogin.disabled = false;
        btnLogin.innerHTML = teksAsli;
        return;
      }

      if (!roadsideTersambung)
        await sambungkanRoadside(email, password, checkIngat.checked);

      tandaiSambutan();
      window.location.href = HALAMAN_DASHBOARD;
    } catch (err) {
      console.error("Gagal login:", err);
      sedangProsesLogin = false;
      btnLogin.disabled = false;
      btnLogin.innerHTML = teksAsli;
      tampilkanPopup("Login gagal", pesanErrorFirebase(err), false);
    }
  });

  // ------------------------------------------------------------
  // 6. Login pakai akun Google
  // ------------------------------------------------------------
  btnLoginGoogle.addEventListener("click", async function () {
    // Login Google hanya untuk Owner
    if (peranDipilih() !== "owner") return;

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

    sedangProsesLogin = true;

    try {
      await setPersistence(
        auth,
        checkIngat.checked
          ? browserLocalPersistence
          : browserSessionPersistence,
      );

      const provider = new GoogleAuthProvider();
      const hasil = await signInWithPopup(auth, provider);

      await pastikanDataUserAda(hasil.user);

      if (!(await akunBolehMasuk(hasil.user, "owner"))) return;

      tandaiSambutan();
      window.location.href = HALAMAN_DASHBOARD;
    } catch (err) {
      console.error("Gagal login Google:", err);
      tampilkanPopup("Login gagal", pesanErrorFirebase(err), false);
    } finally {
      sedangProsesLogin = false;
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
