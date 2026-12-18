// ============================================================
//  load-kategori.js
//  Daftar KATEGORI menu yang bisa dikustomisasi admin.
//  Disimpan di Firestore collection "Kategori":
//    { nama: "Coffee", ikon: "mug-saucer", urutan: 1 }
//  Dipakai bersama oleh: menu.html (pelanggan), admin/menu-admin.html
//  dan admin/kasir. Begitu admin menambah / mengubah / menghapus /
//  mengurutkan kategori, semua halaman itu ikut berubah realtime.
//
//  Cara pakai:
//    import { dengarkanKategori } from "/js/load-kategori.js";
//    dengarkanKategori(db, function (daftar) { ... });
//
//  Menu menyimpan NAMA kategorinya (field "kategori"), jadi data
//  menu lama tetap cocok. Kalau collection masih kosong (belum
//  pernah diatur), dipakai KATEGORI_BAWAAN supaya semuanya tetap jalan.
// ============================================================

import {
  collection,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const NAMA_KOLEKSI_KATEGORI = "Kategori";

// Kategori awal (sama dengan yang dulu hardcode). id tetap supaya
// proses "isi otomatis" dari halaman admin aman dijalankan berulang.
export const KATEGORI_BAWAAN = [
  { id: "kat_coffee", nama: "Coffee", ikon: "mug-saucer", urutan: 1 },
  { id: "kat_non_coffee", nama: "Non Coffee", ikon: "glass-water", urutan: 2 },
  { id: "kat_tea", nama: "Tea", ikon: "leaf", urutan: 3 },
];

// Pilihan ikon (Font Awesome 6 Free, "fa-solid") untuk admin.
export const IKON_PILIHAN = [
  { ikon: "mug-saucer", label: "Cangkir" },
  { ikon: "mug-hot", label: "Minuman panas" },
  { ikon: "glass-water", label: "Gelas" },
  { ikon: "leaf", label: "Daun / Tea" },
  { ikon: "martini-glass-citrus", label: "Mocktail" },
  { ikon: "lemon", label: "Lemon" },
  { ikon: "burger", label: "Burger" },
  { ikon: "utensils", label: "Makanan" },
  { ikon: "bowl-rice", label: "Nasi" },
  { ikon: "bowl-food", label: "Mangkuk" },
  { ikon: "drumstick-bite", label: "Ayam" },
  { ikon: "hotdog", label: "Hotdog" },
  { ikon: "pizza-slice", label: "Pizza" },
  { ikon: "bread-slice", label: "Roti" },
  { ikon: "cookie-bite", label: "Kue / Snack" },
  { ikon: "cake-candles", label: "Cake" },
  { ikon: "ice-cream", label: "Es krim" },
  { ikon: "egg", label: "Telur" },
  { ikon: "fish", label: "Seafood" },
  { ikon: "star", label: "Spesial" },
];

const IKON_VALID = IKON_PILIHAN.map((i) => i.ikon);

export function ikonAman(ikon) {
  return IKON_VALID.includes(ikon) ? ikon : "tag";
}

// Kelas Font Awesome lengkap untuk 1 kategori, mis. "fa-solid fa-leaf"
export function kelasIkon(ikon) {
  return "fa-solid fa-" + ikonAman(ikon);
}

export function escapeHtml(teks) {
  return String(teks == null ? "" : teks)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Dengarkan daftar kategori secara realtime.
 * @param {import("firebase/firestore").Firestore} db
 * @param {(daftar: {id:string,nama:string,ikon:string,urutan:number}[], info:{kosong:boolean,dariCache:boolean}) => void} callback
 *   daftar sudah terurut. info.kosong = true kalau collection belum
 *   berisi apa pun (daftar yang dikirim = KATEGORI_BAWAAN).
 * @returns {() => void} fungsi unsubscribe
 */
export function dengarkanKategori(db, callback) {
  return onSnapshot(
    collection(db, NAMA_KOLEKSI_KATEGORI),
    function (snap) {
      const daftar = [];
      snap.forEach(function (d) {
        const data = d.data();
        const nama = String(data.nama || "").trim();
        if (!nama) return;
        daftar.push({
          id: d.id,
          nama: nama,
          ikon: ikonAman(data.ikon),
          urutan: data.urutan != null ? Number(data.urutan) || 0 : 0,
        });
      });
      daftar.sort(function (a, b) {
        return a.urutan - b.urutan || a.nama.localeCompare(b.nama, "id");
      });
      if (daftar.length === 0) {
        callback(KATEGORI_BAWAAN.slice(), {
          kosong: true,
          dariCache: snap.metadata.fromCache,
        });
      } else {
        callback(daftar, { kosong: false, dariCache: snap.metadata.fromCache });
      }
    },
    function (err) {
      console.error("load-kategori: gagal memuat koleksi Kategori:", err);
      callback(KATEGORI_BAWAAN.slice(), { kosong: true, dariCache: true });
    },
  );
}
