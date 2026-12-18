// roadside-pesanan.js
// ============================================================
// Adapter pembaca PESANAN dari project Firebase "roadside-angkringan"
// (HANYA DIBACA, SmartStock tidak pernah menulis ke sana).
// Melihat daftar pesanan butuh login admin Roadside (roadside-auth.js).
//
// Disesuaikan dengan kode Roadside yang asli (struk.js, kasir.js,
// pesanan.js). Koleksi: "Pesanan". Rules Roadside hanya mengizinkan
// admin melihat daftarnya.
//
// Bentuk dokumen pesanan di Roadside:
//   nomorPesanan   "USER007-123" (online) / "Pesanan01" (kasir)
//   namaPembeli    nama pelanggan / "Pelanggan Langsung" (kasir)
//   meja           nomor meja / "Kasir"
//   userId         "USER007" (online) / null (kasir)
//   sumber         "kasir" HANYA untuk pesanan kasir; online tidak punya
//   items[]        { id, nama, harga, qty, suhu, catatan }
//                  id = ID dokumen di koleksi Menu Roadside
//   total, metodeBayar ("cash" | "qris" | null)
//   status         lihat tabel di bawah
//   waktu          Timestamp saat pesanan dibuat (dipakai mengurutkan)
//   dibayarPada, selesaiPada   Timestamp (kalau sudah)
//
// Alur status di Roadside, dan kapan stok BARU dikurangi:
//
//   ONLINE (pelanggan lewat website/QR meja)
//     menunggu_pembayaran     belum bayar, belum dibuat      -> tidak
//     menunggu_konfirmasi     cek bukti QRIS                 -> tidak
//     diproses                bayar dipilih, minuman dibuat  -> YA
//     selesai_belum_bayar     minuman selesai, belum dicatat -> YA
//     selesai                 transaksi selesai              -> YA
//     dibatalkan                                             -> tidak
//
//   KASIR (pesanan manual, sumber = "kasir")
//     menunggu_pembayaran     "Pesanan Aktif", item masih
//                             bisa ditambah                  -> tidak
//     selesai                 dibayar & diselesaikan kasir   -> YA
//     (pesanan kasir yang dibatalkan dihapus dari Roadside,
//      jadi tidak pernah sampai ke sini)
//
// Satu pesanan tidak pernah dipotong dua kali: catatan di SmartStock
// memakai ID tetap "order_{idPesanan}" (lihat stock-usage.js).
//
// Untuk halaman KEUANGAN ada pembaca tambahan di bagian paling bawah
// file ini (bacaPesananKeuangan, ambilPesananRentang,
// langgananPesananRentang). Fungsi untuk Stock Usage tidak diubah.
//
// Bentuk hasil (sudah dirapikan) yang dipakai halaman Stock Usage:
//   { id, waktu: Date|null, statusAsli, produksi, batal, sumber, label,
//     items: [{ menuId, nama, jumlah, suhu }] }
//   sumber: "Online" (pelanggan) atau "Kasir" (manual)
//   suhu: "Panas" | "Dingin" (dari field items[].suhu di Roadside; kosong
//         atau tidak dikenal dianggap "Panas"). Dipakai supaya resep Dingin
//         (mis. tambahan es batu) bisa berbeda dari resep Panas.
// ============================================================

