// pengaturan.js
// ============================================================
// Halaman Pengaturan dengan 7 menu:
//
//   1. Profil Saya        -> users/{uid}                  (nama, noWhatsapp, fotoProfil)
//   2. Keamanan Akun      -> Firebase Auth                (ganti password, info sesi,
//                                                          hapus akun permanen)
//   3. Informasi Toko     -> shops/{shopId}               (nama, alamat, kota, telepon,
//                                                          jamBuka, jamTutup, logo)
//   4. Notifikasi         -> shops/{shopId}/settings/notifikasi
//   5. Integrasi Sistem   -> baca project roadside-angkringan (Menu + Pesanan), hanya uji koneksi
//   6. Preferensi Aplikasi-> localStorage perangkat ini   (tema, kurangi animasi)
//   7. Tentang Aplikasi   -> info statis (ubah INFO_APLIKASI di bawah)
//
// Aturan:
// - Semua anggota toko boleh mengubah profilnya sendiri.
// - Informasi Toko dan Notifikasi berlaku untuk seluruh toko, jadi hanya
//   OWNER yang boleh menyimpan (staff melihat saja). Aturan yang sama
//   dijaga di firestore.rules.
// - Foto profil dan logo dikecilkan di browser lalu disimpan sebagai data
//   URL kecil (cara yang sama dengan foto bukti di Waste), jadi tidak
//   butuh Firebase Storage.
// - Tiap formulir punya tombol Simpan sendiri yang baru aktif kalau ada
//   perubahan. Pindah menu dengan perubahan belum tersimpan akan ditanya dulu.
// ============================================================

import { keluarRoadside } from "./core/roadside-auth.js";
import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { auth, authStaff, db, dbRoadside } from "./core/firebase-config.js";
import {
  createUserWithEmailAndPassword,
  deleteUser,
  signOut,
  updateProfile,
  updatePassword,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  GoogleAuthProvider,
  EmailAuthProvider,
  sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { KONFIG_PESANAN, bacaPesanan } from "./core/roadside-pesanan.js";
import { siapRoadside } from "./core/roadside-auth.js";
import {
  bacaPreferensi,
  simpanPreferensi,
  resetPreferensi,
} from "./core/preferensi.js";

// ============================================================
// KONFIGURASI
// ============================================================

// Isi halaman "Tentang Aplikasi". Ubah di sini kalau versi atau nama
// pengembang berubah.
const INFO_APLIKASI = {
  nama: "SmartStock",
  tagline: "Inventory Intelligence",
  versi: "1.0.0",
  tahap: "MVP (versi awal)",
  pengembang: "Tim Pengembang SmartStock",
  platform: "Aplikasi web (Firebase)",
  tujuan:
    "SmartStock membantu coffee shop mencatat dan memantau stok bahan baku dengan rapi, " +
    "supaya bahan tidak kehabisan saat ramai dan tidak menumpuk sampai terbuang. " +
    "Pemakaian bahan dihitung dari resep menu dan pesanan yang masuk dari Roadside Angkringan.",
  fitur: [
    ["fa-box-open", "Pantau stok dan harga bahan baku"],
    ["fa-book-open", "Atur resep menu dan hitung HPP"],
    ["fa-cart-shopping", "Catat pembelian bahan (Stock In)"],
    ["fa-mug-hot", "Hitung pemakaian bahan dari pesanan"],
    ["fa-trash-can", "Catat bahan terbuang beserta kerugiannya"],
    ["fa-clipboard-check", "Cocokkan stok sistem dengan stok fisik"],
    ["fa-chart-column", "Lihat analisis dan prediksi stok"],
    ["fa-file-lines", "Unduh laporan dalam bentuk PDF"],
  ],
};

const BAGIAN = [
  "profil",
  "keamanan",
  "toko",
  "notifikasi",
  "integrasi",
  "staff",
  "preferensi",
  "tentang",
];

// Menu yang hanya boleh dibuka owner. Staff tidak melihat menunya dan
// alamat langsung (#toko, dst.) diabaikan. Pengaman data yang
// sebenarnya ada di firestore.rules.
const BAGIAN_OWNER_SAJA = ["toko", "notifikasi", "integrasi", "staff"];

const NOTIF_BAWAAN = {
  stokMenipis: true,
  hariPeringatan: 5,
  stokHabis: true,
  wasteBaru: true,
  opnameSelesai: true,
  pembelianBaru: false,
  pesananRoadside: false,
};

const TIPE_GAMBAR = ["image/jpeg", "image/png", "image/webp"];
const UKURAN_GAMBAR_MAKS = 2 * 1024 * 1024; // 2 MB
const KARAKTER_GAMBAR_MAKS = 120000; // batas data URL (rules: 150000)

// ============================================================
// STATE & HELPER
// ============================================================

const $ = (id) => document.getElementById(id);

let user = null;
let profil = null;
let uid = "";
let shopId = "";
let adalahOwner = false;

let aktif = null; // id menu yang sedang terbuka
let tujuanTertunda = null; // menu tujuan saat dialog "buang perubahan" terbuka
let integrasiSudahDiuji = false;

let fotoProfil = ""; // data URL foto profil yang sedang dipilih ("" = tidak ada)
let logoToko = ""; // data URL logo toko yang sedang dipilih

function layarKecil() {
  return window.matchMedia("(max-width: 900px)").matches;
}

function namaLengkapDari(p) {
  return ((p.namaDepan || "") + " " + (p.namaBelakang || "")).trim();
}

function pasangGambar(el, dataUrl, inisial) {
  if (dataUrl) {
    el.style.backgroundImage = 'url("' + dataUrl + '")';
    el.textContent = "";
  } else {
    el.style.backgroundImage = "";
    el.textContent = inisial || "";
  }
}

function setGalat(root, nama, pesan) {
  const f = root.querySelector('[data-field="' + nama + '"]');
  if (!f) return;
  const p = f.querySelector(".galat");
  f.classList.toggle("ada-galat", !!pesan);
  if (p) {
    p.textContent = pesan || "";
    p.hidden = !pesan;
  }
}

function bersihkanGalat(root) {
  root.querySelectorAll("[data-field]").forEach(function (f) {
    setGalat(root, f.getAttribute("data-field"), "");
  });
}

function fokusKeGalat(root) {
  const f = root.querySelector(".ada-galat input, .ada-galat textarea");
  if (f) f.focus();
}

function formatTanggalWaktu(d) {
  if (!(d instanceof Date) || isNaN(d)) return "–";
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function tombolSibuk(btn, sibuk, teksSibuk) {
  if (sibuk) {
    btn.dataset.html = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + teksSibuk;
    btn.disabled = true;
  } else {
    if (btn.dataset.html) btn.innerHTML = btn.dataset.html;
    btn.disabled = false;
  }
}

// ------------------------------------------------------------
// Gambar: validasi, potong, kecilkan -> data URL
// ------------------------------------------------------------
function bacaGambar(file) {
  return new Promise(function (ok, gagal) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      ok(img);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      gagal(new Error("gambar-rusak"));
    };
    img.src = url;
  });
}

