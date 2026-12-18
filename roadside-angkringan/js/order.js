import { db } from "./firebase-config.js";
import {
  doc,
  getDoc,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================
// order.js — halaman "Order" (jejak pesanan) milik pembeli.
// Memantau Pesanan/{id} secara realtime:
//   diproses  -> "Sudah Bayar (Diproses)", barista menyiapkan
//   selesai   -> admin sudah menekan "Tandai Selesai"; tinggal
//                menunggu barista/waiter mengantar ke meja
// ============================================================

const KUNCI_TRACKING = "roadside_tracking_pesanan";
const KUNCI_STRUK = "roadside_struk_data";

document.addEventListener("DOMContentLoaded", function () {
  let idPesanan = new URLSearchParams(window.location.search).get("id");
  if (!idPesanan) {
    try {
      const t = JSON.parse(localStorage.getItem(KUNCI_TRACKING) || "null");
      if (t && t.firestoreId) idPesanan = t.firestoreId;
    } catch (e) {
      /* abaikan */
    }
  }
  if (!idPesanan) {
    window.location.replace("menu.html");
    return;
  }

  const $ = (id) => document.getElementById(id);
  const orMemuat = $("orMemuat");
  const viewTracking = $("viewTracking");
  const viewGagal = $("viewGagal");

  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function tampilkan(view) {
    orMemuat.hidden = true;
    viewTracking.hidden = view !== viewTracking;
    viewGagal.hidden = view !== viewGagal;
  }

  function bersihkanSesiPesanan() {
    localStorage.removeItem(KUNCI_TRACKING);
    sessionStorage.removeItem(KUNCI_STRUK);
  }

  function renderGagal(judul, sub) {
    bersihkanSesiPesanan();
    tampilkan(viewGagal);
    $("gagalJudul").textContent = judul;
    $("gagalSub").textContent = sub;
  }

  function renderTracking(d) {
    if (d.status === "dibatalkan") {
      renderGagal(
        "Pesanan dibatalkan",
        "Pesanan ini dibatalkan oleh kasir. Kalau ini keliru, silakan tanya langsung ke kasir.",
      );
      return;
    }

    tampilkan(viewTracking);
    const selesai = d.status === "selesai";

    const langkah = [
      {
        warna: "terima",
        label: "Pesanan diterima (sudah bayar)",
        done: true,
        aktif: false,
      },
      {
        warna: "siap",
        label: "Pesananmu sedang disiapkan",
        done: selesai,
        aktif: !selesai,
      },
      {
        warna: "selesai",
        label: "Pesanan selesai! Barista akan segera mengantar ke mejamu",
        done: selesai,
        aktif: false,
      },
    ];

    $("orTimeline").innerHTML = langkah
      .map(function (l) {
        const kelas =
          "or-step s-" +
          l.warna +
          (l.done ? " done" : "") +
          (l.aktif ? " aktif" : "");
        return (
          '<div class="' +
          kelas +
          '"><div class="or-step-titik">' +
          (l.done ? '<i class="fa-solid fa-check"></i>' : "") +
          "</div>" +
          '<span class="or-step-label">' +
          l.label +
          "</span></div>"
        );
      })
      .join("");

    const waktu = d.dibayarPada
      ? d.dibayarPada.toDate()
      : d.waktu
        ? d.waktu.toDate()
        : new Date();
    $("trNomor").textContent = d.nomorPesanan || "-";
    $("trTanggal").textContent = waktu.toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
    $("trJam").textContent = waktu.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    });
    $("trMeja").textContent = d.meja || "-";
    $("trMetode").textContent =
      "Sudah Bayar (" + (d.metodeBayar === "qris" ? "QRIS" : "Cash") + ")";
    $("trTotal").textContent = formatRupiah(d.total);

    $("btnPesanLagi").hidden = !selesai;

    tampilkanKode(d.kodePelanggan);
  }

  // ------------------------------------------------------------
  // Kode pelanggan + daftar pesanan lain dengan kode yang sama
  // ------------------------------------------------------------
  let kodeAktif = null;

  // Tiap huruf/angka kode ditampilkan di kotak sendiri (gaya tiket)
  function renderKodeKotak(kode) {
    $("orKodeTeks").setAttribute("aria-label", "Kode pelanggan " + kode);
    $("orKodeTeks").innerHTML = String(kode)
      .split("")
      .map(function (ch) {
        const aman = ch.replace(/[&<>"']/g, "");
        if (ch === "-" || ch === " ") {
          return '<span class="or-kode-pisah">' + (aman || "") + "</span>";
        }
        return '<span class="or-kode-huruf">' + aman + "</span>";
      })
      .join("");
  }

  function tampilkanKode(kode) {
    if (!kode || kode === kodeAktif) return;
    kodeAktif = kode;
    $("orKode").hidden = false;
    renderKodeKotak(kode);

    onSnapshot(
      doc(db, "KodePelanggan", kode),
      function (snap) {
        const daftar =
          snap.exists() && Array.isArray(snap.data().pesanan)
            ? snap.data().pesanan
            : [];
        renderDaftar(daftar);
      },
      function (err) {
        console.error("order: gagal memuat kode pelanggan:", err);
      },
    );
  }

  const LABEL_STATUS = {
    diproses: "Disiapkan",
    selesai: "Selesai",
    dibatalkan: "Dibatalkan",
  };

  async function renderDaftar(daftarId) {
    if (daftarId.length < 2) {
      $("orDaftar").hidden = true;
      return;
    }
    // Terbaru di atas
    const ids = daftarId.slice().reverse();
    const hasil = await Promise.all(
      ids.map(function (id) {
        return getDoc(doc(db, "Pesanan", id))
          .then(function (snap) {
            return snap.exists() ? { id: id, d: snap.data() } : null;
          })
          .catch(function () {
            return null;
          });
      }),
    );

    const item = hasil.filter(Boolean);
    if (item.length < 2) {
      $("orDaftar").hidden = true;
      return;
    }

    $("orDaftarIsi").innerHTML = item
      .map(function (p) {
        const status = p.d.status || "diproses";
        const waktu = p.d.dibayarPada ? p.d.dibayarPada.toDate() : null;
        const jam = waktu
          ? waktu.toLocaleTimeString("id-ID", {
              hour: "2-digit",
              minute: "2-digit",
            })
          : "-";
        return (
          '<button type="button" class="or-daftar-item' +
          (p.id === idPesanan ? " aktif" : "") +
          '" data-id="' +
          p.id +
          '"><span>' +
          (p.d.nomorPesanan || "-") +
          "<small>" +
          jam +
          " · " +
          formatRupiah(p.d.total) +
          '</small></span><span class="or-daftar-status ' +
          status +
          '">' +
          (LABEL_STATUS[status] || status) +
          "</span></button>"
        );
      })
      .join("");
    $("orDaftar").hidden = false;
  }

  $("orDaftarIsi").addEventListener("click", function (e) {
    const tombol = e.target.closest(".or-daftar-item");
    if (!tombol || tombol.dataset.id === idPesanan) return;
    window.location.href =
      "order.html?id=" + encodeURIComponent(tombol.dataset.id);
  });

  function tampilkanToast(pesan) {
    const toast = $("orToast");
    toast.textContent = pesan;
    toast.classList.add("show");
    clearTimeout(tampilkanToast._t);
    tampilkanToast._t = setTimeout(function () {
      toast.classList.remove("show");
    }, 2200);
  }

  $("btnSalinKode").addEventListener("click", async function () {
    if (!kodeAktif) return;
    try {
      await navigator.clipboard.writeText(kodeAktif);
      tampilkanToast("Kode disalin ✓");
    } catch (err) {
      // Browser lama / tanpa izin clipboard -> pilih teksnya saja
      const range = document.createRange();
      range.selectNodeContents($("orKodeTeks"));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      tampilkanToast("Tahan teks kode untuk menyalin");
    }
  });

  onSnapshot(
    doc(db, "Pesanan", idPesanan),
    function (snap) {
      if (!snap.exists()) {
        renderGagal(
          "Pesanan tidak ditemukan",
          "Pesanan ini sudah tidak aktif. Silakan buat pesanan baru.",
        );
        return;
      }
      renderTracking(snap.data());
    },
    function (err) {
      console.error("order: gagal memantau Pesanan:", err);
      orMemuat.textContent = "Gagal memuat pesanan. Cek koneksi internetmu.";
    },
  );

  $("btnLihatStruk").addEventListener("click", function () {
    window.location.href = "struk.html?id=" + encodeURIComponent(idPesanan);
  });

  // Selesai -> pembeli menutup jejak pesanan ini dan mulai pesanan baru
  $("btnPesanLagi").addEventListener("click", function () {
    bersihkanSesiPesanan();
    window.location.href = "menu.html";
  });

  $("btnKeMenu").addEventListener("click", function () {
    window.location.href = "menu.html";
  });
  $("btnBack").addEventListener("click", function () {
    window.location.href = "menu.html";
  });
  $("btnGagalMenu").addEventListener("click", function () {
    window.location.href = "menu.html";
  });
});
