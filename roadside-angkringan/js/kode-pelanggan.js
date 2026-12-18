// kode-pelanggan.js
// ============================================================
// Kode pelanggan (contoh: HAPOG-GR12-K7Q4)
// ------------------------------------------------------------
// Dibuat SEKALI saat pelanggan pertama kali membayar, lalu dipakai
// ulang untuk pesanan berikutnya selama orangnya sama (nama sama,
// masih dalam 24 jam). Dengan kode ini pelanggan bisa membuka lagi
// jejak pesanan & struknya dari halaman welcome walau tab ditutup,
// HP mati, atau data browser terhapus.
//
// Format: PREFIX - [2 huruf nama][nomor meja] - [4 karakter acak]
//   HAPOG-GR12-K7Q4  -> Grace, meja 12
// Karakter acak tanpa 0/O/1/I/L biar nggak ketuker waktu diketik.
//
// Firestore: KodePelanggan/{kode} = { nama, meja, userId,
//   pesanan: [idPesanan, ...], dibuatPada, diubahPada }
// ============================================================

export const PREFIX_KODE = "HAPOG";
export const KUNCI_KODE = "roadside_kode_pelanggan";

// Harus sama dengan regex di firestore.rules (fungsi kodeValid)
export const REGEX_KODE = /^HAPOG-[A-Z]{2}[A-Z0-9]{1,4}-[A-Z0-9]{4}$/;

const HURUF_ACAK = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MASA_BERLAKU_MS = 24 * 60 * 60 * 1000; // dipakai ulang max 24 jam

function acak(n) {
  const buf = new Uint32Array(n);
  crypto.getRandomValues(buf);
  let hasil = "";
  for (let i = 0; i < n; i++) hasil += HURUF_ACAK[buf[i] % HURUF_ACAK.length];
  return hasil;
}

export function buatKodeBaru(nama, meja) {
  const huruf = (
    String(nama || "")
      .toUpperCase()
      .replace(/[^A-Z]/g, "") + "XX"
  ).slice(0, 2);
  const nomorMeja =
    String(meja || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 4) || "0";
  return PREFIX_KODE + "-" + huruf + nomorMeja + "-" + acak(4);
}

// Rapikan ketikan pelanggan: huruf besar, buang spasi, tambah
// awalan HAPOG- kalau lupa diketik, rapikan tanda strip.
export function normalisasiKode(teks) {
  let k = String(teks || "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[–—_]/g, "-");
  if (!k.startsWith(PREFIX_KODE)) k = PREFIX_KODE + "-" + k;
  k = k.replace(new RegExp("^" + PREFIX_KODE + "-?"), PREFIX_KODE + "-");
  // "HAPOG-GR12K7Q4" (tanpa strip kedua) -> "HAPOG-GR12-K7Q4"
  const sisa = k.slice(PREFIX_KODE.length + 1).replace(/-/g, "");
  if (sisa.length > 4) {
    k = PREFIX_KODE + "-" + sisa.slice(0, -4) + "-" + sisa.slice(-4);
  }
  return k;
}

export function ambilKodeLokal() {
  try {
    const data = JSON.parse(localStorage.getItem(KUNCI_KODE) || "null");
    return data && data.kode ? data : null;
  } catch (e) {
    return null;
  }
}

export function simpanKodeLokal(kode, nama, meja) {
  localStorage.setItem(
    KUNCI_KODE,
    JSON.stringify({ kode, nama, meja, disimpanPada: Date.now() }),
  );
}

export const KUNCI_TRACKING = "roadside_tracking_pesanan";

function samaTeks(a, b) {
  return (
    String(a || "")
      .trim()
      .toLowerCase() ===
    String(b || "")
      .trim()
      .toLowerCase()
  );
}

// Kode lama boleh dipakai lagi kalau orangnya sama (nama DAN meja sama)
// & belum kedaluwarsa. Meja ikut dicek supaya pelanggan lain yang
// kebetulan namanya sama di HP/tablet yang sama nggak ikut nyambung.
export function kodeUntukDipakaiUlang(nama, meja) {
  const data = ambilKodeLokal();
  if (!data || !REGEX_KODE.test(data.kode)) return null;
  const masihBerlaku = Date.now() - (data.disimpanPada || 0) < MASA_BERLAKU_MS;
  return samaTeks(data.nama, nama) && samaTeks(data.meja, meja) && masihBerlaku
    ? data.kode
    : null;
}

// Dipanggil saat "Mulai Ngopi". Kalau yang masuk ORANG LAIN (nama/meja
// beda dari pemakai sebelumnya di perangkat ini), hapus semua jejak
// pelanggan sebelumnya: kode, badge status pesanan, keranjang & checkout.
export function bersihkanJejakJikaOrangLain(nama, meja) {
  const kodeLama = ambilKodeLokal();
  const namaSesi = sessionStorage.getItem("roadside_nama");
  const mejaSesi = sessionStorage.getItem("roadside_meja");

  const orangLainDariKode =
    kodeLama &&
    !(samaTeks(kodeLama.nama, nama) && samaTeks(kodeLama.meja, meja));
  const orangLainDariSesi =
    namaSesi && !(samaTeks(namaSesi, nama) && samaTeks(mejaSesi, meja));
  // Jejak pesanan tanpa kode (data lama sebelum fitur kode) = yatim
  const trackingYatim = !kodeLama && localStorage.getItem(KUNCI_TRACKING);

  if (orangLainDariKode || orangLainDariSesi || trackingYatim) {
    localStorage.removeItem(KUNCI_KODE);
    localStorage.removeItem(KUNCI_TRACKING);
    sessionStorage.removeItem("roadside_keranjang");
    sessionStorage.removeItem("roadside_struk_data");
  }
}
