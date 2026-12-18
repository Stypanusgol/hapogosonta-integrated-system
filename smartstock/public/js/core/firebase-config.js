// firebase-config.js
// ============================================================
// Tiga project Firebase dipakai di sini:
//
// 1. "smart-stok" -> project UTAMA. Dipakai untuk Auth
//    (owner/staff), Firestore data SmartStock (bahan, resep,
//    stok, opname, dsb). Ini yang dipakai hampir semua fitur
//    (login, dashboard, sidebar, dll).
//
// 2. "roadside-angkringan" -> project TERPISAH yang HANYA DIBACA.
//    Sumber data Menu dan Pesanan (online + kasir manual) untuk
//    mengurangi stok bahan berdasarkan resep. SmartStock tidak
//    boleh menulis ke project ini.
//
// 3. "project-master" -> project TERPISAH yang isinya cuma
//    dokumen config/developerAccessCode (dibuat lewat
//    generate-kode-akses.html). Kode akses developer sengaja
//    dipisah di project lain biar tidak ikut ke-bundle dengan
//    data operasional toko.
//
// Kalau nanti mau ganti config salah satu project, cukup ubah
// object firebaseConfig / firebaseConfigRoadside /
// firebaseConfigMaster di bawah ini.
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth,
  initializeAuth,
  inMemoryPersistence,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// ------------------------------------------------------------
// Project utama: smart-stok
// ------------------------------------------------------------
const firebaseConfig = {
  apiKey: "AIzaSyBF_k-n7siQPznlBGvExNDljFAEhe3A1R0",
  authDomain: "smart-stok.firebaseapp.com",
  projectId: "smart-stok",
  storageBucket: "smart-stok.firebasestorage.app",
  messagingSenderId: "809595304663",
  appId: "1:809595304663:web:8873337af081caec550e92",
};

const app = initializeApp(firebaseConfig);
export { app };
export const db = getFirestore(app);
export const auth = getAuth(app);

// ------------------------------------------------------------
// Auth cadangan KHUSUS Manajemen Staff (Pengaturan).
// Owner membuat akun Staff lewat createUserWithEmailAndPassword.
// Kalau dipakai di `auth` utama, Firebase otomatis login sebagai
// Staff baru dan Owner ikut keluar. Karena itu dipakai app kedua
// (project yang sama) dengan sesi hanya di memori, jadi sesi Owner
// di `auth` tidak terganggu dan tidak ada sesi Staff yang tersisa.
// ------------------------------------------------------------
const appStaff = initializeApp(firebaseConfig, "staff-creator");
export const authStaff = initializeAuth(appStaff, {
  persistence: inMemoryPersistence,
});

// ------------------------------------------------------------
// Project kedua: roadside-angkringan (data pesanan & menu)
// HANYA DIBACA. Diberi nama instance "roadside" supaya tidak
// bentrok dengan app default di atas (Firebase butuh nama unik
// kalau initializeApp dipanggil lebih dari sekali di halaman
// yang sama). Tidak ada auth di sini: Menu dan Pesanan di
// roadside sudah boleh dibaca publik oleh rules-nya.
// ------------------------------------------------------------
const firebaseConfigRoadside = {
  apiKey: "AIzaSyCSgWulLHnClHdjun2a7QNXUCTAtKRRbWM",
  authDomain: "roadside-angkringan.firebaseapp.com",
  projectId: "roadside-angkringan",
  storageBucket: "roadside-angkringan.firebasestorage.app",
  messagingSenderId: "30269258881",
  appId: "1:30269258881:web:d8e79adbc5b441358de180",
};

const appRoadside = initializeApp(firebaseConfigRoadside, "roadside");
export { appRoadside };
export const dbRoadside = getFirestore(appRoadside);
// Login admin Roadside: rules Roadside hanya mengizinkan admin melihat
// daftar Pesanan (lihat core/roadside-auth.js).
export const authRoadside = getAuth(appRoadside);

// ------------------------------------------------------------
// Project ketiga: project-master (khusus kode akses developer)
// Diberi nama instance "project-master" supaya tidak bentrok
// dengan app lain di atas.
// ------------------------------------------------------------
const firebaseConfigMaster = {
  apiKey: "AIzaSyCJBlIrz4YMNPz_yyQ6Rfr95WQf4eMDUu0",
  authDomain: "project-master-aa085.firebaseapp.com",
  projectId: "project-master-aa085",
  storageBucket: "project-master-aa085.firebasestorage.app",
  messagingSenderId: "252204328814",
  appId: "1:252204328814:web:788724caa1986acdb9c37f",
};

const appMaster = initializeApp(firebaseConfigMaster, "project-master");
export { appMaster };
export const dbMaster = getFirestore(appMaster);
// authMaster dipakai KHUSUS oleh generate-kode-akses.html, buat gerbang
// Google Sign-In sebelum boleh menulis ke config/developerAccessCode.
// Terpisah dari `auth` (project utama) supaya sesi login biasa dan sesi
// generator kode akses tidak saling tercampur.
export const authMaster = getAuth(appMaster);
