import { auth, db } from "./firebase-config.js";
import { initNotifikasiPesanan } from "./push-notifikasi.js";
import { initDetailPesanan, bukaDetailPesanan } from "./detail-pesanan.js";
import { idTersembunyi } from "./pesanan-tampilan.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  doc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "login.html";
const NAMA_KOLEKSI = "Pesanan";

// Alur sekarang: pelanggan PILIH MENU -> BAYAR (Cash/QRIS) -> baru
// pesanan masuk dengan status "diproses". Jadi di halaman ini cuma ada
// satu status aktif: "diproses". Begitu "Tandai Selesai" -> "selesai"
// dan pindah ke Riwayat Transaksi.
// (Pesanan buatan kasir punya halaman sendiri: admin/kasir/pesanan-aktif.html)
const STATUS_AKTIF = ["diproses"];

// Label status sekarang dinamis, gabungan status + metodeBayar --
// soalnya "Diproses" & "Selesai" perlu nunjukin metode bayarnya
// (Cash/QRIS) begitu ada, sesuai 6 kondisi di spek aturan bisnis.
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
  if (status === "selesai_belum_bayar") return "Selesai (Belum Bayar)";
  if (status === "menunggu_pembayaran") return "Menunggu Bayar";
  if (status === "menunggu_konfirmasi") return "Cek Bukti QRIS";
  if (status === "dibatalkan") return "Dibatalkan";
  return status;
}

const LABEL_METODE = {
  cash: '<i class="fa-solid fa-money-bill-wave"></i> Cash',
  qris: '<i class="fa-solid fa-qrcode"></i> QRIS',
};

