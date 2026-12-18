// ============================================================
//  load-menu.js
//  Membaca collection "Menu" dari Firestore secara realtime
//  dan mengirim hasilnya ke pemanggil lewat callback — dipakai
//  oleh menu.html (publik) supaya daftar menu tidak lagi
//  hardcode, dan otomatis ikut berubah begitu admin
//  menambah/mengedit/menghapus menu dari menu-admin.html.
//
//  Cara pakai (lihat contoh nyata di js/menu.js):
//
//    import { dengarkanMenu } from "./load-menu.js";
//
//    dengarkanMenu(function (daftarMenu) {
//      DATA_MENU = daftarMenu;
//      renderGrid();
//    });
//
//  Bentuk tiap item persis sama seperti DATA_MENU statis yang
//  lama, jadi seluruh kode render kartu/modal di menu.js tidak
//  perlu diubah — cuma sumber datanya saja yang beda.
// ============================================================

import { db } from "./firebase-config.js";
import {
  collection,
  onSnapshot,
  query,
  orderBy,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const NAMA_KOLEKSI = "Menu";

// Ubah 1 dokumen Firestore -> bentuk item yang dipakai menu.js
function petakanDokumen(docSnap) {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    kategori: data.kategori || "Coffee",
    suhu: data.suhu || "Panas",
    nama: data.nama || "Tanpa nama",
    harga: Number(data.harga) || 0,
    // harga khusus varian Dingin. null = sama dengan harga Panas.
    hargaDingin: Number(data.hargaDingin) > 0 ? Number(data.hargaDingin) : null,
    rating: data.rating != null ? Number(data.rating) : null,
    stok: data.stok != null ? Number(data.stok) : 0,
    deskripsi: data.deskripsi || "",
    gambar: data.gambar || "",
    status: data.status || "ready", // "ready" | "sold-out"
  };
}

/**
 * Harga satu menu sesuai suhu yang dipilih ("Panas" / "Dingin").
 * `harga` = harga Panas. Kalau `hargaDingin` tidak diisi admin, harga
 * Dingin dianggap sama dengan harga Panas.
 */
export function hargaUntukSuhu(item, suhu) {
  if (suhu === "Dingin" && item.hargaDingin) return item.hargaDingin;
  return item.harga;
}

/**
 * Dengarkan perubahan collection "Menu" secara realtime.
 * callback dipanggil dengan array menu setiap kali ada
 * perubahan (tambah/edit/hapus) di Firestore, termasuk saat
 * pertama kali dipasang.
 *
 * @param {(daftarMenu: object[]) => void} callback
 * @returns {() => void} fungsi untuk berhenti mendengarkan (unsubscribe)
 */
export function dengarkanMenu(callback) {
  const kirimHasil = (snap) => {
    const daftar = [];
    snap.forEach((docSnap) => daftar.push(petakanDokumen(docSnap)));
    callback(daftar);
  };

  const tanganiError = (err) => {
    console.error("load-menu: gagal mendengarkan koleksi Menu:", err);
    callback([]);
  };

  try {
    // Urutkan berdasarkan "urutan" (angka manual dari admin) kalau
    // ada, supaya admin bisa atur posisi kartu di menu.html.
    const q = query(collection(db, NAMA_KOLEKSI), orderBy("urutan", "asc"));
    return onSnapshot(q, kirimHasil, function () {
      // Fallback: field "urutan" belum ada di semua dokumen / index
      // belum siap -> dengarkan tanpa orderBy supaya tetap tampil.
      return onSnapshot(collection(db, NAMA_KOLEKSI), kirimHasil, tanganiError);
    });
  } catch (err) {
    tanganiError(err);
    return function () {};
  }
}
