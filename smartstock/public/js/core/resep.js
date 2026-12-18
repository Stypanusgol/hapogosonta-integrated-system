// resep.js
// ============================================================
// Perhitungan resep yang dipakai halaman Resep & Menu (dan nanti
// Stock Usage / Dashboard). Semua fungsi MURNI: tidak menyentuh
// Firestore atau DOM, jadi gampang diuji.
//
// Bentuk data:
//   item resep  = { bahanId, nama, satuan, jumlah }   (jumlah dalam SATUAN DASAR)
//   menu        = { resep: [item], resepDingin: [item] (opsional), ... }
//
// SUHU: resep menu terdiri dari
//   - resep      : resep DASAR, berlaku untuk Panas dan Dingin.
//   - resepDingin: TAMBAHAN khusus Dingin (opsional), mis. es batu. Bahan
//                  yang belum ada di resep dasar ditambahkan; bahan yang
//                  sudah ada takarannya DIGANTI dengan angka di sini.
//   Resep yang berlaku untuk Dingin = resep dasar + tambahan Dingin
//   (lihat resepEfektif). Menu lama tanpa resepDingin tetap bekerja sama
//   persis seperti sebelumnya.
//
//   RESEP TERPISAH (resepTerpisah: true, dipakai semua resep yang disimpan
//   dari halaman Resep & Menu versi baru):
//   - resep       : resep LENGKAP untuk Panas
//   - resepDingin : resep LENGKAP untuk Dingin (takaran sendiri, bukan
//                   tambahan). Kalau kosong, Dingin mengikuti resep Panas.
//   Menu yang hanya dijual Dingin menyimpan resep yang sama di keduanya.
//   bahan       = { id, nama, satuan, currentStock, hargaPerSatuan, aktif }
//   petaBahan   = Map(id -> bahan)
// ============================================================

// Batas margin untuk warna badge (persen dari harga jual).
// Bisa disesuaikan owner nanti lewat Pengaturan.
export const MARGIN_BAGUS = 60; // >= 60% -> hijau
export const MARGIN_CUKUP = 40; // 40-59% -> kuning, di bawahnya merah

// Suhu item pesanan. Selain "Dingin" (kosong, data lama) = "Panas".
export function normalSuhu(s) {
  return String(s || "")
    .trim()
    .toLowerCase() === "dingin"
    ? "Dingin"
    : "Panas";
}

function itemResepValid(it) {
  return !!it && !!it.bahanId && Number(it.jumlah) > 0;
}

// Resep yang benar-benar dipakai untuk satu menu pada satu suhu.
// Panas  -> resep dasar.
// Dingin -> resep dasar, lalu tiap baris resepDingin: bahan yang sama
//           MENGGANTI takaran dasar, bahan baru DITAMBAHKAN.
// Baris tanpa bahan atau dengan jumlah <= 0 diabaikan. Urutan: bahan
// dasar dulu, lalu bahan tambahan. Fungsi murni, tidak mengubah menu.
export function resepEfektif(menu, suhu) {
  const dasar = (menu && menu.resep) || [];
  if (normalSuhu(suhu) !== "Dingin") return dasar.slice();
  const tambahan = (menu && menu.resepDingin) || [];
  if (menu && menu.resepTerpisah) {
    const penuh = tambahan.filter(itemResepValid);
    return penuh.length ? penuh.slice() : dasar.slice();
  }
  const hasil = dasar.slice();
  tambahan.forEach(function (it) {
    if (!itemResepValid(it)) return;
    const i = hasil.findIndex((x) => x.bahanId === it.bahanId);
    if (i >= 0) hasil[i] = it;
    else hasil.push(it);
  });
  return hasil;
}

export function buatPetaBahan(daftarBahan) {
  const peta = new Map();
  daftarBahan.forEach(function (b) {
    peta.set(b.id, b);
  });
  return peta;
}

// HPP = jumlah tiap bahan x harga per satuan dasar, dijumlahkan.
// Mengembalikan total + rincian per bahan.
export function hitungHPP(items, petaBahan) {
  let total = 0;
  let adaBahanBermasalah = false;
  const rincian = items.map(function (it) {
    const bahan = petaBahan.get(it.bahanId) || null;
    const hargaPerSatuan = bahan ? bahan.hargaPerSatuan : 0;
    const biaya = it.jumlah * hargaPerSatuan;
    const hilang = !bahan;
    const nonaktif = !!bahan && !bahan.aktif;
    if (hilang || nonaktif) adaBahanBermasalah = true;
    total += biaya;
    return {
      bahanId: it.bahanId,
      nama: bahan ? bahan.nama : it.nama,
      satuan: bahan ? bahan.satuan : it.satuan,
      jumlah: it.jumlah,
      hargaPerSatuan: hargaPerSatuan,
      biaya: biaya,
      stok: bahan ? bahan.currentStock : 0,
      hilang: hilang,
      nonaktif: nonaktif,
    };
  });
  return {
    total: total,
    rincian: rincian,
    adaBahanBermasalah: adaBahanBermasalah,
  };
}

