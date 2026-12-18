// penggunaan.js
// ============================================================
// Perhitungan penggunaan bahan baku untuk halaman Stock Usage.
// Semua fungsi MURNI (tidak menyentuh Firestore/DOM), sama seperti
// core/resep.js, jadi gampang diuji.
//
// Bentuk data:
//   pesanan  = { id, items: [{ menuId, nama, jumlah, suhu }] }   (hasil roadside-pesanan.js)
//   menu     = { docId, roadsideId, nama, versi, contoh,
//                resep: [{ bahanId, nama, satuan, jumlah }],
//                resepDingin: [{ bahanId, nama, satuan, jumlah }] (opsional) }
//
// Bahan per item dihitung menurut SUHU pesanan: Panas = resep dasar,
// Dingin = resep dasar + tambahan Dingin (core/resep.js, resepEfektif).
//   petaBahan = Map(id -> { id, nama, satuan, ... })
// ============================================================

import { normalSuhu, resepEfektif } from "./resep.js";

export function bulat(n, desimal) {
  const p = Math.pow(10, desimal);
  return Math.round(n * p) / p;
}

// Cocokkan item pesanan Roadside dengan menu SmartStock.
// Urutan: roadsideId -> ID dokumen sama -> nama sama (tanpa peduli huruf besar/kecil).
// Menu contoh (contoh: true) tidak pernah dicocokkan.
export function cariMenu(item, daftarMenu) {
  const kandidat = daftarMenu.filter(function (m) {
    return !m.contoh;
  });
  const nama = String(item.nama || "")
    .trim()
    .toLowerCase();
  return (
    kandidat.find(
      (m) => m.roadsideId && item.menuId && m.roadsideId === item.menuId,
    ) ||
    kandidat.find((m) => item.menuId && m.docId === item.menuId) ||
    kandidat.find((m) => nama && m.nama.trim().toLowerCase() === nama) ||
    null
  );
}

// Hitung bahan yang terpakai untuk satu pesanan.
// - Jumlah per menu = jumlah pesanan x takaran resep, sesuai suhunya.
//   Menu yang sama dengan suhu berbeda (Panas dan Dingin) dihitung
//   sebagai dua baris terpisah.
// - Bahan yang sama di beberapa menu dijumlahkan (mis. 180 + 90 + 90 = 360 g).
// - Kalau ada menu yang belum punya resep, pesanan TIDAK diproses
//   sama sekali (ok: false) supaya tidak terhitung setengah-setengah.
//   Begitu resepnya dilengkapi, pesanan itu otomatis ikut diproses.
export function rencanaPesanan(pesanan, daftarMenu, petaBahan) {
  const gabung = new Map(); // "docId|suhu" -> { menu, resep, suhu, jumlah }
  const tanpaResep = [];
  let adaItem = false;

  pesanan.items.forEach(function (it) {
    if (!(it.jumlah > 0)) return;
    adaItem = true;
    const suhu = normalSuhu(it.suhu);
    const m = cariMenu(it, daftarMenu);
    const resepValid = m
      ? resepEfektif(m, suhu).filter((r) => r.bahanId && r.jumlah > 0)
      : [];
    if (!m || resepValid.length === 0) {
      tanpaResep.push({
        nama: m ? m.nama : it.nama || "(tanpa nama)",
        jumlah: it.jumlah,
        alasan: m ? "resep kosong" : "belum terdaftar di Resep & Menu",
      });
      return;
    }
    const kunci = m.docId + "|" + suhu;
    const g = gabung.get(kunci) || {
      menu: m,
      resep: resepValid,
      suhu: suhu,
      jumlah: 0,
    };
    g.jumlah += it.jumlah;
    gabung.set(kunci, g);
  });

  if (!adaItem) {
    return { ok: false, alasan: "Pesanan tidak punya item.", tanpaResep: [] };
  }
  if (tanpaResep.length) {
    return {
      ok: false,
      alasan:
        "Menu belum punya resep: " +
        tanpaResep.map((t) => t.nama).join(", ") +
        ".",
      tanpaResep: tanpaResep,
    };
  }

  const total = new Map(); // bahanId -> jumlah (satuan dasar)
  const items = [];
  let jumlahMenu = 0;
  gabung.forEach(function (g) {
    jumlahMenu += g.jumlah;
    const bahan = g.resep.map(function (r) {
      const sub = bulat(r.jumlah * g.jumlah, 6);
      total.set(r.bahanId, bulat((total.get(r.bahanId) || 0) + sub, 6));
      const b = petaBahan.get(r.bahanId);
      return {
        bahanId: r.bahanId,
        bahanNama: b ? b.nama : r.nama,
        satuan: b ? b.satuan : r.satuan,
        perPorsi: r.jumlah,
        total: sub,
      };
    });
    items.push({
      menuId: g.menu.docId,
      nama: g.menu.nama,
      jumlah: g.jumlah,
      suhu: g.suhu,
      versi: g.menu.versi,
      bahan: bahan,
    });
  });

  return { ok: true, items: items, total: total, jumlahMenu: jumlahMenu };
}

// Total pemakaian per bahan dari daftar catatan penggunaan.
// Catatan yang dibatalkan tidak dihitung.
export function ringkasPerBahan(daftarUsage) {
  const peta = new Map();
  daftarUsage.forEach(function (u) {
    if (u.batal) return;
    u.rincian.forEach(function (r) {
      const e = peta.get(r.bahanId) || {
        bahanId: r.bahanId,
        nama: r.bahanNama,
        satuan: r.satuan,
        otomatis: 0,
        manual: 0,
        total: 0,
      };
      e[u.jenis] = bulat(e[u.jenis] + r.jumlah, 6);
      e.total = bulat(e.total + r.jumlah, 6);
      peta.set(r.bahanId, e);
    });
  });
  return [...peta.values()].sort(
    (a, b) => b.total - a.total || a.nama.localeCompare(b.nama, "id"),
  );
}