// mode "potong": isi penuh kotak (foto profil). mode "muat": seluruh gambar
// terlihat di atas latar putih (logo).
async function siapkanGambar(file, sisi, mode) {
  if (!TIPE_GAMBAR.includes(file.type)) throw new Error("tipe");
  if (file.size > UKURAN_GAMBAR_MAKS) throw new Error("ukuran");

  const img = await bacaGambar(file);
  const kanvas = document.createElement("canvas");
  kanvas.width = sisi;
  kanvas.height = sisi;
  const ctx = kanvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, sisi, sisi);

  const lebar = img.naturalWidth;
  const tinggi = img.naturalHeight;
  if (mode === "potong") {
    const s = Math.min(lebar, tinggi);
    ctx.drawImage(
      img,
      (lebar - s) / 2,
      (tinggi - s) / 2,
      s,
      s,
      0,
      0,
      sisi,
      sisi,
    );
  } else {
    const skala = Math.min(sisi / lebar, sisi / tinggi);
    const w = lebar * skala;
    const h = tinggi * skala;
    ctx.drawImage(img, (sisi - w) / 2, (sisi - h) / 2, w, h);
  }

  let kualitas = 0.85;
  let hasil = kanvas.toDataURL("image/jpeg", kualitas);
  while (hasil.length > KARAKTER_GAMBAR_MAKS && kualitas > 0.35) {
    kualitas -= 0.1;
    hasil = kanvas.toDataURL("image/jpeg", kualitas);
  }
  if (hasil.length > KARAKTER_GAMBAR_MAKS) throw new Error("ukuran");
  return hasil;
}

function pesanGalatGambar(err) {
  if (err && err.message === "tipe") return "Format harus JPG, PNG, atau WEBP.";
  if (err && err.message === "ukuran") return "Ukuran file maksimal 2 MB.";
  return "Gambar tidak bisa diproses. Coba pilih gambar lain.";
}

// ------------------------------------------------------------
// Nomor WhatsApp: simpan sebagai "62" + nomor tanpa 0 di depan
// ------------------------------------------------------------
function nomorNasional(teks) {
  let d = String(teks || "").replace(/\D/g, "");
  if (d.indexOf("62") === 0) d = d.slice(2);
  else if (d.indexOf("0") === 0) d = d.slice(1);
  return d;
}

function formatNomor(nat) {
  return nat.replace(/^(\d{3})(\d{1,4})(\d{1,5})?.*$/, function (_, a, b, c) {
    return a + " " + b + (c ? " " + c : "");
  });
}

// ============================================================
// FORMULIR: pelacak perubahan + tombol simpan
// ============================================================

const formulir = {
  profil: {
    el: null,
    awal: null,
    isi: isiProfil,
    nilai: nilaiProfil,
    simpan: simpanProfil,
  },
  toko: {
    el: null,
    awal: null,
    isi: isiToko,
    nilai: nilaiToko,
    simpan: simpanToko,
  },
  notifikasi: {
    el: null,
    awal: null,
    isi: isiNotif,
    nilai: nilaiNotif,
    simpan: simpanNotif,
  },
};

function adaPerubahan(id) {
  const f = formulir[id];
  if (!f || !f.awal) return false;
  return JSON.stringify(f.nilai()) !== JSON.stringify(f.awal);
}

function adaPerubahanApaPun() {
  return Object.keys(formulir).some(adaPerubahan);
}

let timerTersimpan = null;

function segarkanAksi(id) {
  const f = formulir[id];
  if (!f || !f.el) return;
  const bar = f.el.querySelector("[data-aksi]");
  const kotor = adaPerubahan(id);
  const status = bar.querySelector(".set-status");
  bar.classList.toggle("kotor", kotor);
  if (kotor) {
    bar.classList.remove("tersimpan");
    status.textContent = "Ada perubahan yang belum disimpan";
  } else if (!bar.classList.contains("tersimpan")) {
    status.textContent = "";
  }
  bar.querySelector("[data-simpan]").disabled = !kotor || f.sibuk === true;
  bar.querySelector("[data-batal]").disabled = !kotor;
}

function tandaiTersimpan(id) {
  const bar = formulir[id].el.querySelector("[data-aksi]");
  bar.classList.add("tersimpan");
  bar.classList.remove("kotor");
  bar.querySelector(".set-status").innerHTML =
    '<i class="fa-solid fa-circle-check"></i> Tersimpan';
  clearTimeout(timerTersimpan);
  timerTersimpan = setTimeout(function () {
    bar.classList.remove("tersimpan");
    segarkanAksi(id);
  }, 2600);
}

function setAwal(id) {
  formulir[id].awal = formulir[id].nilai();
  segarkanAksi(id);
}

function pasangFormulir(id) {
  const f = formulir[id];
  f.el = $(
    "form" + { profil: "Profil", toko: "Toko", notifikasi: "Notif" }[id],
  );
  const segarkan = function () {
    segarkanAksi(id);
  };
  f.el.addEventListener("input", segarkan);
  f.el.addEventListener("change", segarkan);
  f.el.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (f.sibuk || !adaPerubahan(id)) return;
    const btn = f.el.querySelector("[data-simpan]");
    f.sibuk = true;
    tombolSibuk(btn, true, "Menyimpan...");
    try {
      const berhasil = await f.simpan();
      if (berhasil) {
        setAwal(id);
        tandaiTersimpan(id);
        tampilkanToast("Perubahan disimpan.");
      }
    } catch (err) {
      console.error("Gagal menyimpan pengaturan (" + id + "):", err);
      tampilkanToast(pesanGalatFirestore(err));
    } finally {
      f.sibuk = false;
      tombolSibuk(btn, false);
      segarkanAksi(id);
    }
  });
  f.el.querySelector("[data-batal]").addEventListener("click", function () {
    f.isi(f.awal);
    segarkanAksi(id);
  });
}

function pesanGalatFirestore(err) {
  const kode = (err && err.code) || "";
  if (kode === "permission-denied")
    return "Anda tidak punya izin untuk menyimpan perubahan ini.";
  if (kode === "unavailable" || kode === "deadline-exceeded")
    return "Tidak ada koneksi. Periksa internet lalu coba lagi.";
  return "Perubahan belum tersimpan. Coba lagi sebentar.";
}

// ============================================================
// 1. PROFIL SAYA
// ============================================================

function renderAvatarProfil() {
  const inisial = (namaLengkapDari(profil) || user.email || "?")
    .charAt(0)
    .toUpperCase();
  pasangGambar($("profilAvatar"), fotoProfil, inisial);
  $("btnHapusFotoProfil").hidden = !fotoProfil;
}

function nilaiProfil() {
  return {
    nama: $("fNama").value.trim().replace(/\s+/g, " "),
    wa: nomorNasional($("fWa").value),
    foto: fotoProfil,
  };
}

function isiProfil(v) {
  $("fNama").value = v.nama;
  $("fWa").value = formatNomor(v.wa);
  fotoProfil = v.foto;
  $("galatFotoProfil").hidden = true;
  bersihkanGalat(formulir.profil.el);
  renderAvatarProfil();
}

function dataProfilAwal() {
  const wa = String(profil.noWhatsapp || "");
  return {
    nama: namaLengkapDari(profil),
    wa: nomorNasional(wa),
    foto: profil.fotoProfil || "",
  };
}

