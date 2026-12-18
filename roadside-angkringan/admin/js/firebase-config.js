// firebase-config.js
// ============================================================
// Dua project Firebase dipakai di sini:
//
// 1. "roadside-angkringan" -> project UTAMA. Dipakai untuk Auth
//    admin, Firestore Menu/Pesanan/admin/dsb. Ini yang dipakai
//    hampir semua fitur admin (login, dashboard, kasir, dll).
//
// 2. "project-master" -> project TERPISAH yang isinya cuma
//    dokumen config/developerAccessCode (dibuat lewat
//    generate-kode-akses.html). Kode akses developer sengaja
//    dipisah di project lain biar tidak ikut ke-bundle dengan
//    data operasional toko.
//
// Kalau nanti mau ganti config salah satu project, cukup ubah
// object firebaseConfig / firebaseConfigMaster di bawah ini.
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// ------------------------------------------------------------
// Project utama: roadside-angkringan
// ------------------------------------------------------------
const firebaseConfig = {
  apiKey: "AIzaSyCSgWulLHnClHdjun2a7QNXUCTAtKRRbWM",
  authDomain: "roadside-angkringan.firebaseapp.com",
  projectId: "roadside-angkringan",
  storageBucket: "roadside-angkringan.firebasestorage.app",
  messagingSenderId: "30269258881",
  appId: "1:30269258881:web:d8e79adbc5b441358de180",
};

const app = initializeApp(firebaseConfig);
export { app };
export const db = getFirestore(app);
export const auth = getAuth(app);

// ------------------------------------------------------------
// Project kedua: project-master (khusus kode akses developer)
// Diberi nama instance "project-master" supaya tidak bentrok
// dengan app default di atas (Firebase butuh nama unik kalau
// initializeApp dipanggil lebih dari sekali di halaman yang sama).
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
// Terpisah dari `auth` (project utama) supaya sesi admin biasa dan sesi
// generator kode akses tidak saling tercampur.
export const authMaster = getAuth(appMaster);
