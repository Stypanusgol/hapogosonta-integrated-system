// opname.js
// ============================================================
// Logika Stock Opname (PHASE 9). Semua fungsi MURNI: tidak menyentuh
// Firestore atau DOM, jadi gampang diuji dan dipakai ulang (Analisis,
// Laporan).
//
// Istilah:
//   stok sistem  = stok bahan di SmartStock pada saat sesi dibuat (snapshot)
//   stok fisik   = hasil hitung/timbang di cafe
//   selisih      = stok fisik - stok sistem   (negatif = kurang)
//
// Satu baris pemeriksaan (item sesi):
//   { bahanId, nama, kategori, satuan, stokSistem, hargaPerSatuan,
//     fisik (angka | null), fisikInput, satuanInput,
//     alasan (kode | ""), keterangan }
// ============================================================

// Status sesi
export const STATUS = {
  draft: { teks: "Draft", kelas: "abu", ikon: "fa-pen-ruler" },
  pemeriksaan: {
    teks: "Dalam Pemeriksaan",
    kelas: "warn",
    ikon: "fa-scale-balanced",
  },
  menunggu: {
    teks: "Menunggu Persetujuan",
    kelas: "info",
    ikon: "fa-hourglass-half",
  },
  selesai: { teks: "Selesai", kelas: "ok", ikon: "fa-circle-check" },
  batal: { teks: "Dibatalkan", kelas: "danger", ikon: "fa-ban" },
};

// Sesi dengan status ini masih "terbuka" (belum final)
export const STATUS_TERBUKA = ["draft", "pemeriksaan", "menunggu"];

// Alasan selisih. Catatan: selisih opname BUKAN otomatis waste.
export const ALASAN = [
  { kode: "usage_unrecorded", label: "Penggunaan bahan tidak tercatat" },
  { kode: "waste_unrecorded", label: "Waste belum dicatat" },
  { kode: "measurement_error", label: "Kesalahan pengukuran" },
  { kode: "purchase_error", label: "Kesalahan pencatatan pembelian" },
  { kode: "recipe_error", label: "Kesalahan resep atau takaran" },
  { kode: "unknown", label: "Tidak diketahui" },
  { kode: "other", label: "Lainnya" },
];

export const PETA_ALASAN = new Map(ALASAN.map((a) => [a.kode, a]));

function bulat(n, desimal) {
  const p = Math.pow(10, desimal);
  return Math.round(n * p) / p;
}

// Selisih = fisik - sistem. null kalau fisik belum diisi.
// Dibulatkan 4 desimal supaya sisa pecahan komputer (0.1+0.2) tidak
// dianggap selisih.
export function hitungSelisih(item) {
  if (item.fisik === null || item.fisik === undefined) return null;
  return bulat(item.fisik - item.stokSistem, 4);
}

// Persen selisih terhadap stok sistem (null kalau stok sistem 0)
export function persenSelisih(item) {
  const s = hitungSelisih(item);
  if (s === null || !(item.stokSistem > 0)) return null;
  return (s / item.stokSistem) * 100;
}

// Nilai uang selisih = selisih x harga bahan (harga saat sesi dibuat)
export function nilaiSelisih(item) {
  const s = hitungSelisih(item);
  if (s === null) return 0;
  return bulat(s * (item.hargaPerSatuan || 0), 2);
}

// Kelas tampilan selisih: "nol" | "kurang" | "lebih" | "kosong"
export function jenisSelisih(item) {
  const s = hitungSelisih(item);
  if (s === null) return "kosong";
  if (s === 0) return "nol";
  return s < 0 ? "kurang" : "lebih";
}

// Ringkasan satu sesi (dipakai kartu ringkasan, riwayat, dan laporan)
export function ringkasSesi(items) {
  let terisi = 0;
  let berselisih = 0;
  let kurang = 0; // total nilai selisih negatif (angka negatif)
  let lebih = 0; // total nilai selisih positif
  items.forEach(function (it) {
    const s = hitungSelisih(it);
    if (s === null) return;
    terisi += 1;
    if (s !== 0) {
      berselisih += 1;
      const n = nilaiSelisih(it);
      if (n < 0) kurang += n;
      else lebih += n;
    }
  });
  return {
    jumlah: items.length,
    terisi: terisi,
    berselisih: berselisih,
    nilaiKurang: bulat(kurang, 2),
    nilaiLebih: bulat(lebih, 2),
    nilaiBersih: bulat(kurang + lebih, 2),
  };
}

// Item yang belum diisi stok fisiknya
export function itemBelumDiisi(items) {
  return items.filter((it) => hitungSelisih(it) === null);
}

// Item berselisih yang alasannya belum lengkap.
// "Lainnya" wajib disertai keterangan.
export function itemAlasanKurang(items) {
  return items.filter(function (it) {
    const s = hitungSelisih(it);
    if (s === null || s === 0) return false;
    if (!PETA_ALASAN.has(it.alasan)) return true;
    if (it.alasan === "other" && !String(it.keterangan || "").trim())
      return true;
    return false;
  });
}

// Penyesuaian stok saat sesi disetujui.
//
// Stok bisa berubah SETELAH snapshot (ada pembelian/penggunaan/waste
// yang dicatat selagi kru menghitung). Karena itu yang diterapkan ke stok
// terbaru adalah SELISIH-nya, bukan angka fisik mentah:
//
//     stok baru = stok sekarang + (fisik - stokSistem snapshot)
//
// Kalau tidak ada pergerakan stok sejak snapshot, hasilnya sama persis
// dengan stok fisik. Hasil tidak boleh negatif (dijepit ke 0 dan ditandai).
//
// stokSekarang: stok bahan di server pada saat persetujuan.
export function hitungPenyesuaian(item, stokSekarang) {
  const selisih = hitungSelisih(item);
  if (selisih === null) return null;
  const berubahSejakSnapshot = bulat(stokSekarang - item.stokSistem, 4);
  const mentah = bulat(stokSekarang + selisih, 4);
  const stokBaru = mentah < 0 ? 0 : mentah;
  return {
    selisih: selisih,
    stokSebelum: stokSekarang,
    stokSesudah: stokBaru,
    berubahSejakSnapshot: berubahSejakSnapshot,
    dijepit: mentah < 0,
    perluTulis: selisih !== 0,
  };
}

// Ringkasan beberapa sesi selesai pada satu periode (kartu overview)
export function ringkasPeriode(daftarSesi) {
  let sesi = 0;
  let diperiksa = 0;
  let berselisih = 0;
  let bersih = 0;
  daftarSesi.forEach(function (s) {
    sesi += 1;
    diperiksa += s.jumlahBahan || 0;
    berselisih += s.jumlahSelisih || 0;
    bersih += s.nilaiBersih || 0;
  });
  return {
    sesi: sesi,
    diperiksa: diperiksa,
    berselisih: berselisih,
    nilaiBersih: bulat(bersih, 2),
  };
}