async function simpanProfil() {
  const root = formulir.profil.el;
  const v = nilaiProfil();
  bersihkanGalat(root);

  let ada = false;
  if (v.nama.length < 2) {
    setGalat(root, "nama", "Nama lengkap minimal 2 huruf.");
    ada = true;
  }
  if (v.wa && !/^8\d{8,11}$/.test(v.wa)) {
    setGalat(root, "wa", "Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.");
    ada = true;
  }
  if (ada) {
    fokusKeGalat(root);
    return false;
  }

  const bagian = v.nama.split(" ");
  const namaDepan = bagian[0];
  const namaBelakang = bagian.slice(1).join(" ");

  await updateDoc(doc(db, "users", uid), {
    namaDepan: namaDepan,
    namaBelakang: namaBelakang,
    noWhatsapp: v.wa ? "62" + v.wa : "",
    fotoProfil: v.foto ? v.foto : deleteField(),
  });

  // Nama di Firebase Auth ikut diperbarui (tidak fatal kalau gagal)
  try {
    await updateProfile(auth.currentUser, { displayName: v.nama });
  } catch (err) {
    console.warn("Nama di Auth belum diperbarui:", err);
  }

  profil.namaDepan = namaDepan;
  profil.namaBelakang = namaBelakang;
  profil.noWhatsapp = v.wa ? "62" + v.wa : "";
  profil.fotoProfil = v.foto;

  // Kabari sidebar/topbar supaya nama dan foto langsung berganti
  window.dispatchEvent(
    new CustomEvent("smartstock:profil-berubah", {
      detail: { nama: v.nama, foto: v.foto },
    }),
  );
  $("fNama").value = v.nama;
  return true;
}

function pasangFotoProfil() {
  const input = $("inputFotoProfil");
  const lbl = $("lblFotoProfil");
  lbl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener("change", async function () {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    const galat = $("galatFotoProfil");
    galat.hidden = true;
    try {
      fotoProfil = await siapkanGambar(file, 256, "potong");
      renderAvatarProfil();
      segarkanAksi("profil");
    } catch (err) {
      galat.textContent = pesanGalatGambar(err);
      galat.hidden = false;
    }
  });
  $("btnHapusFotoProfil").addEventListener("click", function () {
    fotoProfil = "";
    $("galatFotoProfil").hidden = true;
    renderAvatarProfil();
    segarkanAksi("profil");
  });
  // Nomor ditata otomatis saat diketik
  $("fWa").addEventListener("input", function () {
    const nat = nomorNasional(this.value);
    const baru = formatNomor(nat);
    if (baru !== this.value) this.value = baru;
  });
}

// ============================================================
// 2. KEAMANAN AKUN
// ============================================================

function punyaPassword() {
  return user.providerData.some((p) => p.providerId === "password");
}

function isiKeamanan() {
  const adaPass = punyaPassword();
  $("kartuPassword").hidden = !adaPass;
  $("kartuGoogle").hidden = adaPass;

  const metode = user.providerData.map(function (p) {
    if (p.providerId === "google.com") return "Google";
    if (p.providerId === "password") return "Email dan password";
    return p.providerId;
  });
  $("infoMetode").textContent = metode.join(", ") || "–";

  const meta = user.metadata || {};
  $("infoMasuk").textContent = meta.lastSignInTime
    ? formatTanggalWaktu(new Date(meta.lastSignInTime))
    : "–";
  $("infoDibuat").textContent = meta.creationTime
    ? formatTanggalWaktu(new Date(meta.creationTime))
    : "–";
  $("infoPeran").textContent = adalahOwner ? "Owner" : "Staff";
}

function levelPassword(p) {
  if (p.length < 6) return 0;
  let skor = 1;
  if (p.length >= 8) skor++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) skor++;
  else if (/[A-Za-z]/.test(p) && /\d/.test(p)) skor++;
  if (/[^A-Za-z0-9]/.test(p) || p.length >= 12) skor++;
  return Math.min(4, skor);
}

const TEKS_KEKUATAN = [
  "Minimal 6 karakter. Lebih aman jika 8 karakter atau lebih.",
  "Lemah. Tambahkan panjang atau kombinasi karakter.",
  "Cukup. Tambahkan huruf besar atau simbol agar lebih kuat.",
  "Kuat.",
  "Sangat kuat.",
];

function pasangKeamanan() {
  const form = $("formPassword");

  // Tombol mata (tampilkan/sembunyikan password)
  form.querySelectorAll("[data-lihat]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const input = $(btn.getAttribute("data-lihat"));
      const tampil = input.type === "password";
      input.type = tampil ? "text" : "password";
      btn.querySelector("i").className = tampil
        ? "fa-regular fa-eye-slash"
        : "fa-regular fa-eye";
      btn.setAttribute(
        "aria-label",
        (tampil ? "Sembunyikan " : "Tampilkan ") +
          btn
            .getAttribute("aria-label")
            .replace(/^(Tampilkan|Sembunyikan) /, ""),
      );
    });
  });

  $("fPassBaru").addEventListener("input", function () {
    const lv = levelPassword(this.value);
    const kotak = $("kekuatan");
    kotak.setAttribute("data-level", this.value ? lv : 0);
    $("kekuatanTeks").textContent = this.value
      ? TEKS_KEKUATAN[lv]
      : TEKS_KEKUATAN[0];
  });

  form.addEventListener("input", function (e) {
    const f = e.target.closest("[data-field]");
    if (f) setGalat(form, f.getAttribute("data-field"), "");
  });

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!punyaPassword()) return;
    bersihkanGalat(form);

    const lama = $("fPassLama").value;
    const baru = $("fPassBaru").value;
    const ulang = $("fPassUlang").value;

    let ada = false;
    if (!lama) {
      setGalat(form, "lama", "Masukkan password Anda saat ini.");
      ada = true;
    }
    if (baru.length < 6) {
      setGalat(form, "baru", "Password baru minimal 6 karakter.");
      ada = true;
    } else if (lama && baru === lama) {
      setGalat(form, "baru", "Password baru harus berbeda dari yang lama.");
      ada = true;
    }
    if (ulang !== baru) {
      setGalat(form, "ulang", "Password yang diulang belum sama.");
      ada = true;
    }
    if (ada) {
      fokusKeGalat(form);
      return;
    }

    const btn = $("btnGantiPass");
    tombolSibuk(btn, true, "Memperbarui...");
    try {
      const kredensial = EmailAuthProvider.credential(user.email, lama);
      await reauthenticateWithCredential(auth.currentUser, kredensial);
      await updatePassword(auth.currentUser, baru);
      form.reset();
      $("fPassBaru").dispatchEvent(new Event("input"));
      tampilkanToast("Password berhasil diperbarui.");
    } catch (err) {
      console.error("Gagal mengganti password:", err);
      const kode = (err && err.code) || "";
      if (
        kode === "auth/wrong-password" ||
        kode === "auth/invalid-credential"
      ) {
        setGalat(form, "lama", "Password saat ini salah.");
        fokusKeGalat(form);
      } else if (kode === "auth/weak-password") {
        setGalat(
          form,
          "baru",
          "Password baru terlalu lemah. Coba yang lebih panjang.",
        );
        fokusKeGalat(form);
      } else if (kode === "auth/too-many-requests") {
        tampilkanToast(
          "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.",
        );
      } else if (kode === "auth/network-request-failed") {
        tampilkanToast("Tidak ada koneksi. Periksa internet lalu coba lagi.");
      } else if (kode === "auth/requires-recent-login") {
        tampilkanToast("Sesi sudah lama. Keluar, masuk lagi, lalu ulangi.");
      } else {
        tampilkanToast(
          "Password belum berhasil diperbarui. Coba lagi sebentar.",
        );
      }
    } finally {
      tombolSibuk(btn, false);
    }
  });

  $("btnLupaPass").addEventListener("click", async function () {
    try {
      await sendPasswordResetEmail(auth, user.email);
      tampilkanToast("Tautan reset dikirim ke " + user.email + ".");
    } catch (err) {
      console.error("Gagal mengirim email reset:", err);
      tampilkanToast(
        (err && err.code) === "auth/too-many-requests"
          ? "Terlalu banyak permintaan. Coba lagi nanti."
          : "Tautan reset belum terkirim. Coba lagi sebentar.",
      );
    }
  });

  $("btnKeluar").addEventListener("click", async function () {
    await keluarRoadside();
    await signOut(auth);
    window.location.replace("login.html");
  });
}

