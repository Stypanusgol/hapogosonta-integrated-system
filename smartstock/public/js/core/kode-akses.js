// kode-akses.js
// ============================================================
// Verifikasi "Kode Akses Developer" sebelum register / login
// Google. Kode aslinya TIDAK pernah disimpan di Firestore —
// yang disimpan cuma salt & hash (SHA-256), dibuat lewat
// generate-kode-akses.html. Algoritma hash di sini harus SAMA
// persis dengan yang dipakai generator: sha256(salt + ":" + kode)
// ============================================================

import { dbMaster } from "./firebase-config.js";
import {
  doc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

async function sha256Hex(teks) {
  const data = new TextEncoder().encode(teks);
  const bufferHash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(bufferHash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ------------------------------------------------------------
// Mengembalikan { valid: boolean, pesan?: string }
// pesan cuma diisi kalau valid === false, buat ditampilkan
// langsung ke popup/error di form.
// ------------------------------------------------------------
export async function verifikasiKodeAkses(kodeInput) {
  const kode = (kodeInput || "").trim();

  if (kode === "") {
    return { valid: false, pesan: "Kode akses developer jangan kosong ya." };
  }

  let snap;
  try {
    snap = await getDoc(doc(dbMaster, "config", "developerAccessCode"));
  } catch (err) {
    console.error("Gagal mengambil kode akses developer:", err);
    return {
      valid: false,
      pesan: "Gagal memeriksa kode akses developer. Coba lagi sebentar ya.",
    };
  }

  if (!snap.exists()) {
    return {
      valid: false,
      pesan: "Kode akses developer belum dikonfigurasi di sistem.",
    };
  }

  const data = snap.data();

  if (data.isActive === false) {
    return {
      valid: false,
      pesan: "Kode akses developer sedang tidak aktif. Hubungi developer.",
    };
  }

  if (!data.salt || !data.codeHash) {
    return {
      valid: false,
      pesan: "Konfigurasi kode akses developer tidak lengkap.",
    };
  }

  const hashInput = await sha256Hex(data.salt + ":" + kode);

  if (hashInput !== data.codeHash) {
    return {
      valid: false,
      pesan: "Kode akses developer salah. Coba cek lagi ya.",
    };
  }

  return { valid: true };
}