import { dbRoadside } from "./firebase-config.js";
import { siapRoadside } from "./roadside-auth.js";
import {
  collection,
  getDocs,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const KONFIG_PESANAN = {
  // Nama koleksi pesanan di project roadside-angkringan
  koleksi: "Pesanan",
  // Field waktu pesanan dibuat (Timestamp). Dipakai untuk mengurutkan;
  // dokumen tanpa field ini tidak ikut terbaca.
  fieldUrut: "waktu",
  // Berapa pesanan terbaru yang dipantau. Kalau SmartStock tidak dibuka
  // lama dan pesanan menumpuk lebih dari ini, yang lebih lama terlewat.
  batasMuat: 300,

  // Status yang berarti minuman SUDAH/SEDANG dibuat -> bahan dikurangi.
  // (huruf kecil; spasi dan _ dianggap tanda hubung)
  statusProduksi: ["diproses", "selesai-belum-bayar", "selesai"],
  // Status batal: TIDAK PERNAH memicu pengurangan stok
  statusBatal: ["dibatalkan"],
  // Pesanan tanpa field status dianggap "menunggu_pembayaran" oleh
  // Roadside, jadi belum diproduksi.
  anggapProduksiTanpaStatus: false,
};

function kunciStatus(s) {
  return String(s || "")
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-");
}

function ambilWaktu(x) {
  const kandidat = [KONFIG_PESANAN.fieldUrut, "createdAt", "waktu", "tanggal"];
  for (let i = 0; i < kandidat.length; i++) {
    const v = x[kandidat[i]];
    if (v && typeof v.toDate === "function") return v.toDate();
  }
  // Cadangan: waktu dari perangkat pelanggan/kasir (teks ISO)
  if (typeof x.waktuLokal === "string") {
    const d = new Date(x.waktuLokal);
    if (!isNaN(d)) return d;
  }
  return null;
}

// Suhu item pesanan. Roadside menyimpan "Panas" atau "Dingin" per item;
// selain "Dingin" (termasuk kosong, data lama) dianggap "Panas".
export function normalSuhu(s) {
  return String(s || "")
    .trim()
    .toLowerCase() === "dingin"
    ? "Dingin"
    : "Panas";
}

function ambilItems(x) {
  const mentah = x.items || x.pesanan || x.cart || x.keranjang || x.menu;
  const hasil = [];
  if (Array.isArray(mentah)) {
    mentah.forEach(function (it) {
      if (!it || typeof it !== "object") return;
      const jumlah = Number(it.qty ?? it.quantity ?? it.jumlah ?? it.jml ?? 0);
      hasil.push({
        menuId: String(it.id || it.menuId || it.idMenu || it.menu_id || ""),
        nama: String(it.nama || it.name || it.namaMenu || it.menu || ""),
        jumlah: jumlah > 0 ? jumlah : 0,
        suhu: normalSuhu(it.suhu),
      });
    });
  } else if (mentah && typeof mentah === "object") {
    // bentuk peta { menuId: qty } atau { menuId: { nama, qty } }
    Object.keys(mentah).forEach(function (k) {
      const v = mentah[k];
      const jumlah =
        typeof v === "number"
          ? v
          : Number(v && (v.qty ?? v.quantity ?? v.jumlah)) || 0;
      hasil.push({
        menuId: k,
        nama: String((v && (v.nama || v.name)) || ""),
        jumlah: jumlah > 0 ? jumlah : 0,
        suhu: normalSuhu(v && v.suhu),
      });
    });
  }
  return hasil;
}

// Pesanan kasir ditandai sumber: "kasir". Yang lain = pesanan online
// (pelanggan memesan sendiri lewat website/QR meja).
function ambilSumber(x) {
  return String(x.sumber || "").toLowerCase() === "kasir" ? "Kasir" : "Online";
}

function ambilLabel(d, x, sumber) {
  const nomor = x.nomorPesanan || x.noPesanan || x.orderNumber || x.kode || "";
  let label = nomor ? "#" + nomor : "#" + d.id.slice(0, 6).toUpperCase();
  if (sumber === "Kasir") return label + " · Kasir";
  const meja = x.meja || x.noMeja || x.tableNumber || "";
  if (meja && meja !== "-") label += " · Meja " + meja;
  const nama = String(x.namaPembeli || "").trim();
  if (nama && nama !== "-") label += " · " + nama;
  return label;
}

// Satu dokumen pesanan Roadside -> bentuk rapi
export function bacaPesanan(d) {
  const x = d.data();
  const statusAsli = String(x.status || x.statusPesanan || "").trim();
  const kunci = kunciStatus(statusAsli);
  const batal = KONFIG_PESANAN.statusBatal.includes(kunci);
  const produksi =
    !batal &&
    (kunci
      ? KONFIG_PESANAN.statusProduksi.includes(kunci)
      : KONFIG_PESANAN.anggapProduksiTanpaStatus);
  const sumber = ambilSumber(x);

  return {
    id: d.id,
    waktu: ambilWaktu(x),
    statusAsli: statusAsli,
    produksi: produksi,
    batal: batal,
    sumber: sumber,
    label: ambilLabel(d, x, sumber),
    items: ambilItems(x),
  };
}

// Pantau pesanan terbaru (realtime). Mengembalikan fungsi berhenti.
export function langgananPesanan(onData, onGalat) {
  const q = query(
    collection(dbRoadside, KONFIG_PESANAN.koleksi),
    orderBy(KONFIG_PESANAN.fieldUrut, "desc"),
    limit(KONFIG_PESANAN.batasMuat),
  );
  return pantauSetelahLogin(
    q,
    function (snap) {
      onData(snap.docs.map(bacaPesanan));
    },
    onGalat,
  );
}

// onSnapshot yang menunggu sesi admin Roadside dipulihkan dulu
function pantauSetelahLogin(q, onSnap, onGalat) {
  let berhenti = null;
  let dibatalkan = false;
  siapRoadside.then(function () {
    if (!dibatalkan) berhenti = onSnapshot(q, onSnap, onGalat);
  });
  return function () {
    dibatalkan = true;
    if (berhenti) berhenti();
  };
}

// ============================================================
// BAGIAN KEUANGAN (tambahan, dipakai keuangan-hitung.js)
// ============================================================
// Berbeda dari bacaPesanan (yang menjawab "apakah bahan sudah dipakai"),
// bagian ini menjawab "berapa uang yang masuk".
//
// Bentuk hasil:
//   { id, waktu: Date|null, waktuBayar: Date|null, statusAsli,
//     selesai: boolean, batal: boolean, sumber: "Kasir"|"Online",
//     label, total: number, metodeBayar: "cash"|"qris"|"" }
//
//   selesai = status persis "selesai" (transaksi sudah dibayar dan
//   diselesaikan). "selesai_belum_bayar" BUKAN selesai, karena uangnya
//   belum masuk. Pesanan dibatalkan tidak pernah selesai.
//
//   waktu = waktu pesanan DIBUAT, sama dengan yang dipakai catatan
//   Penggunaan, jadi pendapatan dan HPP jatuh di periode yang sama.
//   waktuBayar disediakan untuk info; dashboard Roadside sendiri
//   mengelompokkan menurut waktu bayar, jadi pesanan di sekitar
//   pergantian hari/bulan bisa beda satu periode dengan Roadside.
//
// Hanya DIBACA. Query memakai satu field (waktu) dengan batas atas dan
// bawah, jadi tidak butuh index tambahan.
// ============================================================

function ambilTimestamp(x, nama) {
  const v = x[nama];
  return v && typeof v.toDate === "function" ? v.toDate() : null;
}

function ambilTotal(x) {
  const n = Number(x.total);
  return isFinite(n) && n > 0 ? n : 0;
}

function ambilMetodeBayar(x) {
  const m = String(x.metodeBayar || "")
    .toLowerCase()
    .trim();
  return m === "cash" || m === "qris" ? m : "";
}

// Satu dokumen pesanan Roadside -> bentuk untuk keuangan
export function bacaPesananKeuangan(d) {
  const x = d.data();
  const statusAsli = String(x.status || x.statusPesanan || "").trim();
  const kunci = kunciStatus(statusAsli);
  const batal = KONFIG_PESANAN.statusBatal.includes(kunci);
  const sumber = ambilSumber(x);

  return {
    id: d.id,
    waktu: ambilWaktu(x),
    waktuBayar: ambilTimestamp(x, "dibayarPada"),
    statusAsli: statusAsli,
    selesai: !batal && kunci === "selesai",
    batal: batal,
    sumber: sumber,
    label: ambilLabel(d, x, sumber),
    total: ambilTotal(x),
    metodeBayar: ambilMetodeBayar(x),
  };
}

function buatQueryRentang(dari, sampai) {
  return query(
    collection(dbRoadside, KONFIG_PESANAN.koleksi),
    where(KONFIG_PESANAN.fieldUrut, ">=", Timestamp.fromDate(dari)),
    where(KONFIG_PESANAN.fieldUrut, "<", Timestamp.fromDate(sampai)),
    orderBy(KONFIG_PESANAN.fieldUrut, "desc"),
  );
}

// Baca sekali: semua pesanan yang dibuat dalam [dari, sampai).
// Tidak dibatasi batasMuat, karena laporan keuangan harus lengkap.
export async function ambilPesananRentang(dari, sampai) {
  await siapRoadside;
  const snap = await getDocs(buatQueryRentang(dari, sampai));
  return snap.docs.map(bacaPesananKeuangan);
}

// Pantau realtime. Mengembalikan fungsi berhenti.
export function langgananPesananRentang(dari, sampai, onData, onGalat) {
  return pantauSetelahLogin(
    buatQueryRentang(dari, sampai),
    function (snap) {
      onData(snap.docs.map(bacaPesananKeuangan));
    },
    onGalat,
  );
}