// ============================================================
// HAPUS AKUN PERMANEN (di menu Keamanan Akun, untuk Owner & Staff)
//
// Syarat: ketik kata kunci "HAPUS" + konfirmasi identitas ulang
// (password, atau popup Google untuk akun Google).
//
// - STAFF : menghapus dokumen users/{uid} lalu akun Firebase Auth.
// - OWNER : menghapus SELURUH data toko (bahan, menu + versi, stok
//           masuk/keluar, waste, opname, laporan, pengaturan, dst.),
//           dokumen toko, dokumen akun semua Staff-nya, lalu dokumen
//           dan akun Auth milik Owner sendiri.
//
// Catatan: dari browser, akun Firebase Auth milik Staff TIDAK bisa
// dihapus oleh Owner (butuh Admin SDK / Cloud Function). Dokumen
// profil Staff dihapus sehingga mereka tidak bisa masuk lagi, tetapi
// email-nya baru benar-benar bebas setelah dihapus dari Firebase
// Console (Authentication > Users).
// ============================================================

const KATA_KUNCI_HAPUS = "HAPUS";

// Sub-koleksi langsung di bawah shops/{shopId}. "menus" ditangani
// terpisah karena punya sub-koleksi "versions".
const KOLEKSI_TOKO = [
  "ingredients",
  "stockIn",
  "stockUsage",
  "waste",
  "opnames",
  "salesLogs",
  "reports",
  "settings",
  "recipes",
  "suppliers",
];

let sedangHapusAkun = false;

async function hapusIsiKoleksi(ref) {
  const snap = await getDocs(ref);
  let batch = writeBatch(db);
  let jumlah = 0;
  for (const d of snap.docs) {
    batch.delete(d.ref);
    jumlah++;
    if (jumlah === 400) {
      await batch.commit();
      batch = writeBatch(db);
      jumlah = 0;
    }
  }
  if (jumlah > 0) await batch.commit();
}

async function hapusSemuaDataToko() {
  // Menu beserta snapshot versi resepnya
  const refMenu = collection(db, "shops", shopId, "menus");
  const snapMenu = await getDocs(refMenu);
  for (const m of snapMenu.docs) {
    await hapusIsiKoleksi(collection(m.ref, "versions"));
  }
  await hapusIsiKoleksi(refMenu);

  for (const nama of KOLEKSI_TOKO) {
    await hapusIsiKoleksi(collection(db, "shops", shopId, nama));
  }

  // Dokumen profil semua Staff toko ini
  const snapStaff = await getDocs(
    query(
      collection(db, "users"),
      where("shopId", "==", shopId),
      where("role", "==", "staff"),
    ),
  );
  for (const s of snapStaff.docs) await deleteDoc(s.ref);

  // Dokumen toko itu sendiri
  await deleteDoc(doc(db, "shops", shopId));
}

function kataKunciCocok() {
  return $("fKataKunci").value.trim().toUpperCase() === KATA_KUNCI_HAPUS;
}

function segarkanTombolHapusAkun() {
  const perluPass = punyaPassword();
  const siap =
    kataKunciCocok() && (!perluPass || $("fPassHapus").value.length > 0);
  $("btnHapusAkunYa").disabled = !siap || sedangHapusAkun;
}

function bukaDialogHapusAkun() {
  const dlg = $("dlgHapusAkun");
  bersihkanGalat(dlg);
  $("galatHapusAkun").hidden = true;
  $("fKataKunci").value = "";
  $("fPassHapus").value = "";
  $("fPassHapus").type = "password";
  $("blokPassHapus").hidden = !punyaPassword();
  $("bantuanGoogleHapus").hidden = punyaPassword();
  segarkanTombolHapusAkun();
  dlg.showModal();
  $("fKataKunci").focus();
}

async function konfirmasiIdentitas() {
  if (punyaPassword()) {
    const kredensial = EmailAuthProvider.credential(
      user.email,
      $("fPassHapus").value,
    );
    await reauthenticateWithCredential(auth.currentUser, kredensial);
  } else {
    await reauthenticateWithPopup(auth.currentUser, new GoogleAuthProvider());
  }
}

async function prosesHapusAkun() {
  if (sedangHapusAkun || !kataKunciCocok()) return;
  const dlg = $("dlgHapusAkun");
  const btn = $("btnHapusAkunYa");
  const kotakGalat = $("galatHapusAkun");
  bersihkanGalat(dlg);
  kotakGalat.hidden = true;

  sedangHapusAkun = true;
  tombolSibuk(btn, true, "Menghapus...");
  $("btnHapusAkunBatal").disabled = true;

  let tahap = "identitas";
  try {
    // 1. Pastikan benar-benar pemilik akun (juga syarat deleteUser)
    await konfirmasiIdentitas();

    // 2. Hapus data di Firestore (selagi masih login)
    tahap = "data";
    if (adalahOwner) await hapusSemuaDataToko();
    await deleteDoc(doc(db, "users", uid));

    // 3. Hapus akun login (Firebase Auth)
    tahap = "auth";
    await deleteUser(auth.currentUser);

    tampilkanToast("Akun berhasil dihapus permanen.");
    window.location.replace("login.html");
    return;
  } catch (err) {
    console.error("Gagal menghapus akun (tahap " + tahap + "):", err);
    const kode = (err && err.code) || "";
    let pesan;
    if (kode === "auth/wrong-password" || kode === "auth/invalid-credential") {
      setGalat(dlg, "passhapus", "Password salah.");
      pesan = "";
    } else if (
      kode === "auth/popup-closed-by-user" ||
      kode === "auth/cancelled-popup-request"
    ) {
      pesan = "Konfirmasi Google dibatalkan. Akun belum dihapus.";
    } else if (kode === "auth/popup-blocked") {
      pesan = "Popup Google diblokir browser. Izinkan popup lalu coba lagi.";
    } else if (kode === "auth/user-mismatch") {
      pesan = "Akun Google yang dipilih berbeda dengan akun yang sedang masuk.";
    } else if (kode === "auth/too-many-requests") {
      pesan = "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.";
    } else if (kode === "auth/network-request-failed") {
      pesan = "Tidak ada koneksi. Periksa internet lalu coba lagi.";
    } else if (kode === "permission-denied") {
      pesan =
        "Penghapusan ditolak server. Pastikan firestore.rules terbaru sudah di-deploy.";
    } else if (tahap === "auth") {
      pesan =
        "Data akun sudah terhapus, tetapi akun login belum. Keluar lalu hubungi pengembang.";
    } else {
      pesan = "Akun belum berhasil dihapus. Coba lagi sebentar.";
    }
    if (pesan) {
      // Sertakan kode galat supaya mudah dilacak saat ada masalah
      if (kode) pesan += " (kode: " + kode + ")";
      kotakGalat.textContent = pesan;
      kotakGalat.hidden = false;
    }
  } finally {
    sedangHapusAkun = false;
    tombolSibuk(btn, false);
    $("btnHapusAkunBatal").disabled = false;
    segarkanTombolHapusAkun();
  }
}