// HPP satu menu pada suhu tertentu (resep dasar + tambahan Dingin).
export function hitungHPPMenu(menu, suhu, petaBahan) {
  return hitungHPP(resepEfektif(menu, suhu), petaBahan);
}

// Margin kotor per porsi. persen = null kalau harga jual 0.
export function hitungMargin(hargaJual, hpp) {
  const rupiah = hargaJual - hpp;
  const persen = hargaJual > 0 ? (rupiah / hargaJual) * 100 : null;
  return { rupiah: rupiah, persen: persen };
}

// Kelas badge: "ok" | "warn" | "danger" | "abu" (persen tidak ada)
export function kelasMargin(persen) {
  if (persen === null || persen === undefined || isNaN(persen)) return "abu";
  if (persen >= MARGIN_BAGUS) return "ok";
  if (persen >= MARGIN_CUKUP) return "warn";
  return "danger";
}

// Berapa porsi yang bisa dibuat dari stok sekarang.
// Bahan paling cepat habis menentukan hasilnya (bahan pembatas).
// Catatan: dihitung per menu, seolah semua stok dipakai menu itu saja.
export function estimasiPorsi(items, petaBahan) {
  let porsi = Infinity;
  let pembatas = null;
  let alasan = null;

  items.forEach(function (it) {
    if (!(it.jumlah > 0)) return; // baris kosong diabaikan
    const bahan = petaBahan.get(it.bahanId);
    let kandidat;
    let sebab;
    if (!bahan) {
      kandidat = 0;
      sebab = "hilang";
    } else if (!bahan.aktif) {
      kandidat = 0;
      sebab = "nonaktif";
    } else {
      kandidat = Math.floor(bahan.currentStock / it.jumlah + 1e-9);
      sebab = kandidat <= 0 ? "habis" : "stok";
    }
    if (kandidat < porsi) {
      porsi = kandidat;
      pembatas = bahan ? bahan.nama : it.nama;
      alasan = sebab;
    }
  });

  if (porsi === Infinity) return { porsi: 0, pembatas: null, alasan: null };
  return { porsi: porsi, pembatas: pembatas, alasan: alasan };
}

// Estimasi porsi satu menu pada suhu tertentu.
export function estimasiPorsiMenu(menu, suhu, petaBahan) {
  return estimasiPorsi(resepEfektif(menu, suhu), petaBahan);
}

function bulat6(n) {
  return Math.round(n * 1e6) / 1e6;
}

// Apakah isi resep (bahan + takaran) berubah? Urutan baris diabaikan.
// Hanya perubahan inilah yang membuat versi resep baru.
export function resepBerubah(lama, baru) {
  if (lama.length !== baru.length) return true;
  const petaLama = new Map();
  lama.forEach(function (it) {
    petaLama.set(it.bahanId, bulat6(it.jumlah));
  });
  if (petaLama.size !== lama.length) return true; // ada bahan ganda di data lama
  for (let i = 0; i < baru.length; i++) {
    const j = petaLama.get(baru[i].bahanId);
    if (j === undefined || j !== bulat6(baru[i].jumlah)) return true;
  }
  return false;
}

// Apakah resep MENU berubah untuk Panas ATAU Dingin? Yang dibandingkan
// resep yang benar-benar dipakai (resepEfektif), jadi mengubah cara
// simpan (tambahan -> resep terpisah) tanpa mengubah takaran tidak
// menaikkan versi.
export function menuResepBerubah(lama, baru) {
  return (
    resepBerubah(resepEfektif(lama, "Panas"), resepEfektif(baru, "Panas")) ||
    resepBerubah(resepEfektif(lama, "Dingin"), resepEfektif(baru, "Dingin"))
  );
}

// Resep Dingin belum diatur sendiri (masih memakai resep Panas apa adanya)
export function dinginIkutPanas(menu) {
  const tambahan = ((menu && menu.resepDingin) || []).filter(itemResepValid);
  return tambahan.length === 0;
}