document.addEventListener("DOMContentLoaded", function () {
  // ------------------------------------------------------------
  // 0. Auth guard
  // ------------------------------------------------------------
  initDetailPesanan();

  onAuthStateChanged(auth, function (user) {
    if (!user) {
      window.location.replace(HALAMAN_LOGIN);
      return;
    }
    initNotifikasiPesanan(function (id) {
      bukaDetailPesanan(id);
    });
    bukaDetailDariUrl();
  });

  // Kalau halaman ini dibuka lewat klik notifikasi (mis. ?lihat=ID),
  // langsung buka modal detail pesanan tsb.
  function bukaDetailDariUrl() {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("lihat");
    if (!id) return;
    bukaDetailPesanan(id, cariPesananDariCache(id));
    params.delete("lihat");
    const sisaQuery = params.toString();
    window.history.replaceState(
      {},
      "",
      window.location.pathname + (sisaQuery ? "?" + sisaQuery : ""),
    );
  }

  document
    .getElementById("btnLogout")
    .addEventListener("click", async function () {
      await signOut(auth);
      window.location.replace(HALAMAN_LOGIN);
    });

  // ------------------------------------------------------------
  // 1. Sidebar drawer (mobile)
  // ------------------------------------------------------------
  const sidebar = document.getElementById("sidebar");
  const overlaySidebar = document.getElementById("overlaySidebar");
  const btnBurger = document.getElementById("btnBurger");

  btnBurger.addEventListener("click", function () {
    sidebar.classList.add("show");
    overlaySidebar.classList.add("show");
  });
  overlaySidebar.addEventListener("click", function () {
    sidebar.classList.remove("show");
    overlaySidebar.classList.remove("show");
  });

  // ------------------------------------------------------------
  // 2. Elemen
  // ------------------------------------------------------------
  const gridPesananMasuk = document.getElementById("gridPesananMasuk");
  const statusPesananMasuk = document.getElementById("statusPesananMasuk");
  const badgeJumlahAktif = document.getElementById("badgeJumlahAktif");

  const modalSelesaiOverlay = document.getElementById("modalSelesaiOverlay");
  const konfirmasiNomorPesanan = document.getElementById(
    "konfirmasiNomorPesanan",
  );
  const btnBatalSelesai = document.getElementById("btnBatalSelesai");
  const btnKonfirmasiSelesai = document.getElementById("btnKonfirmasiSelesai");

  const modalHapusOverlay = document.getElementById("modalHapusOverlay");
  const konfirmasiNomorHapus = document.getElementById("konfirmasiNomorHapus");
  const btnBatalHapus = document.getElementById("btnBatalHapus");
  const btnKonfirmasiHapus = document.getElementById("btnKonfirmasiHapus");

  // ------------------------------------------------------------
  // 3. Helper
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function waktuRelatif(tanggal) {
    const detik = Math.floor((Date.now() - tanggal.getTime()) / 1000);
    if (detik < 60) return "Baru saja";
    if (detik < 3600) return Math.floor(detik / 60) + " menit lalu";
    if (detik < 86400) return Math.floor(detik / 3600) + " jam lalu";
    return tanggal.toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short",
    });
  }

  function escapeHtml(teks) {
    const d = document.createElement("div");
    d.textContent = teks == null ? "" : String(teks);
    return d.innerHTML;
  }

  function cariPesananDariCache(id) {
    return semuaPesananAktif.find((p) => p.id === id) || null;
  }

  // ------------------------------------------------------------
  // 4. Dengarkan koleksi "Pesanan" realtime — hanya status aktif.
  //    Diurut dari yang PALING LAMA nunggu dulu (FIFO), biar nggak
  //    ada pesanan yang kelupaan diproses.
  // ------------------------------------------------------------
  let semuaPesananAktif = [];

  const qPesananAktif = query(
    collection(db, NAMA_KOLEKSI),
    where("status", "in", STATUS_AKTIF),
    orderBy("waktu", "asc"),
  );

  onSnapshot(
    qPesananAktif,
    function (snap) {
      semuaPesananAktif = [];
      snap.forEach(function (docSnap) {
        const data = docSnap.data();
        if (!data.waktu) return; // serverTimestamp belum resolve, skip sementara

        semuaPesananAktif.push({
          id: docSnap.id,
          nomorPesanan: data.nomorPesanan || docSnap.id.slice(0, 6),
          namaPembeli: data.namaPembeli || "-",
          meja: data.meja || "-",
          sumber: data.sumber || "online",
          items: Array.isArray(data.items) ? data.items : [],
          total: Number(data.total) || 0,
          status: data.status || "menunggu_pembayaran",
          metodeBayar: data.metodeBayar || null,
          waktu: data.waktu.toDate(),
        });
      });

      renderBadge();
      renderGrid();
    },
    function (err) {
      console.error("pesanan: gagal memuat data:", err);
      statusPesananMasuk.textContent = "Gagal memuat pesanan masuk.";
      statusPesananMasuk.style.display = "block";
      gridPesananMasuk.innerHTML = "";
    },
  );

  // ------------------------------------------------------------
  // 5. Badge jumlah di sidebar
  // ------------------------------------------------------------
  // Angka badge sekarang diurus js/badge-pesanan.js (realtime di semua
  // halaman admin), jadi fungsi ini sengaja dikosongkan.
  function renderBadge() {}

  function ambilDataTerfilter() {
    return semuaPesananAktif.filter((p) => !idTersembunyi(p.id, p.waktu));
  }

  // ------------------------------------------------------------
  // 7. Render grid kartu pesanan
  // ------------------------------------------------------------
  function renderGrid() {
    const dataTampil = ambilDataTerfilter();
    gridPesananMasuk.innerHTML = "";

    if (semuaPesananAktif.length === 0) {
      statusPesananMasuk.textContent =
        "Belum ada pesanan masuk. Tenang aja dulu ☕";
      statusPesananMasuk.style.display = "block";
      return;
    }

    if (dataTampil.length === 0) {
      statusPesananMasuk.textContent =
        "Semua pesanan sudah disembunyikan dari layar.";
      statusPesananMasuk.style.display = "block";
      return;
    }

    statusPesananMasuk.style.display = "none";

    dataTampil.forEach(function (p) {
      const kartu = document.createElement("article");
      kartu.className = "kartu-pesanan-lengkap status-" + p.status;
      kartu.dataset.id = p.id;

      const daftarItem = p.items
        .map(function (item) {
          const detail = [];
          if (item.suhu) detail.push(item.suhu);
          if (item.catatan) detail.push(item.catatan);

          return (
            '<div class="kpl-item-baris">' +
            '<span class="kpl-item-nama">' +
            escapeHtml(item.nama) +
            (detail.length
              ? "<small>" + escapeHtml(detail.join(" · ")) + "</small>"
              : "") +
            "</span>" +
            '<span class="kpl-item-qty">' +
            item.qty +
            "x " +
            formatRupiah(item.harga) +
            "</span>" +
            "</div>"
          );
        })
        .join("");

      const metodeHtml = p.metodeBayar
        ? LABEL_METODE[p.metodeBayar] || p.metodeBayar
        : '<i class="fa-solid fa-hourglass-half"></i> Belum pilih bayar';

      // Pesanan yang statusnya "Selesai (Belum Bayar)" udah nggak
      // perlu "Tandai Selesai" lagi (udah selesai dibuat & diantar),
      // yang dibutuhkan sekarang tinggal nyatet pembayarannya.
      const tombolAksi =
        p.status === "selesai_belum_bayar"
          ? '<button type="button" class="btn-catat-bayar" data-id="' +
            p.id +
            '" data-nomor="' +
            escapeHtml(p.nomorPesanan) +
            '">' +
            '<i class="fa-solid fa-money-bill-wave"></i> Catat Pembayaran' +
            "</button>"
          : '<button type="button" class="btn-tandai-selesai" data-id="' +
            p.id +
            '" data-nomor="' +
            escapeHtml(p.nomorPesanan) +
            '">' +
            '<i class="fa-solid fa-check"></i> Tandai Selesai' +
            "</button>";

      kartu.innerHTML =
        '<button type="button" class="btn-hapus-kartu" data-id="' +
        p.id +
        '" data-waktu="' +
        p.waktu.getTime() +
        '" aria-label="Sembunyikan kartu ini"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="kpl-head">' +
        "<div>" +
        '<span class="kpl-nomor">' +
        escapeHtml(p.nomorPesanan) +
        '<span class="kpl-waktu">' +
        waktuRelatif(p.waktu) +
        "</span>" +
        "</span>" +
        "</div>" +
        '<span class="badge-status-pesanan ' +
        p.status +
        '">' +
        labelStatusPesanan(p.status, p.metodeBayar) +
        "</span>" +
        "</div>" +
        '<div class="kpl-pembeli">' +
        "<span>" +
        escapeHtml(p.namaPembeli) +
        "</span>" +
        (p.sumber === "kasir"
          ? '<span class="badge-meja badge-kasir"><i class="fa-solid fa-cash-register"></i> Kasir</span>'
          : '<span class="badge-meja">Meja ' + escapeHtml(p.meja) + "</span>") +
        "</div>" +
        '<div class="kpl-item-list">' +
        daftarItem +
        "</div>" +
        '<div class="kpl-footer">' +
        '<span class="kpl-total">' +
        formatRupiah(p.total) +
        "</span>" +
        '<span class="kpl-metode">' +
        metodeHtml +
        "</span>" +
        "</div>" +
        tombolAksi;

      gridPesananMasuk.appendChild(kartu);
    });
  }

  // ------------------------------------------------------------
  // 8. Hapus pesanan (dengan konfirmasi dulu) — beneran dihapus
  //    dari Firestore, BUKAN cuma disembunyikan dari tampilan.
  // ------------------------------------------------------------
  let idAkanDihapus = null;

  gridPesananMasuk.addEventListener("click", function (e) {
    const btnHapus = e.target.closest(".btn-hapus-kartu");
    if (btnHapus) {
      e.stopPropagation();
      idAkanDihapus = btnHapus.dataset.id;
      const dataKartu = cariPesananDariCache(idAkanDihapus);
      konfirmasiNomorHapus.textContent = dataKartu
        ? 'Pesanan "' +
          dataKartu.nomorPesanan +
          '" akan dihapus permanen dari sistem & nggak bisa dikembalikan.'
        : "Pesanan akan dihapus permanen dari sistem & nggak bisa dikembalikan.";
      modalHapusOverlay.classList.add("show");
      return;
    }

    const tombol = e.target.closest(".btn-tandai-selesai");
    if (tombol) {
      idAkanDiselesaikan = tombol.dataset.id;
      konfirmasiNomorPesanan.textContent =
        'Pesanan "' + tombol.dataset.nomor + '" akan ditandai selesai.';
      modalSelesaiOverlay.classList.add("show");
      return;
    }

    const btnCatatBayar = e.target.closest(".btn-catat-bayar");
    if (btnCatatBayar) {
      e.stopPropagation();
      idAkanDibayar = btnCatatBayar.dataset.id;
      const dataKartu = cariPesananDariCache(idAkanDibayar);
      bayarNomorPesanan.textContent = btnCatatBayar.dataset.nomor;
      bayarTotalPesanan.textContent = dataKartu
        ? formatRupiah(dataKartu.total)
        : "";
      metodeBayarTerpilih = null;
      chipBayarCash.classList.remove("aktif");
      chipBayarQris.classList.remove("aktif");
      btnKonfirmasiBayar.disabled = true;
      modalBayarOverlay.classList.add("show");
      return;
    }

    // Klik di area kartu (bukan tombol) -> buka detail pesanan
    const kartu = e.target.closest(".kartu-pesanan-lengkap");
    if (kartu) {
      bukaDetailPesanan(
        kartu.dataset.id,
        cariPesananDariCache(kartu.dataset.id),
      );
    }
  });

  function tutupModalHapus() {
    modalHapusOverlay.classList.remove("show");
    idAkanDihapus = null;
  }

  btnBatalHapus.addEventListener("click", tutupModalHapus);
  modalHapusOverlay.addEventListener("click", function (e) {
    if (e.target === modalHapusOverlay) tutupModalHapus();
  });

  btnKonfirmasiHapus.addEventListener("click", async function () {
    if (!idAkanDihapus) return;

    btnKonfirmasiHapus.disabled = true;
    btnKonfirmasiHapus.textContent = "Menghapus...";

    try {
      await deleteDoc(doc(db, NAMA_KOLEKSI, idAkanDihapus));
      tutupModalHapus();
    } catch (err) {
      console.error("pesanan: gagal menghapus pesanan:", err);
      alert("Waduh, gagal menghapus pesanan. Coba lagi ya.");
    } finally {
      btnKonfirmasiHapus.disabled = false;
      btnKonfirmasiHapus.textContent = "Ya, Hapus";
    }
  });

  // ------------------------------------------------------------
  // 9. Tandai selesai (dengan konfirmasi dulu)
  // ------------------------------------------------------------
  let idAkanDiselesaikan = null;

  function tutupModalSelesai() {
    modalSelesaiOverlay.classList.remove("show");
    idAkanDiselesaikan = null;
  }

  btnBatalSelesai.addEventListener("click", tutupModalSelesai);
  modalSelesaiOverlay.addEventListener("click", function (e) {
    if (e.target === modalSelesaiOverlay) tutupModalSelesai();
  });

  btnKonfirmasiSelesai.addEventListener("click", async function () {
    if (!idAkanDiselesaikan) return;

    btnKonfirmasiSelesai.disabled = true;
    btnKonfirmasiSelesai.textContent = "Menyimpan...";

    try {
      const data = cariPesananDariCache(idAkanDiselesaikan);

      // ATURAN PALING PENTING (lihat spek): "Tandai Selesai" cuma
      // berarti pesanan sudah selesai dibuat & diantar -- BUKAN
      // berarti transaksi sudah lunas.
      // - Kalau metodeBayar SUDAH ada (pelanggan bayar duluan, atau
      //   kasir sudah catat cash/qris) -> transaksi beneran kelar,
      //   status jadi "selesai".
      // - Kalau metodeBayar BELUM ada -> pelanggan makan/minum dulu,
      //   bayar belakangan (pola khas angkringan) -> status jadi
      //   "selesai_belum_bayar", nunggu dicatat lewat tombol
      //   "Catat Pembayaran".
      const statusBaru =
        data && data.metodeBayar ? "selesai" : "selesai_belum_bayar";

      await updateDoc(doc(db, NAMA_KOLEKSI, idAkanDiselesaikan), {
        status: statusBaru,
        selesaiPada: serverTimestamp(),
      });
      tutupModalSelesai();
    } catch (err) {
      console.error("pesanan: gagal menandai selesai:", err);
      alert("Waduh, gagal update status. Coba lagi ya.");
    } finally {
      btnKonfirmasiSelesai.disabled = false;
      btnKonfirmasiSelesai.textContent = "Ya, Selesai";
    }
  });

  // ------------------------------------------------------------
  // 10. Catat Pembayaran -- buat pesanan yang statusnya "Selesai
  //     (Belum Bayar)" (Kasus B: pelanggan makan/minum dulu, bayar
  //     belakangan). Begitu metode dipilih & dikonfirmasi, pesanan
  //     resmi jadi "Selesai (Cash)" / "Selesai (QRIS)" -- baru dari
  //     titik ini transaksi dihitung ke pendapatan & statistik
  //     (lihat dashboard.js, yang mengacu ke field dibayarPada).
  // ------------------------------------------------------------
  const modalBayarOverlay = document.getElementById("modalBayarOverlay");
  const modalBayarClose = document.getElementById("modalBayarClose");
  const bayarNomorPesanan = document.getElementById("bayarNomorPesanan");
  const bayarTotalPesanan = document.getElementById("bayarTotalPesanan");
  const chipBayarCash = document.getElementById("chipBayarCash");
  const chipBayarQris = document.getElementById("chipBayarQris");
  const btnKonfirmasiBayar = document.getElementById("btnKonfirmasiBayar");

  let idAkanDibayar = null;
  let metodeBayarTerpilih = null;

  function pilihMetodeBayar(metode) {
    metodeBayarTerpilih = metode;
    chipBayarCash.classList.toggle("aktif", metode === "cash");
    chipBayarQris.classList.toggle("aktif", metode === "qris");
    btnKonfirmasiBayar.disabled = false;
  }

  chipBayarCash.addEventListener("click", () => pilihMetodeBayar("cash"));
  chipBayarQris.addEventListener("click", () => pilihMetodeBayar("qris"));

  function tutupModalBayar() {
    modalBayarOverlay.classList.remove("show");
    idAkanDibayar = null;
    metodeBayarTerpilih = null;
    chipBayarCash.classList.remove("aktif");
    chipBayarQris.classList.remove("aktif");
    btnKonfirmasiBayar.disabled = true;
  }

  modalBayarClose.addEventListener("click", tutupModalBayar);
  modalBayarOverlay.addEventListener("click", function (e) {
    if (e.target === modalBayarOverlay) tutupModalBayar();
  });

  btnKonfirmasiBayar.addEventListener("click", async function () {
    if (!idAkanDibayar || !metodeBayarTerpilih) return;

    btnKonfirmasiBayar.disabled = true;
    btnKonfirmasiBayar.textContent = "Menyimpan...";

    try {
      await updateDoc(doc(db, NAMA_KOLEKSI, idAkanDibayar), {
        metodeBayar: metodeBayarTerpilih,
        status: "selesai",
        dibayarPada: serverTimestamp(),
      });
      tutupModalBayar();
    } catch (err) {
      console.error("pesanan: gagal mencatat pembayaran:", err);
      alert("Waduh, gagal menyimpan pembayaran. Coba lagi ya.");
    } finally {
      btnKonfirmasiBayar.disabled = false;
      btnKonfirmasiBayar.textContent = "Ya, Sudah Bayar";
    }
  });
});
