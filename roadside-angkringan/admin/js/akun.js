// ============================================================
//  akun.js — halaman "Akun Saya" admin
//  Fitur: ubah nama (email tetap), ganti/hapus foto (Firebase
//  Storage), ubah password, dan hapus akun (konfirmasi ketik HAPUS
//  + password).
// ============================================================
import { app, auth, db } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut,
  updateProfile,
  updatePassword,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  EmailAuthProvider,
  GoogleAuthProvider,
  deleteUser,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL,
  deleteObject,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

const HALAMAN_LOGIN = "login.html";
const storage = getStorage(app);

const UKURAN_FOTO = 512; // px, hasil akhir persegi
const BATAS_FILE_MB = 15; // batas file asli sebelum dikecilkan

document.addEventListener("DOMContentLoaded", function () {
  const $ = (id) => document.getElementById(id);

  // ---------------- elemen ----------------
  const sidebar = $("sidebar");
  const overlaySidebar = $("overlaySidebar");

  const akunAvatar = $("akunAvatar");
  const inputFotoAkun = $("inputFotoAkun");
  const btnHapusFoto = $("btnHapusFoto");
  const statusFoto = $("statusFoto");

  const formProfil = $("formProfil");
  const inputNamaDepan = $("inputNamaDepan");
  const inputNamaBelakang = $("inputNamaBelakang");
  const inputEmailAkun = $("inputEmailAkun");
  const pesanProfil = $("pesanProfil");
  const btnSimpanProfil = $("btnSimpanProfil");

  const formPassword = $("formPassword");
  const catatanGoogle = $("catatanGoogle");
  const inputPasswordLama = $("inputPasswordLama");
  const inputPasswordBaru = $("inputPasswordBaru");
  const inputPasswordKonfirmasi = $("inputPasswordKonfirmasi");
  const pesanPassword = $("pesanPassword");
  const btnSimpanPassword = $("btnSimpanPassword");

  const btnBukaHapusAkun = $("btnBukaHapusAkun");
  const modalHapusAkunOverlay = $("modalHapusAkunOverlay");
  const formHapusAkun = $("formHapusAkun");
  const hapusEmail = $("hapusEmail");
  const inputKataHapus = $("inputKataHapus");
  const blokPasswordHapus = $("blokPasswordHapus");
  const inputPasswordHapus = $("inputPasswordHapus");
  const catatanHapusGoogle = $("catatanHapusGoogle");
  const pesanHapusAkun = $("pesanHapusAkun");
  const btnBatalHapusAkun = $("btnBatalHapusAkun");
  const btnKonfirmasiHapusAkun = $("btnKonfirmasiHapusAkun");

  let userSaatIni = null;
  let dataAdmin = {}; // isi dokumen admin/{uid}
  let punyaPassword = false;

  // ---------------- helper ----------------
  function setPesan(el, teks, ok) {
    el.textContent = teks || "";
    el.classList.toggle("ok", !!ok);
  }

  async function hashSHA256(teks) {
    const data = new TextEncoder().encode(teks);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function pesanErrorAuth(err) {
    switch (err && err.code) {
      case "auth/wrong-password":
      case "auth/invalid-credential":
      case "auth/invalid-login-credentials":
        return "Password yang kamu masukkan salah.";
      case "auth/weak-password":
        return "Password baru terlalu lemah (minimal 6 karakter).";
      case "auth/too-many-requests":
        return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
      case "auth/requires-recent-login":
        return "Sesi kamu sudah lama. Logout lalu login lagi, kemudian ulangi.";
      case "auth/network-request-failed":
        return "Koneksi internet bermasalah. Coba lagi ya.";
      case "auth/popup-closed-by-user":
      case "auth/cancelled-popup-request":
        return "Konfirmasi Google dibatalkan.";
      case "storage/unauthorized":
        return "Tidak punya izin upload. Pastikan aturan Storage (storage.rules) sudah di-deploy.";
      case "permission-denied":
        return "Tidak punya izin. Pastikan aturan Firestore (firestore.rules) sudah di-deploy.";
      default:
        return "Terjadi kesalahan. Coba lagi ya.";
    }
  }

  // ---------------- sidebar & logout ----------------
  function bukaSidebar() {
    sidebar.classList.add("show");
    overlaySidebar.classList.add("show");
  }
  function tutupSidebar() {
    sidebar.classList.remove("show");
    overlaySidebar.classList.remove("show");
  }
  $("btnBurger").addEventListener("click", bukaSidebar);
  overlaySidebar.addEventListener("click", tutupSidebar);

  $("btnLogout").addEventListener("click", async function () {
    await signOut(auth);
    window.location.replace(HALAMAN_LOGIN);
  });

  // ---------------- avatar ----------------
  function inisial() {
    const nama = (
      (inputNamaDepan.value || "") +
      " " +
      (inputNamaBelakang.value || "")
    ).trim();
    if (!nama)
      return ((userSaatIni && userSaatIni.email) || "?")[0].toUpperCase();
    const bagian = nama.split(/\s+/);
    return (
      bagian[0][0] + (bagian.length > 1 ? bagian[bagian.length - 1][0] : "")
    ).toUpperCase();
  }

  function renderAvatar() {
    const url = userSaatIni && userSaatIni.photoURL;
    akunAvatar.innerHTML = "";
    if (url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "Foto profil";
      img.referrerPolicy = "no-referrer";
      akunAvatar.appendChild(img);
    } else {
      const span = document.createElement("span");
      span.textContent = inisial();
      akunAvatar.appendChild(span);
    }
    btnHapusFoto.hidden = !url;
  }

  // ---------------- muat data ----------------
  async function muatData(user) {
    userSaatIni = user;
    punyaPassword = user.providerData.some((p) => p.providerId === "password");

    try {
      const snap = await getDoc(doc(db, "admin", user.uid));
      dataAdmin = snap.exists() ? snap.data() : {};
    } catch (err) {
      console.error("akun: gagal membaca data admin:", err);
      dataAdmin = {};
    }

    let depan = dataAdmin.namaDepan;
    let belakang = dataAdmin.namaBelakang;
    if (depan == null) {
      const bagian = (user.displayName || "").trim().split(/\s+/);
      depan = bagian.shift() || "";
      belakang = bagian.join(" ");
    }
    inputNamaDepan.value = depan || "";
    inputNamaBelakang.value = belakang || "";
    inputEmailAkun.value = user.email || "";
    hapusEmail.textContent = user.email || "";

    // Bagian password hanya untuk akun email+password
    formPassword.hidden = !punyaPassword;
    catatanGoogle.hidden = punyaPassword;
    blokPasswordHapus.hidden = !punyaPassword;
    catatanHapusGoogle.hidden = punyaPassword;

    renderAvatar();
  }

  onAuthStateChanged(auth, function (user) {
    if (!user) {
      window.location.replace(HALAMAN_LOGIN);
      return;
    }
    muatData(user);
  });

  inputNamaDepan.addEventListener("input", function () {
    if (!(userSaatIni && userSaatIni.photoURL)) renderAvatar();
  });
  inputNamaBelakang.addEventListener("input", function () {
    if (!(userSaatIni && userSaatIni.photoURL)) renderAvatar();
  });

  // ============================================================
  //  1. UBAH NAMA
  // ============================================================
  formProfil.addEventListener("submit", async function (e) {
    e.preventDefault();
    setPesan(pesanProfil, "");
    if (!userSaatIni) return;

    const depan = inputNamaDepan.value.trim().replace(/\s+/g, " ");
    const belakang = inputNamaBelakang.value.trim().replace(/\s+/g, " ");
    if (!depan) {
      setPesan(pesanProfil, "Nama depan wajib diisi.");
      return;
    }

    btnSimpanProfil.disabled = true;
    try {
      await updateProfile(userSaatIni, {
        displayName: (depan + " " + belakang).trim(),
      });
      await setDoc(
        doc(db, "admin", userSaatIni.uid),
        {
          namaDepan: depan,
          namaBelakang: belakang,
          diubahPada: serverTimestamp(),
        },
        { merge: true },
      );
      dataAdmin.namaDepan = depan;
      dataAdmin.namaBelakang = belakang;
      inputNamaDepan.value = depan;
      inputNamaBelakang.value = belakang;
      renderAvatar();
      setPesan(pesanProfil, "Profil berhasil disimpan.", true);
    } catch (err) {
      console.error("akun: gagal simpan profil:", err);
      setPesan(pesanProfil, pesanErrorAuth(err));
    } finally {
      btnSimpanProfil.disabled = false;
    }
  });

  // ============================================================
  //  2. FOTO PROFIL (Firebase Storage)
  // ============================================================
  // Potong tengah jadi persegi lalu kecilkan -> JPEG kecil (~50-100 KB)
  function kecilkanGambar(file) {
    return new Promise(function (resolve, reject) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function () {
        const sisi = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = (img.naturalWidth - sisi) / 2;
        const sy = (img.naturalHeight - sisi) / 2;
        const canvas = document.createElement("canvas");
        canvas.width = UKURAN_FOTO;
        canvas.height = UKURAN_FOTO;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, UKURAN_FOTO, UKURAN_FOTO);
        ctx.drawImage(img, sx, sy, sisi, sisi, 0, 0, UKURAN_FOTO, UKURAN_FOTO);
        URL.revokeObjectURL(url);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("blob kosong"))),
          "image/jpeg",
          0.85,
        );
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("format gambar tidak didukung"));
      };
      img.src = url;
    });
  }

  async function hapusFileFotoLama(path) {
    if (!path) return;
    try {
      await deleteObject(ref(storage, path));
    } catch (err) {
      // file sudah tidak ada / tidak penting -> abaikan
      console.warn("akun: foto lama tidak bisa dihapus:", err.code || err);
    }
  }

  inputFotoAkun.addEventListener("change", async function () {
    const file = inputFotoAkun.files && inputFotoAkun.files[0];
    inputFotoAkun.value = "";
    if (!file || !userSaatIni) return;

    if (!file.type.startsWith("image/")) {
      statusFoto.textContent = "File harus berupa gambar (JPG / PNG).";
      return;
    }
    if (file.size > BATAS_FILE_MB * 1024 * 1024) {
      statusFoto.textContent =
        "Gambar terlalu besar (maks. " + BATAS_FILE_MB + " MB).";
      return;
    }

    statusFoto.textContent = "Mengunggah foto…";
    try {
      const blob = await kecilkanGambar(file);
      const path =
        "admin-foto/" + userSaatIni.uid + "/profil_" + Date.now() + ".jpg";
      const refBaru = ref(storage, path);
      await uploadBytes(refBaru, blob, { contentType: "image/jpeg" });
      const url = await getDownloadURL(refBaru);

      const pathLama = dataAdmin.fotoPath;
      await updateProfile(userSaatIni, { photoURL: url });
      await setDoc(
        doc(db, "admin", userSaatIni.uid),
        { fotoUrl: url, fotoPath: path, diubahPada: serverTimestamp() },
        { merge: true },
      );
      dataAdmin.fotoUrl = url;
      dataAdmin.fotoPath = path;
      await hapusFileFotoLama(pathLama);

      renderAvatar();
      statusFoto.textContent = "Foto berhasil diperbarui.";
    } catch (err) {
      console.error("akun: gagal upload foto:", err);
      statusFoto.textContent =
        err && err.message === "format gambar tidak didukung"
          ? "Format gambar tidak didukung. Coba JPG atau PNG."
          : pesanErrorAuth(err);
    }
  });

  btnHapusFoto.addEventListener("click", async function () {
    if (!userSaatIni) return;
    if (!window.confirm("Hapus foto profil?")) return;
    statusFoto.textContent = "Menghapus foto…";
    try {
      await hapusFileFotoLama(dataAdmin.fotoPath);
      await updateProfile(userSaatIni, { photoURL: null });
      await setDoc(
        doc(db, "admin", userSaatIni.uid),
        { fotoUrl: null, fotoPath: null, diubahPada: serverTimestamp() },
        { merge: true },
      );
      dataAdmin.fotoUrl = null;
      dataAdmin.fotoPath = null;
      renderAvatar();
      statusFoto.textContent = "Foto dihapus.";
    } catch (err) {
      console.error("akun: gagal hapus foto:", err);
      statusFoto.textContent = pesanErrorAuth(err);
    }
  });

  // ============================================================
  //  3. UBAH PASSWORD
  // ============================================================
  formPassword.addEventListener("submit", async function (e) {
    e.preventDefault();
    setPesan(pesanPassword, "");
    if (!userSaatIni || !punyaPassword) return;

    const lama = inputPasswordLama.value;
    const baru = inputPasswordBaru.value;
    const konfirmasi = inputPasswordKonfirmasi.value;

    if (!lama) return setPesan(pesanPassword, "Password lama wajib diisi.");
    if (baru.length < 6)
      return setPesan(pesanPassword, "Password baru minimal 6 karakter.");
    if (baru !== konfirmasi)
      return setPesan(pesanPassword, "Konfirmasi password baru tidak sama.");
    if (baru === lama)
      return setPesan(
        pesanPassword,
        "Password baru harus berbeda dari password lama.",
      );

    btnSimpanPassword.disabled = true;
    try {
      const kredensial = EmailAuthProvider.credential(userSaatIni.email, lama);
      await reauthenticateWithCredential(userSaatIni, kredensial);
      await updatePassword(userSaatIni, baru);

      // Samakan hash yang tersimpan di dokumen admin (seperti saat registrasi)
      try {
        await setDoc(
          doc(db, "admin", userSaatIni.uid),
          {
            passwordHash: await hashSHA256(baru),
            diubahPada: serverTimestamp(),
          },
          { merge: true },
        );
      } catch (errDoc) {
        console.warn("akun: hash password tidak ikut diperbarui:", errDoc);
      }

      formPassword.reset();
      setPesan(pesanPassword, "Password berhasil diubah.", true);
    } catch (err) {
      console.error("akun: gagal ubah password:", err);
      setPesan(pesanPassword, pesanErrorAuth(err));
    } finally {
      btnSimpanPassword.disabled = false;
    }
  });

  // ============================================================
  //  4. HAPUS AKUN
  //     Pop-up "Anda yakin?" -> ketik HAPUS + password -> hapus.
  // ============================================================
  const KATA_KUNCI = "HAPUS";

  function cekSyaratHapus() {
    const kataBenar = inputKataHapus.value === KATA_KUNCI;
    const passwordTerisi = punyaPassword
      ? inputPasswordHapus.value.length > 0
      : true;
    btnKonfirmasiHapusAkun.disabled = !(kataBenar && passwordTerisi);
  }
  inputKataHapus.addEventListener("input", cekSyaratHapus);
  inputPasswordHapus.addEventListener("input", cekSyaratHapus);

  function bukaModalHapus() {
    inputKataHapus.value = "";
    inputPasswordHapus.value = "";
    setPesan(pesanHapusAkun, "");
    cekSyaratHapus();
    modalHapusAkunOverlay.classList.add("show");
    inputKataHapus.focus();
  }
  function tutupModalHapus() {
    modalHapusAkunOverlay.classList.remove("show");
  }
  btnBukaHapusAkun.addEventListener("click", bukaModalHapus);
  btnBatalHapusAkun.addEventListener("click", tutupModalHapus);
  modalHapusAkunOverlay.addEventListener("click", function (e) {
    if (e.target === modalHapusAkunOverlay) tutupModalHapus();
  });

  formHapusAkun.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!userSaatIni) return;
    if (inputKataHapus.value !== KATA_KUNCI) {
      setPesan(pesanHapusAkun, 'Ketik "HAPUS" persis (huruf kapital).');
      return;
    }
    if (punyaPassword && !inputPasswordHapus.value) {
      setPesan(pesanHapusAkun, "Password wajib diisi.");
      return;
    }

    setPesan(pesanHapusAkun, "");
    btnKonfirmasiHapusAkun.disabled = true;
    btnKonfirmasiHapusAkun.textContent = "Menghapus…";

    try {
      // 1) Verifikasi ulang identitas (wajib oleh Firebase untuk hapus akun)
      if (punyaPassword) {
        const kredensial = EmailAuthProvider.credential(
          userSaatIni.email,
          inputPasswordHapus.value,
        );
        await reauthenticateWithCredential(userSaatIni, kredensial);
      } else {
        await reauthenticateWithPopup(userSaatIni, new GoogleAuthProvider());
      }

      // 2) Hapus foto & data admin di Firestore (butuh sesi masih aktif)
      await hapusFileFotoLama(dataAdmin.fotoPath);
      await deleteDoc(doc(db, "admin", userSaatIni.uid));

      // 3) Terakhir: hapus akun Firebase Auth
      await deleteUser(userSaatIni);

      btnKonfirmasiHapusAkun.textContent = "Akun dihapus";
      setPesan(pesanHapusAkun, "Akun berhasil dihapus. Mengalihkan…", true);
      setTimeout(function () {
        window.location.replace(HALAMAN_LOGIN);
      }, 1200);
    } catch (err) {
      console.error("akun: gagal hapus akun:", err);
      setPesan(pesanHapusAkun, pesanErrorAuth(err));
      btnKonfirmasiHapusAkun.textContent = "Hapus Akun";
      cekSyaratHapus();
    }
  });
});