function pasangHapusAkun() {
  $("teksHapusAkun").textContent = adalahOwner
    ? "Menghapus akun Owner akan menghapus permanen seluruh data toko Anda (bahan baku, menu, resep, riwayat stok, laporan, pengaturan) dan semua akun Staff toko ini."
    : "Akun Anda akan dihapus permanen dari SmartStock dan Anda tidak bisa masuk lagi. Catatan transaksi yang pernah Anda buat tetap tersimpan di toko.";
  $("pesanHapusAkun").textContent = adalahOwner
    ? "Semua data toko dan semua akun Staff akan dihapus selamanya. Data tidak bisa dikembalikan."
    : "Akun Anda akan dihapus selamanya dan tidak bisa dikembalikan.";

  const dlg = $("dlgHapusAkun");
  $("btnBukaHapusAkun").addEventListener("click", bukaDialogHapusAkun);
  $("btnHapusAkunBatal").addEventListener("click", function () {
    if (!sedangHapusAkun) dlg.close();
  });
  // Cegah ditutup (Esc) saat proses penghapusan berjalan
  dlg.addEventListener("cancel", function (e) {
    if (sedangHapusAkun) e.preventDefault();
  });
  $("fKataKunci").addEventListener("input", segarkanTombolHapusAkun);
  $("fPassHapus").addEventListener("input", function () {
    bersihkanGalat(dlg);
    segarkanTombolHapusAkun();
  });
  dlg.querySelectorAll("[data-lihat]").forEach(function (b) {
    b.addEventListener("click", function () {
      const inp = $(b.getAttribute("data-lihat"));
      const tampil = inp.type === "password";
      inp.type = tampil ? "text" : "password";
      b.querySelector("i").className = tampil
        ? "fa-regular fa-eye-slash"
        : "fa-regular fa-eye";
    });
  });
  $("btnHapusAkunYa").addEventListener("click", prosesHapusAkun);
  $("fKataKunci").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !$("btnHapusAkunYa").disabled && !punyaPassword())
      prosesHapusAkun();
  });
}

// ============================================================
// 3. INFORMASI TOKO
// ============================================================

function nilaiToko() {
  return {
    nama: $("fNamaToko").value.trim(),
    alamat: $("fAlamat").value.trim(),
    kota: $("fKota").value.trim(),
    telepon: $("fTelpToko").value.trim(),
    buka: $("fBuka").value,
    tutup: $("fTutup").value,
    logo: logoToko,
  };
}

function renderLogoToko() {
  const nama = $("fNamaToko").value.trim() || "Toko";
  pasangGambar($("tokoLogo"), logoToko, nama.charAt(0).toUpperCase());
  $("btnHapusLogo").hidden = !logoToko || !adalahOwner;
}

function isiToko(v) {
  $("fNamaToko").value = v.nama;
  $("fAlamat").value = v.alamat;
  $("fKota").value = v.kota;
  $("fTelpToko").value = v.telepon;
  $("fBuka").value = v.buka;
  $("fTutup").value = v.tutup;
  logoToko = v.logo;
  $("galatLogo").hidden = true;
  bersihkanGalat(formulir.toko.el);
  renderLogoToko();
}

