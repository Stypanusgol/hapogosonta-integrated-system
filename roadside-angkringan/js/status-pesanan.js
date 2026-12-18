// status-pesanan.js
// ============================================================
// Komponen SHARED: tombol "Status Pesanan" mengambang di kiri bawah
// (dipakai di menu.html, keranjang.html, struk.html, qrcode.html).
//
// Tombol ini hanya penanda + jalan pintas ke halaman order.html.
// Id pesanan yang dipantau disimpan struk.js di localStorage
// "roadside_tracking_pesanan", jadi tetap ada walau tab ditutup.
// Tombol hilang kalau pembeli menekan "Selesai, Pesan Lagi" di
// order.html atau pesanannya sudah dihapus dari sistem.
// ============================================================

import { db } from "./firebase-config.js";
import {
  doc,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const KUNCI_TRACKING = "roadside_tracking_pesanan";
// Badge pesanan yang sudah selesai/dibatalkan otomatis hilang setelah ini
const BATAS_JEJAK_SELESAI_MS = 2 * 60 * 60 * 1000; // 2 jam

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

// Jejak ini masih milik pelanggan yang sedang pakai perangkat?
function jejakMasihBerlaku(d) {
  const namaSesi = sessionStorage.getItem("roadside_nama");
  if (namaSesi && d.namaPembeli && !samaTeks(namaSesi, d.namaPembeli)) {
    return false; // pesanan orang lain
  }
  const status = d.status || "diproses";
  if (status === "selesai" || status === "dibatalkan") {
    const waktu = d.dibayarPada || d.waktu;
    const ms = waktu && waktu.toMillis ? waktu.toMillis() : 0;
    if (ms && Date.now() - ms > BATAS_JEJAK_SELESAI_MS) return false; // basi
  }
  return true;
}

function hapusJejak(fab) {
  localStorage.removeItem(KUNCI_TRACKING);
  fab._idAktif = null;
  fab.classList.remove("show");
  if (berhenti) berhenti();
  berhenti = null;
}
const LABEL = {
  diproses: "Sudah Bayar · Diproses",
  selesai: "Sudah Selesai!",
  dibatalkan: "Dibatalkan",
};

let berhenti = null;

document.addEventListener("DOMContentLoaded", function () {
  const fab = buatFab();
  document.body.appendChild(fab);
  mulai(fab);
  window.addEventListener("pageshow", function () {
    mulai(fab);
  });
});

function buatFab() {
  const fab = document.createElement("button");
  fab.type = "button";
  fab.className = "sp-fab";
  fab.id = "spFab";
  fab.setAttribute("aria-label", "Lihat status pesanan");
  fab.innerHTML =
    '<span class="sp-fab-dot"></span>' +
    '<span class="sp-fab-label"><small>Status Pesanan</small><span id="spFabTeks">Memuat...</span></span>';
  fab.addEventListener("click", function () {
    window.location.href = "order.html";
  });
  return fab;
}

function ambilTracking() {
  try {
    const raw = localStorage.getItem(KUNCI_TRACKING);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function mulai(fab) {
  const tracking = ambilTracking();

  if (!tracking || !tracking.firestoreId) {
    if (berhenti) berhenti();
    berhenti = null;
    fab._idAktif = null;
    fab.classList.remove("show");
    return;
  }

  if (fab._idAktif === tracking.firestoreId) return;
  if (berhenti) berhenti();
  fab._idAktif = tracking.firestoreId;

  berhenti = onSnapshot(
    doc(db, "Pesanan", tracking.firestoreId),
    function (snap) {
      if (!snap.exists() || !jejakMasihBerlaku(snap.data())) {
        hapusJejak(fab);
        return;
      }
      const status = snap.data().status || "diproses";
      fab.classList.add("show");
      fab.classList.remove(
        "status-selesai",
        "status-diproses",
        "status-dibatalkan",
      );
      fab.classList.add("status-" + status);
      fab.querySelector("#spFabTeks").textContent = LABEL[status] || status;
    },
    function (err) {
      console.error("status-pesanan: gagal memantau pesanan:", err);
    },
  );
}
