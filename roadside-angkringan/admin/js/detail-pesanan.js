// detail-pesanan.js
// ============================================================
// Modal "Detail Pesanan" dipakai bareng di dashboard.html &
// pesanan.html. Nunjukin rincian lengkap satu pesanan — nomor,
// nama pembeli, meja, tiap item lengkap suhu & catatannya, metode
// bayar, status — biar barista tau persis apa yang perlu disiapkan
// tanpa harus nebak-nebak.
//
// Dipanggil dari: klik kartu pesanan, klik toast notifikasi, klik
// notifikasi system browser, atau lewat URL ?lihat=ID (dipakai pas
// notifikasi diklik dari halaman lain).
//
// initDetailPesanan() WAJIB dipanggil sekali di awal tiap halaman
// yang punya markup modalnya (lihat #modalDetailOverlay).
// ============================================================

import { db } from "./firebase-config.js";
import {
  doc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const LABEL_STATUS = {
  menunggu_pembayaran: "Menunggu Bayar",
  menunggu_konfirmasi: "Cek Bukti QRIS",
  diproses: "Diproses",
  selesai: "Selesai",
  selesai_belum_bayar: "Selesai (Belum Bayar)",
  dibatalkan: "Dibatalkan",
};

// Label status dinamis, gabungan status + metodeBayar -- soalnya
// "Diproses" & "Selesai" perlu nunjukin metode bayarnya (Cash/QRIS)
// begitu ada. Konsisten dengan labelStatusPesanan() di pesanan.js &
// dashboard.js.
function labelStatusPesanan(status, metodeBayar) {
  if (status === "diproses") {
    if (metodeBayar === "cash" || metodeBayar === "qris")
      return "Sudah Bayar (Diproses)";
    return "Diproses";
  }
  if (status === "selesai") {
    if (metodeBayar === "cash") return "Selesai (Cash)";
    if (metodeBayar === "qris") return "Selesai (QRIS)";
    return "Selesai";
  }
  return LABEL_STATUS[status] || status;
}

const LABEL_METODE = {
  cash: '<i class="fa-solid fa-money-bill-wave"></i> Cash',
  qris: '<i class="fa-solid fa-qrcode"></i> QRIS',
};

let overlay = null;
let elIsi = null;

function formatRupiah(angka) {
  return "Rp " + Number(angka || 0).toLocaleString("id-ID");
}

function escapeHtml(teks) {
  const d = document.createElement("div");
  d.textContent = teks == null ? "" : String(teks);
  return d.innerHTML;
}

export function initDetailPesanan() {
  overlay = document.getElementById("modalDetailOverlay");
  elIsi = document.getElementById("modalDetailIsi");
  if (!overlay || !elIsi) return; // halaman ini nggak punya markup modalnya

  overlay.addEventListener("click", function (e) {
    if (e.target === overlay) tutupDetailPesanan();
  });

  const btnTutup = document.getElementById("btnTutupDetailPesanan");
  if (btnTutup) btnTutup.addEventListener("click", tutupDetailPesanan);

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") tutupDetailPesanan();
  });
}

export function tutupDetailPesanan() {
  if (overlay) overlay.classList.remove("show");
}

// dataCache (opsional) = objek pesanan yang udah ada di memori (dari
// listener realtime yang lagi jalan), biar nggak perlu baca ulang ke
// Firestore. Kalau nggak dikasih / nggak ketemu, otomatis fetch by id.
export async function bukaDetailPesanan(id, dataCache) {
  if (!overlay || !elIsi || !id) return;

  overlay.classList.add("show");

  let data = dataCache || null;

  if (!data) {
    elIsi.innerHTML = '<p class="panel-status">Memuat detail pesanan...</p>';
    try {
      const snap = await getDoc(doc(db, "Pesanan", id));
      if (!snap.exists()) {
        elIsi.innerHTML =
          '<p class="panel-status">Pesanan ini nggak ketemu (mungkin sudah dihapus).</p>';
        return;
      }
      const raw = snap.data();
      data = {
        id: snap.id,
        nomorPesanan: raw.nomorPesanan || snap.id.slice(0, 6),
        namaPembeli: raw.namaPembeli || "-",
        meja: raw.meja || "-",
        sumber: raw.sumber || "online",
        status: raw.status || "menunggu_pembayaran",
        metodeBayar: raw.metodeBayar || null,
        items: Array.isArray(raw.items) ? raw.items : [],
        total: Number(raw.total) || 0,
        waktu: raw.waktu && raw.waktu.toDate ? raw.waktu.toDate() : new Date(),
      };
    } catch (err) {
      console.error("detail-pesanan: gagal ambil data:", err);
      elIsi.innerHTML =
        '<p class="panel-status">Gagal memuat detail pesanan. Coba lagi ya.</p>';
      return;
    }
  }

  renderDetail(data);
}

function renderDetail(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  const waktu = data.waktu instanceof Date ? data.waktu : new Date(data.waktu);
  const status = data.status || "menunggu_pembayaran";

  const daftarItem =
    items
      .map(function (item) {
        const detail = [];
        if (item.suhu) detail.push(item.suhu);
        if (item.catatan) detail.push('"' + item.catatan + '"');

        return (
          '<div class="detail-item-baris">' +
          '<div class="detail-item-info">' +
          '<span class="detail-item-nama">' +
          escapeHtml(item.nama) +
          "</span>" +
          (detail.length
            ? '<span class="detail-item-catatan">' +
              escapeHtml(detail.join(" · ")) +
              "</span>"
            : "") +
          "</div>" +
          '<span class="detail-item-qty">' +
          item.qty +
          "x " +
          formatRupiah(item.harga) +
          "</span>" +
          "</div>"
        );
      })
      .join("") || '<p class="panel-status">Nggak ada item.</p>';

  const metodeHtml = data.metodeBayar
    ? LABEL_METODE[data.metodeBayar] || escapeHtml(data.metodeBayar)
    : '<i class="fa-solid fa-hourglass-half"></i> Belum pilih bayar';

  elIsi.innerHTML =
    '<div class="detail-head">' +
    '<span class="detail-nomor">' +
    escapeHtml(data.nomorPesanan) +
    "</span>" +
    '<span class="badge-status-pesanan ' +
    status +
    '">' +
    labelStatusPesanan(status, data.metodeBayar) +
    "</span>" +
    "</div>" +
    '<p class="detail-waktu">' +
    waktu.toLocaleString("id-ID", {
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }) +
    " WIB</p>" +
    '<div class="detail-pembeli">' +
    '<span><i class="fa-solid fa-user"></i> ' +
    escapeHtml(data.namaPembeli) +
    "</span>" +
    (data.sumber === "kasir"
      ? '<span><i class="fa-solid fa-cash-register"></i> Kasir</span>'
      : '<span><i class="fa-solid fa-chair"></i> Meja ' +
        escapeHtml(data.meja) +
        "</span>") +
    "</div>" +
    '<p class="detail-label-item">Rincian Pesanan</p>' +
    '<div class="detail-item-list">' +
    daftarItem +
    "</div>" +
    '<div class="detail-footer">' +
    '<span class="detail-metode">' +
    metodeHtml +
    "</span>" +
    '<span class="detail-total">' +
    formatRupiah(data.total) +
    "</span>" +
    "</div>";
}