async function simpanToko() {
  const root = formulir.toko.el;
  const v = nilaiToko();
  bersihkanGalat(root);

  let ada = false;
  if (v.nama.length < 2) {
    setGalat(root, "namaToko", "Nama toko minimal 2 huruf.");
    ada = true;
  }
  if (v.telepon && !/^[0-9+()\-\s]{6,20}$/.test(v.telepon)) {
    setGalat(
      root,
      "telepon",
      "Nomor telepon hanya boleh berisi angka, spasi, +, -, atau ( ).",
    );
    ada = true;
  }
  if (ada) {
    fokusKeGalat(root);
    return false;
  }

  await setDoc(
    doc(db, "shops", shopId),
    {
      nama: v.nama,
      alamat: v.alamat,
      kota: v.kota,
      telepon: v.telepon,
      jamBuka: v.buka,
      jamTutup: v.tutup,
      logo: v.logo ? v.logo : deleteField(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    },
    { merge: true },
  );

  window.dispatchEvent(
    new CustomEvent("smartstock:toko-berubah", {
      detail: { nama: v.nama, logo: v.logo },
    }),
  );
  return true;
}

function pasangToko() {
  const input = $("inputLogoToko");
  $("lblLogoToko").addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener("change", async function () {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    $("galatLogo").hidden = true;
    try {
      logoToko = await siapkanGambar(file, 256, "muat");
      renderLogoToko();
      segarkanAksi("toko");
    } catch (err) {
      $("galatLogo").textContent = pesanGalatGambar(err);
      $("galatLogo").hidden = false;
    }
  });
  $("btnHapusLogo").addEventListener("click", function () {
    logoToko = "";
    renderLogoToko();
    segarkanAksi("toko");
  });
  $("fNamaToko").addEventListener("input", function () {
    if (!logoToko) renderLogoToko();
  });
}

async function muatToko() {
  let data = {};
  try {
    const snap = await getDoc(doc(db, "shops", shopId));
    if (snap.exists()) data = snap.data();
  } catch (err) {
    console.error("Gagal memuat informasi toko:", err);
    tampilkanToast("Informasi toko belum bisa dimuat. Muat ulang halaman.");
  }
  logoToko = typeof data.logo === "string" ? data.logo : "";
  const nilai = {
    nama: String(data.nama || data.namaToko || data.namaUsaha || ""),
    alamat: String(data.alamat || ""),
    kota: String(data.kota || ""),
    telepon: String(data.telepon || ""),
    buka: String(data.jamBuka || ""),
    tutup: String(data.jamTutup || ""),
    logo: logoToko,
  };
  isiToko(nilai);
  setAwal("toko");
}

// ============================================================
// 4. NOTIFIKASI
// ============================================================

function nilaiNotif() {
  const v = {
    hariPeringatan: Number($("fHari").value) || NOTIF_BAWAAN.hariPeringatan,
  };
  formulir.notifikasi.el.querySelectorAll("[data-kunci]").forEach(function (s) {
    v[s.getAttribute("data-kunci")] = s.checked;
  });
  return v;
}

function isiNotif(v) {
  formulir.notifikasi.el.querySelectorAll("[data-kunci]").forEach(function (s) {
    s.checked = !!v[s.getAttribute("data-kunci")];
  });
  $("fHari").value = String(v.hariPeringatan);
  if ($("fHari").value !== String(v.hariPeringatan)) $("fHari").value = "5";
  aturBarisHari();
}

function aturBarisHari() {
  const hidup = formulir.notifikasi.el.querySelector(
    '[data-kunci="stokMenipis"]',
  ).checked;
  $("barisHari").hidden = !hidup;
}

async function simpanNotif() {
  const v = nilaiNotif();
  await setDoc(
    doc(db, "shops", shopId, "settings", "notifikasi"),
    { ...v, updatedAt: serverTimestamp(), updatedBy: uid },
    { merge: true },
  );
  return true;
}

async function muatNotif() {
  let data = {};
  try {
    const snap = await getDoc(
      doc(db, "shops", shopId, "settings", "notifikasi"),
    );
    if (snap.exists()) data = snap.data();
  } catch (err) {
    console.error("Gagal memuat pengaturan notifikasi:", err);
  }
  const v = { ...NOTIF_BAWAAN };
  Object.keys(NOTIF_BAWAAN).forEach(function (k) {
    if (typeof data[k] === typeof NOTIF_BAWAAN[k]) v[k] = data[k];
  });
  isiNotif(v);
  setAwal("notifikasi");
}

// ============================================================
// 5. INTEGRASI SISTEM (Roadside Angkringan)
// ============================================================

function dengaBatasWaktu(janji, ms) {
  return Promise.race([
    janji,
    new Promise(function (_, gagal) {
      setTimeout(function () {
        gagal({ code: "timeout" });
      }, ms);
    }),
  ]);
}

async function ujiKoneksi() {
  const status = $("statusKoneksi");
  const btn = $("btnUjiKoneksi");
  integrasiSudahDiuji = true;
  btn.disabled = true;
  status.setAttribute("data-status", "cek");
  status.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Memeriksa...';
  $("intGalat").hidden = true;

  try {
    await siapRoadside;
    const [jumlah, terakhir] = await dengaBatasWaktu(
      Promise.all([
        getCountFromServer(collection(dbRoadside, "Menu")),
        getDocs(
          query(
            collection(dbRoadside, KONFIG_PESANAN.koleksi),
            orderBy(KONFIG_PESANAN.fieldUrut, "desc"),
            limit(1),
          ),
        ),
      ]),
      12000,
    );

    status.setAttribute("data-status", "ok");
    status.innerHTML = '<i class="fa-solid fa-circle-check"></i> Terhubung';
    $("intMenu").textContent = jumlah.data().count + " menu";
    if (terakhir.empty) {
      $("intPesanan").textContent = "Belum ada pesanan";
    } else {
      const waktu = bacaPesanan(terakhir.docs[0]).waktu;
      $("intPesanan").textContent = waktu
        ? formatTanggalWaktu(waktu)
        : "Ada pesanan, tetapi waktunya tidak terbaca";
    }
    $("intDiperiksa").textContent = formatTanggalWaktu(new Date());
  } catch (err) {
    console.error("Uji koneksi Roadside gagal:", err);
    const kode = (err && err.code) || "";
    status.setAttribute("data-status", "gagal");
    status.innerHTML =
      '<i class="fa-solid fa-circle-xmark"></i> Tidak terhubung';
    $("intMenu").textContent = "–";
    $("intPesanan").textContent = "–";
    $("intDiperiksa").textContent = formatTanggalWaktu(new Date());

    let pesan = "Koneksi ke Roadside belum berhasil. Coba uji lagi sebentar.";
    if (kode === "permission-denied")
      pesan =
        "Roadside menolak akses baca. Periksa aturan Firestore di project roadside-angkringan.";
    else if (kode === "timeout" || kode === "unavailable")
      pesan =
        "Roadside tidak merespons. Periksa koneksi internet lalu uji lagi.";
    else if (kode === "failed-precondition")
      pesan =
        "Koleksi Pesanan di Roadside butuh indeks untuk urutan waktu. Cek tautan indeks di konsol browser.";
    $("intGalat").textContent = pesan;
    $("intGalat").hidden = false;
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// 6. PREFERENSI APLIKASI
// ============================================================

const NAMA_TEMA = {
  terang: "Terang",
  gelap: "Gelap",
  sistem: "Ikuti perangkat",
};

function isiPreferensi() {
  const p = bacaPreferensi();
  document.querySelectorAll('input[name="tema"]').forEach(function (r) {
    r.checked = r.value === p.tema;
  });
  $("saklarAnimasi").checked = p.kurangiAnimasi;
}

function pasangPreferensi() {
  document.querySelectorAll('input[name="tema"]').forEach(function (r) {
    r.addEventListener("change", function () {
      if (!r.checked) return;
      simpanPreferensi({ tema: r.value });
      tampilkanToast("Tema diubah ke " + NAMA_TEMA[r.value] + ".");
    });
  });
  $("saklarAnimasi").addEventListener("change", function () {
    simpanPreferensi({ kurangiAnimasi: this.checked });
    tampilkanToast(this.checked ? "Animasi dikurangi." : "Animasi diaktifkan.");
  });
  $("btnResetPref").addEventListener("click", function () {
    resetPreferensi();
    isiPreferensi();
    tampilkanToast("Preferensi dikembalikan ke bawaan.");
  });
}

// ============================================================
// 7. TENTANG APLIKASI
// ============================================================

function isiTentang() {
  const i = INFO_APLIKASI;
  $("tentangVersi").textContent = "Versi " + i.versi;
  $("tentangVersi2").textContent = i.versi;
  $("tentangTahap").textContent = i.tahap;
  $("tentangPengembang").textContent = i.pengembang;
  $("tentangPlatform").textContent = i.platform;
  $("tentangHakCipta").textContent =
    "© " + new Date().getFullYear() + " " + i.nama;
  $("tentangTujuan").textContent = i.tujuan;
  $("tentangFitur").innerHTML = i.fitur
    .map(function (f) {
      return (
        '<li><i class="fa-solid ' +
        f[0] +
        '"></i><span>' +
        f[1] +
        "</span></li>"
      );
    })
    .join("");
}

// ============================================================
// 8. MANAJEMEN STAFF (khusus owner)
// Owner menambah akun Staff, melihat daftar, dan menonaktifkan /
// mengaktifkan kembali. Akun dibuat lewat `authStaff` (app cadangan)
// supaya sesi Owner tidak berganti. Dokumen profil ditulis ke
// users/{uid} dengan role "staff" (sesuai firestore.rules).
// ============================================================

let sedangTambahStaff = false;
let staffTertunda = null; // { id, nama } untuk dialog nonaktifkan

function htmlAman(t) {
  return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c];
  });
}

function pesanGalatStaff(err) {
  const kode = (err && err.code) || "";
  if (kode === "auth/email-already-in-use")
    return "Email ini sudah terdaftar. Gunakan email lain.";
  if (kode === "auth/invalid-email") return "Format email tidak valid.";
  if (kode === "auth/weak-password")
    return "Password terlalu lemah. Gunakan minimal 8 karakter.";
  if (kode === "auth/network-request-failed" || kode === "unavailable")
    return "Tidak ada koneksi. Periksa internet lalu coba lagi.";
  if (kode === "permission-denied")
    return "Anda tidak punya izin untuk menambah akun Staff.";
  return "Akun Staff belum bisa ditambahkan. Coba lagi sebentar.";
}

