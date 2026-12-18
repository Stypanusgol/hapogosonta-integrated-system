// foto-catatan.js
// ============================================================
// Mengubah hasil bacaan foto catatan (teks tulisan tangan/ketikan)
// menjadi pengurangan stok bahan. Semua fungsi MURNI (tidak
// menyentuh Firestore/DOM/AI), sama seperti core/penggunaan.js.
//
// Dua jenis baris yang dikenali:
//   1. MENU   : "americano 2x", "2 americano", "es kopi aren x3"
//               -> jumlah menu x takaran resep = bahan terpakai.
//   2. BAHAN  : "kopi 30g", "susu 200 ml", "gula 1 kg"
//               -> langsung mengurangi bahan tsb.
//
// Bentuk baris dari AI (sudah dirapikan oleh baca-foto.js):
//   { teks, jenis: "menu"|"bahan"|"tidak_jelas", nama, cocok,
//     jumlah, satuan, yakin: "tinggi"|"sedang"|"rendah" }
//
// Hasil susunHasil():
//   {
//     baris:   [{ teks, status, ... }]   // satu per baris foto, untuk ditampilkan
//     gabung:  [{ bahanId, bahan, dasar, sumber[] }]  // total per bahan (satuan dasar)
//     peringatan: [string]
//   }
// status: "menu" | "bahan" | "tanpa-resep" | "tidak-dikenal" | "satuan-salah" | "kosong"
// ============================================================

import { bulat } from "./penggunaan.js";

// ---------- Normalisasi teks ----------

