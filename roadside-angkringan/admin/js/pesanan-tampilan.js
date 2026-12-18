// pesanan-tampilan.js
// ============================================================
// Helper "sembunyikan dari tampilan" buat kartu-kartu pesanan di
// dashboard.html (panel Pesanan Terbaru) & pesanan.html (grid
// Pesanan Masuk).
//
// PENTING: ini BUKAN hapus dari database. Datanya tetap aman di
// Firestore — cuma disembunyikan di layar admin yang bersangkutan
// biar nggak numpuk pas lagi rame.
//
// Disimpan di localStorage, dikelompokkan per TANGGAL LOKAL pesanan
// itu dibuat (bukan tanggal hari ini pas disembunyikan). Efeknya:
// begitu ganti hari, kartu-kartu pesanan hari sebelumnya otomatis
// nggak lagi "disembunyikan status"-nya relevan buat hari baru —
// jadi selalu berasa fresh tiap buka dashboard/pesanan di pagi hari.
// ============================================================

const NAMA_STORAGE = "roadside_pesanan_disembunyikan";
const SIMPAN_HARI = 4; // buang data tanggal yang lebih tua dari ini biar localStorage nggak numpuk

export function kunciTanggalLokal(tanggal) {
  const d = tanggal instanceof Date ? tanggal : new Date(tanggal);
  const pad = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function ambilSemua() {
  try {
    return JSON.parse(localStorage.getItem(NAMA_STORAGE)) || {};
  } catch (err) {
    return {};
  }
}

function simpanSemua(obj) {
  try {
    localStorage.setItem(NAMA_STORAGE, JSON.stringify(obj));
  } catch (err) {
    // localStorage penuh / diblokir browser — abaikan. Fitur ini
    // cuma "nice to have", nggak fatal kalau gagal kesimpan.
  }
}

function bersihkanKunciLama(semua) {
  const batas = new Date();
  batas.setHours(0, 0, 0, 0);
  batas.setDate(batas.getDate() - SIMPAN_HARI);
  Object.keys(semua).forEach(function (kunci) {
    const tglKunci = new Date(kunci + "T00:00:00");
    if (tglKunci < batas) delete semua[kunci];
  });
  return semua;
}

// Sembunyikan 1 pesanan. `tanggalPesanan` = waktu pesanan itu dibuat
// (bukan waktu sekarang), supaya kuncinya konsisten mengikuti hari
// pesanan tsb terjadi.
export function sembunyikanPesanan(id, tanggalPesanan) {
  if (!id) return;
  let semua = ambilSemua();
  const kunci = kunciTanggalLokal(tanggalPesanan || new Date());
  if (!semua[kunci]) semua[kunci] = [];
  if (!semua[kunci].includes(id)) semua[kunci].push(id);
  semua = bersihkanKunciLama(semua);
  simpanSemua(semua);
}

export function daftarTersembunyi(tanggal) {
  const semua = ambilSemua();
  return semua[kunciTanggalLokal(tanggal || new Date())] || [];
}

export function idTersembunyi(id, tanggalPesanan) {
  return daftarTersembunyi(tanggalPesanan || new Date()).includes(id);
}