function pasangStaff() {
  $("formStaff").addEventListener("submit", tambahStaff);

  // Kode toko = id toko (uid Owner)
  $("kodeToko").textContent = shopId;
  $("btnSalinKodeToko").addEventListener("click", async function () {
    try {
      await navigator.clipboard.writeText(shopId);
      tampilkanToast("Kode toko disalin.");
    } catch (err) {
      const r = document.createRange();
      r.selectNodeContents($("kodeToko"));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      tampilkanToast("Kode toko dipilih, tekan salin manual.");
    }
  });

  $("daftarTunggu").addEventListener("click", function (e) {
    const btn = e.target.closest("[data-staff-aksi]");
    if (!btn) return;
    const id = btn.getAttribute("data-staff-id");
    const nama = btn.getAttribute("data-staff-nama") || "Staff ini";
    btn.disabled = true;
    if (btn.getAttribute("data-staff-aksi") === "konfirmasi") {
      ubahStatusStaff(
        id,
        "active",
        nama,
        "Akun " + nama + " dikonfirmasi. Staff sudah bisa login.",
      );
    } else {
      ubahStatusStaff(
        id,
        "rejected",
        nama,
        "Pendaftaran " + nama + " ditolak.",
      );
    }
  });

  $("daftarStaff").addEventListener("click", function (e) {
    const btn = e.target.closest("[data-staff-aksi]");
    if (!btn) return;
    const id = btn.getAttribute("data-staff-id");
    const nama = btn.getAttribute("data-staff-nama") || "Staff ini";
    if (btn.getAttribute("data-staff-aksi") === "nonaktif") {
      staffTertunda = { id: id, nama: nama };
      $("pesanStaff").textContent =
        nama +
        " tidak akan bisa login atau memakai SmartStock sampai akunnya diaktifkan lagi. Data yang pernah dicatat tetap tersimpan.";
      $("dlgStaff").showModal();
    } else {
      ubahStatusStaff(id, "active", nama);
    }
  });

  $("btnStaffBatal").addEventListener("click", function () {
    staffTertunda = null;
    $("dlgStaff").close();
  });

  $("btnStaffYa").addEventListener("click", function () {
    const t = staffTertunda;
    staffTertunda = null;
    $("dlgStaff").close();
    if (t) ubahStatusStaff(t.id, "disabled", t.nama);
  });
}

async function tambahStaff(e) {
  e.preventDefault();
  if (!adalahOwner || sedangTambahStaff) return;

  const form = $("formStaff");
  const kotak = $("galatStaff");
  bersihkanGalat(form);
  kotak.hidden = true;

  const depan = $("fStaffDepan").value.trim();
  const belakang = $("fStaffBelakang").value.trim();
  const email = $("fStaffEmail").value.trim().toLowerCase();
  const pass = $("fStaffPassword").value;

  let adaGalat = false;
  if (depan.length < 2) {
    setGalat(form, "depan", "Nama depan minimal 2 huruf.");
    adaGalat = true;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setGalat(form, "email", "Masukkan email yang valid.");
    adaGalat = true;
  }
  if (pass.length < 8) {
    setGalat(form, "password", "Password minimal 8 karakter.");
    adaGalat = true;
  }
  if (adaGalat) {
    fokusKeGalat(form);
    return;
  }

  const btn = $("btnTambahStaff");
  const teksAsal = btn.innerHTML;
  sedangTambahStaff = true;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menambahkan...';

  try {
    const cred = await createUserWithEmailAndPassword(authStaff, email, pass);
    try {
      await setDoc(doc(db, "users", cred.user.uid), {
        namaDepan: depan,
        namaBelakang: belakang,
        email: email,
        provider: "password",
        role: "staff",
        shopId: shopId,
        status: "active",
        dibuatPada: serverTimestamp(),
      });
    } catch (errTulis) {
      // Profil gagal ditulis: hapus akun login-nya supaya email
      // bisa dipakai lagi dan tidak ada akun tanpa profil.
      try {
        await deleteUser(cred.user);
      } catch (errHapus) {
        console.error("Gagal membatalkan akun Staff:", errHapus);
      }
      throw errTulis;
    }

    form.reset();
    tampilkanToast("Akun Staff " + depan + " berhasil ditambahkan.");
    await muatStaff();
  } catch (err) {
    console.error("Gagal menambah Staff:", err);
    kotak.textContent = pesanGalatStaff(err);
    kotak.hidden = false;
  } finally {
    try {
      await signOut(authStaff);
    } catch (errKeluar) {
      /* tidak ada sesi Staff tersisa */
    }
    sedangTambahStaff = false;
    btn.disabled = false;
    btn.innerHTML = teksAsal;
  }
}

async function muatStaff() {
  const wadah = $("daftarStaff");
  try {
    const snap = await getDocs(
      query(
        collection(db, "users"),
        where("shopId", "==", shopId),
        where("role", "==", "staff"),
      ),
    );
    const daftar = snap.docs.map(function (d) {
      return { id: d.id, ...d.data() };
    });
    daftar.sort(function (a, b) {
      const ta =
        a.dibuatPada && a.dibuatPada.toMillis ? a.dibuatPada.toMillis() : 0;
      const tb =
        b.dibuatPada && b.dibuatPada.toMillis ? b.dibuatPada.toMillis() : 0;
      return tb - ta;
    });
    renderTunggu(
      daftar.filter(function (x) {
        return x.status === "pending";
      }),
    );
    renderStaff(
      daftar.filter(function (x) {
        return x.status !== "pending";
      }),
    );
  } catch (err) {
    console.error("Gagal memuat daftar Staff:", err);
    wadah.innerHTML =
      '<p class="set-galat-kotak" role="alert">Daftar Staff belum bisa dimuat. Muat ulang halaman.</p>';
  }
}

// Kartu pendaftar baru yang menunggu konfirmasi Owner
function renderTunggu(daftar) {
  const kartu = $("kartuPermintaan");
  const badge = $("badgeStaffTunggu");
  kartu.hidden = !daftar.length;
  $("jumlahTunggu").textContent = daftar.length
    ? "(" + daftar.length + ")"
    : "";
  badge.hidden = !daftar.length;
  badge.textContent = daftar.length;

  $("daftarTunggu").innerHTML = daftar
    .map(function (s) {
      const nama = namaLengkapDari(s) || s.email || "Staff";
      const dibuat =
        s.dibuatPada && s.dibuatPada.toDate
          ? formatTanggalWaktu(s.dibuatPada.toDate())
          : "–";
      const attr =
        ' data-staff-id="' +
        htmlAman(s.id) +
        '" data-staff-nama="' +
        htmlAman(nama) +
        '"';
      return (
        '<div style="padding:14px 0;border-bottom:1px solid var(--line)">' +
        '<div class="set-integrasi-kepala">' +
        '<span class="set-integrasi-logo"><i class="fa-solid fa-user-clock"></i></span>' +
        '<div class="set-integrasi-judul"><h3>' +
        htmlAman(nama) +
        '</h3><p class="set-bantuan">' +
        htmlAman(s.email || "") +
        "</p></div>" +
        '<span class="set-status-koneksi" data-status="tunggu">Menunggu konfirmasi</span></div>' +
        '<div class="set-baris-aksi" style="border-top:none;margin-top:8px;padding-top:0">' +
        '<p class="set-bantuan">Mendaftar pada ' +
        htmlAman(dibuat) +
        "</p>" +
        '<div class="set-aksi-ganda">' +
        '<button type="button" class="btn-garis" data-staff-aksi="tolak"' +
        attr +
        '><i class="fa-solid fa-xmark"></i> Tolak</button>' +
        '<button type="button" class="btn-utama" data-staff-aksi="konfirmasi"' +
        attr +
        '><i class="fa-solid fa-check"></i> Konfirmasi</button>' +
        "</div></div></div>"
      );
    })
    .join("");
}