export function normalisasi(teks) {
  return String(teks || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------- Satuan ----------
// Kata satuan yang ditulis orang -> { jenis: "g"|"ml"|"pcs", faktor }
const SATUAN_TULIS = {
  g: { jenis: "g", faktor: 1 },
  gr: { jenis: "g", faktor: 1 },
  gram: { jenis: "g", faktor: 1 },
  kg: { jenis: "g", faktor: 1000 },
  kilo: { jenis: "g", faktor: 1000 },
  kilogram: { jenis: "g", faktor: 1000 },
  ons: { jenis: "g", faktor: 100 },
  ml: { jenis: "ml", faktor: 1 },
  cc: { jenis: "ml", faktor: 1 },
  l: { jenis: "ml", faktor: 1000 },
  lt: { jenis: "ml", faktor: 1000 },
  ltr: { jenis: "ml", faktor: 1000 },
  liter: { jenis: "ml", faktor: 1000 },
  pcs: { jenis: "pcs", faktor: 1 },
  pc: { jenis: "pcs", faktor: 1 },
  buah: { jenis: "pcs", faktor: 1 },
  biji: { jenis: "pcs", faktor: 1 },
  butir: { jenis: "pcs", faktor: 1 },
  lembar: { jenis: "pcs", faktor: 1 },
  bungkus: { jenis: "pcs", faktor: 1 },
  sachet: { jenis: "pcs", faktor: 1 },
};

export function bacaSatuan(teks) {
  if (teks === null || teks === undefined) return null;
  const k = normalisasi(teks).replace(/\s/g, "");
  return SATUAN_TULIS[k] || null;
}

// ---------- Pencocokan nama ----------

function jarakEdit(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

function skorKemiripan(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const panjang = Math.max(a.length, b.length);
  let skor = 1 - jarakEdit(a, b) / panjang;

  // Salah satu memuat yang lain ("kopi" vs "kopi arabika") -> cukup tinggi
  if (a.includes(b) || b.includes(a)) {
    const pendek = Math.min(a.length, b.length);
    if (pendek >= 3) skor = Math.max(skor, 0.72 + 0.2 * (pendek / panjang));
  }

  // Kata-kata yang sama, urutan bebas ("aren es kopi" vs "es kopi aren")
  const ta = a.split(" ").filter(Boolean).sort();
  const tb = b.split(" ").filter(Boolean).sort();
  if (ta.join(" ") === tb.join(" ")) skor = Math.max(skor, 0.95);
  return skor;
}

const AMBANG_COCOK = 0.74;
const SELISIH_MIN = 0.06; // beda tipis dengan kandidat kedua = ragu-ragu

// Cari item terbaik dari `daftar` (tiap item punya .nama).
// Mengembalikan { item, skor, ragu } atau null. Kalau dua kandidat
// hampir sama bagusnya, `ragu: true` supaya pengguna diminta memeriksa.
export function cocokkanNama(nama, daftar) {
  const n = normalisasi(nama);
  if (!n) return null;
  const nilai = daftar
    .map((item) => ({ item, skor: skorKemiripan(n, normalisasi(item.nama)) }))
    .filter((x) => x.skor >= AMBANG_COCOK)
    .sort((a, b) => b.skor - a.skor);
  if (!nilai.length) return null;
  const ragu =
    nilai[0].skor < 1 &&
    nilai.length > 1 &&
    nilai[0].skor - nilai[1].skor < SELISIH_MIN;
  return { item: nilai[0].item, skor: nilai[0].skor, ragu: ragu };
}

// ---------- Susun hasil ----------

function angka(v) {
  const n = typeof v === "number" ? v : parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
}

export function susunHasil(barisAI, daftarMenu, daftarBahan) {
  const menuPakai = daftarMenu.filter((m) => !m.contoh && m.aktif !== false);
  const bahanPakai = daftarBahan.filter((b) => b.aktif);
  const total = new Map(); // bahanId -> { bahanId, bahan, dasar, sumber[] }
  const baris = [];
  const peringatan = [];

  function tambah(bahan, dasar, sumber) {
    const e = total.get(bahan.id) || {
      bahanId: bahan.id,
      bahan: bahan,
      dasar: 0,
      sumber: [],
    };
    e.dasar = bulat(e.dasar + dasar, 6);
    if (!e.sumber.includes(sumber)) e.sumber.push(sumber);
    total.set(bahan.id, e);
  }

  (barisAI || []).forEach(function (r) {
    const teks = String(r.teks || r.nama || "").trim();
    const nama = String(r.cocok || r.nama || "").trim();
    const jumlah = angka(r.jumlah);
    const satuan = bacaSatuan(r.satuan);
    const dasarBase = { teks: teks, yakin: r.yakin || "sedang" };

    if (!teks && !nama) return;
    if (!nama || r.jenis === "tidak_jelas") {
      baris.push({
        ...dasarBase,
        status: "tidak-dikenal",
        alasan: "Tulisan tidak terbaca jelas.",
      });
      return;
    }

    // Satuan berat/volume => ini BAHAN. Tanpa satuan (atau pcs) => utamanya MENU.
    const adaSatuanTakaran =
      satuan && (satuan.jenis === "g" || satuan.jenis === "ml");
    const urutan = adaSatuanTakaran
      ? ["bahan"]
      : r.jenis === "bahan"
        ? ["bahan", "menu"]
        : ["menu", "bahan"];

    let selesai = false;
    for (const jenis of urutan) {
      if (selesai) break;

      if (jenis === "menu") {
        const hit =
          cocokkanNama(nama, menuPakai) || cocokkanNama(r.nama, menuPakai);
        if (!hit) continue;
        const porsi = jumlah > 0 ? jumlah : 1;
        const resep = hit.item.resep.filter((x) => x.bahanId && x.jumlah > 0);
        if (!resep.length) {
          baris.push({
            ...dasarBase,
            status: "tanpa-resep",
            nama: hit.item.nama,
            jumlah: porsi,
            alasan:
              'Menu "' +
              hit.item.nama +
              '" belum punya resep, stok tidak bisa dihitung.',
          });
          selesai = true;
          break;
        }
        const bahanTerhitung = [];
        resep.forEach(function (x) {
          const b = daftarBahan.find((d) => d.id === x.bahanId);
          if (!b || !b.aktif) {
            peringatan.push(
              'Bahan "' +
                (x.nama || "?") +
                '" di resep ' +
                hit.item.nama +
                " sudah nonaktif/dihapus, dilewati.",
            );
            return;
          }
          const sub = bulat(x.jumlah * porsi, 6);
          tambah(b, sub, hit.item.nama + " ×" + porsi);
          bahanTerhitung.push({ nama: b.nama, satuan: b.satuan, jumlah: sub });
        });
        baris.push({
          ...dasarBase,
          status: "menu",
          nama: hit.item.nama,
          jumlah: porsi,
          bahan: bahanTerhitung,
          ragu: hit.ragu || r.yakin === "rendah",
          adaPecahan: porsi !== Math.round(porsi),
        });
        selesai = true;
      } else {
        const hit =
          cocokkanNama(nama, bahanPakai) || cocokkanNama(r.nama, bahanPakai);
        if (!hit) continue;
        if (!(jumlah > 0)) {
          baris.push({
            ...dasarBase,
            status: "satuan-salah",
            nama: hit.item.nama,
            alasan: "Jumlah untuk " + hit.item.nama + " tidak terbaca.",
          });
          selesai = true;
          break;
        }
        // Satuan kosong => pakai satuan dasar bahan (mis. "telur 3" = 3 pcs)
        const s = satuan || { jenis: hit.item.satuan, faktor: 1 };
        if (s.jenis !== hit.item.satuan) {
          baris.push({
            ...dasarBase,
            status: "satuan-salah",
            nama: hit.item.nama,
            alasan:
              hit.item.nama +
              " disimpan dalam " +
              hit.item.satuan +
              ", tapi di foto ditulis " +
              (r.satuan || "tanpa satuan") +
              ".",
          });
          selesai = true;
          break;
        }
        const dasar = bulat(jumlah * s.faktor, 6);
        tambah(hit.item, dasar, "tulisan: " + (teks || nama));
        baris.push({
          ...dasarBase,
          status: "bahan",
          nama: hit.item.nama,
          jumlah: dasar,
          satuan: hit.item.satuan,
          ragu: hit.ragu || r.yakin === "rendah",
        });
        selesai = true;
      }
    }

    if (!selesai) {
      baris.push({
        ...dasarBase,
        status: "tidak-dikenal",
        nama: nama,
        alasan: 'Tidak ada menu atau bahan yang cocok dengan "' + nama + '".',
      });
    }
  });

  if (!baris.length) {
    baris.push({
      teks: "",
      status: "kosong",
      alasan: "Tidak ada tulisan yang terbaca di foto.",
    });
  }

  const gabung = [...total.values()].sort((a, b) =>
    a.bahan.nama.localeCompare(b.bahan.nama, "id"),
  );
  return { baris: baris, gabung: gabung, peringatan: peringatan };
}