function renderStaff(daftar) {
  const wadah = $("daftarStaff");
  $("jumlahStaff").textContent = daftar.length ? "(" + daftar.length + ")" : "";

  if (!daftar.length) {
    wadah.innerHTML =
      '<p class="set-bantuan">Belum ada akun Staff. Tambahkan lewat form di atas.</p>';
    return;
  }

  wadah.innerHTML = daftar
    .map(function (s) {
      const nama = namaLengkapDari(s) || s.email || "Staff";
      const aktifAkun = s.status === "active";
      const dibuat =
        s.dibuatPada && s.dibuatPada.toDate
          ? formatTanggalWaktu(s.dibuatPada.toDate())
          : "–";
      return (
        '<div style="padding:14px 0;border-bottom:1px solid var(--line)">' +
        '<div class="set-integrasi-kepala">' +
        '<span class="set-integrasi-logo"><i class="fa-solid fa-user"></i></span>' +
        '<div class="set-integrasi-judul"><h3>' +
        htmlAman(nama) +
        '</h3><p class="set-bantuan">' +
        htmlAman(s.email || "") +
        "</p></div>" +
        '<span class="set-status-koneksi" data-status="' +
        (aktifAkun ? "ok" : "gagal") +
        '">' +
        (aktifAkun
          ? "Aktif"
          : s.status === "rejected"
            ? "Ditolak"
            : "Nonaktif") +
        "</span></div>" +
        '<div class="set-baris-aksi" style="border-top:none;margin-top:8px;padding-top:0">' +
        '<p class="set-bantuan">Ditambahkan pada ' +
        htmlAman(dibuat) +
        "</p>" +
        '<button type="button" class="btn-garis" data-staff-aksi="' +
        (aktifAkun ? "nonaktif" : "aktif") +
        '" data-staff-id="' +
        htmlAman(s.id) +
        '" data-staff-nama="' +
        htmlAman(nama) +
        '">' +
        (aktifAkun
          ? '<i class="fa-solid fa-user-slash"></i> Nonaktifkan'
          : s.status === "rejected"
            ? '<i class="fa-solid fa-user-check"></i> Setujui'
            : '<i class="fa-solid fa-user-check"></i> Aktifkan kembali') +
        "</button></div></div>"
      );
    })
    .join("");
}

async function ubahStatusStaff(id, statusBaru, nama, pesanToast) {
  if (!adalahOwner) return;
  try {
    await updateDoc(doc(db, "users", id), { status: statusBaru });
    tampilkanToast(
      pesanToast ||
        (statusBaru === "active"
          ? "Akun " + nama + " diaktifkan kembali."
          : "Akun " + nama + " dinonaktifkan."),
    );
  } catch (err) {
    console.error("Gagal mengubah status Staff:", err);
    tampilkanToast(pesanGalatFirestore(err));
  }
  await muatStaff();
}

// ============================================================
// NAVIGASI ANTAR MENU
// ============================================================

function tampilkan(id) {
  aktif = id;
  const layout = $("setLayout");

  document.querySelectorAll(".set-nav-item").forEach(function (a) {
    const cocok = a.getAttribute("data-bagian") === id;
    a.classList.toggle("aktif", cocok);
    if (cocok) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });

  document.querySelectorAll(".set-panel").forEach(function (p) {
    const cocok = p.getAttribute("data-bagian") === id;
    p.hidden = !cocok;
    p.classList.toggle("masuk", cocok);
  });

  layout.classList.toggle("detail-buka", !!id && layarKecil());

  if (id) {
    document.title = "SmartStock — Pengaturan";
    if (layarKecil()) window.scrollTo({ top: 0 });
    if (id === "keamanan") isiKeamanan();
    if (id === "integrasi" && !integrasiSudahDiuji) ujiKoneksi();
    if (id === "staff") muatStaff();
  }
}

function idDariHash() {
  const h = location.hash.replace("#", "");
  if (!BAGIAN.includes(h)) return null;
  if (!adalahOwner && BAGIAN_OWNER_SAJA.includes(h)) return null;
  return h;
}

function pindah(tujuan) {
  // Di layar lebar selalu ada menu terbuka
  if (!tujuan && !layarKecil()) tujuan = "profil";
  if (tujuan === aktif) {
    tampilkan(tujuan);
    return;
  }
  if (aktif && adaPerubahan(aktif)) {
    tujuanTertunda = tujuan;
    // Kembalikan alamat ke menu yang masih terbuka
    history.replaceState(null, "", "#" + aktif);
    $("dlgBuang").showModal();
    return;
  }
  if (tujuan && idDariHash() !== tujuan) {
    history.replaceState(null, "", "#" + tujuan);
  }
  tampilkan(tujuan);
}

function pasangNavigasi() {
  window.addEventListener("hashchange", function () {
    pindah(idDariHash());
  });

  document.querySelectorAll("[data-kembali]").forEach(function (b) {
    b.addEventListener("click", function () {
      if (aktif && adaPerubahan(aktif)) {
        tujuanTertunda = null;
        $("dlgBuang").showModal();
        return;
      }
      history.replaceState(null, "", location.pathname);
      tampilkan(null);
    });
  });

  $("btnTetap").addEventListener("click", function () {
    tujuanTertunda = null;
    $("dlgBuang").close();
  });

  $("btnBuang").addEventListener("click", function () {
    const asal = aktif;
    const tujuan = tujuanTertunda;
    tujuanTertunda = null;
    $("dlgBuang").close();
    if (asal && formulir[asal]) {
      formulir[asal].isi(formulir[asal].awal);
      segarkanAksi(asal);
    }
    if (tujuan) history.replaceState(null, "", "#" + tujuan);
    else history.replaceState(null, "", location.pathname);
    tampilkan(tujuan);
  });

  // Ubah ukuran layar: sesuaikan tampilan daftar/isi
  window
    .matchMedia("(max-width: 900px)")
    .addEventListener("change", function () {
      if (!layarKecil() && !aktif) {
        history.replaceState(null, "", "#profil");
        tampilkan("profil");
      } else {
        $("setLayout").classList.toggle("detail-buka", !!aktif && layarKecil());
      }
    });

  window.addEventListener("beforeunload", function (e) {
    if (adaPerubahanApaPun()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

// ============================================================
// START
// ============================================================

lindungiHalaman(async function ({ user: u, profil: p }) {
  renderShell({ aktif: "pengaturan", user: u, profil: p });

  user = u;
  profil = p;
  uid = u.uid;
  shopId = p.shopId;
  adalahOwner = p.role === "owner";

  ["profil", "toko", "notifikasi"].forEach(pasangFormulir);
  pasangFotoProfil();
  pasangKeamanan();
  pasangHapusAkun();
  pasangToko();
  pasangPreferensi();
  pasangNavigasi();

  // Profil, preferensi, dan tentang sudah bisa diisi langsung
  $("fEmail").value = u.email || p.email || "";
  isiProfil(dataProfilAwal());
  setAwal("profil");
  isiPreferensi();
  isiTentang();

  // Staff tidak melihat Informasi Toko, Notifikasi, Integrasi Sistem,
  // dan Manajemen Staff. Owner mengaktifkan Manajemen Staff.
  if (!adalahOwner) {
    document.querySelectorAll("[data-owner-saja]").forEach(function (el) {
      el.hidden = true;
    });
  } else {
    pasangStaff();
    muatStaff(); // badge "menunggu konfirmasi" langsung muncul
  }

  // Saklar "stok menipis" menampilkan/menyembunyikan pilihan hari
  formulir.notifikasi.el
    .querySelector('[data-kunci="stokMenipis"]')
    .addEventListener("change", aturBarisHari);

  if (adalahOwner) $("btnUjiKoneksi").addEventListener("click", ujiKoneksi);

  // Buka menu sesuai alamat (#profil, #toko, ...)
  const awal = idDariHash();
  if (awal) tampilkan(awal);
  else if (!layarKecil()) {
    history.replaceState(null, "", "#profil");
    tampilkan("profil");
  } else {
    tampilkan(null);
  }

  // Data toko & notifikasi dimuat di belakang layar (hanya owner)
  if (adalahOwner) await Promise.all([muatToko(), muatNotif()]);
});
