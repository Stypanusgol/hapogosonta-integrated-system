// pesanan-aktif.js
// ============================================================
// Halaman khusus "Pesanan Aktif" milik KASIR — beda dengan
// admin/pesanan.html (yang isinya pesanan ONLINE dari pelanggan
// lewat website, alurnya lebih panjang: menunggu_konfirmasi ->
// diproses -> selesai).
//
// Di sini cuma nampilin pesanan yang:
//   - sumber === "kasir"        (dibuat lewat admin/kasir/index.html)
//   - status === "menunggu_pembayaran"
//
// UI & UX-nya sengaja dibikin SAMA PERSIS kayak halaman Kasir
// (kasir.css dipakai bareng), cuma isinya beda: tiap kartu di sini
// nampilin nomor urut "Pesanan01", "Pesanan02", dst (field
// `nomorPesanan` yang sudah dibuat sequential oleh kasir.js),
// GANTI dari format lama "KSR-xxx".
//
// Begitu barista klik "Selesaikan Pesanan" & pilih metode bayar,
// dokumennya di-update jadi status: "selesai" -- dan karena
// riwayat.js membaca SEMUA pesanan berstatus "selesai"/"dibatalkan"
// tanpa peduli sumbernya, transaksi ini otomatis langsung muncul
// juga di riwayat.html tanpa perlu perubahan apa pun di sana.
// ============================================================

import { auth, db } from "../js/firebase-config.js";
import { initNotifikasiPesanan } from "../js/push-notifikasi.js";
import { initDetailPesanan, bukaDetailPesanan } from "../js/detail-pesanan.js";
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
  updateDoc,
  deleteDoc,
  doc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "../login.html";
const HALAMAN_KASIR = "index.html";
const NAMA_KOLEKSI = "Pesanan";
// Sama persis dengan kunci-kunci di kasir.js -- dipakai bareng buat
// fitur "Tambah Menu (opsional)" di kartu pesanan aktif: klik tombolnya
// nyalin item pesanan ini ke draft Kasir + nyimpen id dokumennya, terus
// redirect ke index.html supaya barista bisa nambah menu lagi.
const KUNCI_DRAFT = "roadside_kasir_draft";
const KUNCI_EDIT_ID = "roadside_kasir_edit_id";
const KUNCI_EDIT_NOMOR = "roadside_kasir_edit_nomor";
const KUNCI_TOAST_LINTAS_HALAMAN = "roadside_kasir_toast_lintas_halaman";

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
    // Tetap kasih tau kalau ada pesanan ONLINE baru masuk selagi
    // barista buka halaman ini (sama kayak di kasir.js).
    initNotifikasiPesanan(function (id) {
      bukaDetailPesanan(id, cariAktifDariCache(id));
    });
    mulaiDengarkanPesananAktif();
  });

  async function logoutKasir() {
    await signOut(auth);
    window.location.replace(HALAMAN_LOGIN);
  }

  document.getElementById("btnLogout").addEventListener("click", logoutKasir);

  // Tombol logout icon-only di topbar -- cuma kepakai di mobile/tablet
  // (<900px), karena di layar itu sidebar (yang tadinya nampung tombol
  // logout) sudah digantikan bottom-nav-kasir yang ngambang.
  const btnLogoutTopbar = document.getElementById("btnLogoutTopbar");
  if (btnLogoutTopbar) {
    btnLogoutTopbar.addEventListener("click", logoutKasir);
  }

  // ------------------------------------------------------------
  // 1. Sidebar drawer (desktop >=900px saja; di mobile/tablet
  //    sidebar disembunyikan & digantikan bottom-nav-kasir)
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
  // 2. Helper umum
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function escapeHtml(teks) {
    const d = document.createElement("div");
    d.textContent = teks == null ? "" : String(teks);
    return d.innerHTML;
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

  let waktuToast = null;
  function tampilkanToast(pesan, sukses) {
    const toast = document.getElementById("toastKasir");
    clearTimeout(waktuToast);
    toast.textContent = pesan;
    toast.classList.toggle("sukses", !!sukses);
    toast.classList.add("show");
    waktuToast = setTimeout(function () {
      toast.classList.remove("show");
    }, 2600);
  }

  // Toast "titipan" dari index.html kasir (misal setelah "Buat Pesanan
  // Aktif" / "Update Pesanan Aktif" yang langsung redirect ke halaman
  // ini) -- tampilkan sekali lalu buang.
  (function tampilkanToastLintasHalamanJikaAda() {
    try {
      const raw = sessionStorage.getItem(KUNCI_TOAST_LINTAS_HALAMAN);
      if (!raw) return;
      sessionStorage.removeItem(KUNCI_TOAST_LINTAS_HALAMAN);
      const data = JSON.parse(raw);
      if (data && data.pesan) {
        tampilkanToast(data.pesan, !!data.sukses);
      }
    } catch (err) {
      /* abaikan */
    }
  })();

  // ============================================================
  // 3. PESANAN AKTIF -- hanya transaksi dari Kasir (sumber:"kasir")
  //    yang statusnya masih "menunggu_pembayaran". Pesanan online
  //    tetap dikelola lewat halaman "Pesanan Masuk" (admin/pesanan.html).
  // ============================================================
  const gridAktifKasir = document.getElementById("gridAktifKasir");
  const statusAktifKasir = document.getElementById("statusAktifKasir");
  const badgeAktifSidebar = document.getElementById("badgeAktifSidebar");
  // Badge yang sama juga ditampilkan di bottom-nav-kasir (mobile/tablet).
  const badgeAktifBn = document.getElementById("badgeAktifBn");

  let semuaAktifKasir = [];

  function cariAktifDariCache(id) {
    return semuaAktifKasir.find((p) => p.id === id) || null;
  }

  function petakanDokumen(docSnap) {
    const data = docSnap.data();
    return {
      id: docSnap.id,
      // "Pesanan01", "Pesanan02", dst -- dibuat sequential oleh
      // kasir.js saat pesanan ini dibuat (GANTI dari format lama
      // "KSR-xxx" yang acak).
      nomorPesanan: data.nomorPesanan || docSnap.id.slice(0, 6),
      namaPembeli: data.namaPembeli || "Pelanggan Langsung",
      meja: data.meja || "Kasir",
      sumber: data.sumber || "kasir",
      items: Array.isArray(data.items) ? data.items : [],
      total: Number(data.total) || 0,
      status: data.status || "menunggu_pembayaran",
      metodeBayar: data.metodeBayar || null,
      waktu: data.waktu ? data.waktu.toDate() : new Date(),
    };
  }

  function renderBadgeAktif() {
    const jumlah = semuaAktifKasir.length;
    badgeAktifSidebar.textContent = jumlah;
    badgeAktifSidebar.hidden = jumlah === 0;
    if (badgeAktifBn) {
      badgeAktifBn.textContent = jumlah;
      badgeAktifBn.hidden = jumlah === 0;
    }
  }

  function renderGridAktif() {
    gridAktifKasir.innerHTML = "";

    if (semuaAktifKasir.length === 0) {
      statusAktifKasir.style.display = "block";
      statusAktifKasir.textContent = "Belum ada pesanan aktif dari Kasir.";
      return;
    }
    statusAktifKasir.style.display = "none";

    semuaAktifKasir.forEach(function (p) {
      const kartu = document.createElement("article");
      kartu.className = "kartu-pesanan-lengkap";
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

      kartu.innerHTML =
        '<button type="button" class="btn-hapus-kartu" data-id="' +
        p.id +
        '" aria-label="Batalkan pesanan ini"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="kpl-head">' +
        "<div>" +
        '<span class="kpl-nomor">' +
        escapeHtml(p.nomorPesanan) +
        '<span class="kpl-waktu">' +
        waktuRelatif(p.waktu) +
        "</span>" +
        "</span>" +
        "</div>" +
        '<span class="badge-status-pesanan">Menunggu Bayar</span>' +
        "</div>" +
        '<div class="kpl-pembeli">' +
        '<span class="badge-kasir"><i class="fa-solid fa-cash-register"></i> Kasir</span>' +
        "</div>" +
        '<div class="kpl-item-list">' +
        daftarItem +
        "</div>" +
        '<div class="kpl-footer">' +
        '<span class="kpl-total">' +
        formatRupiah(p.total) +
        "</span>" +
        "</div>" +
        '<div class="kpl-aksi-baris">' +
        '<button type="button" class="btn-tambah-menu-kartu" data-id="' +
        p.id +
        '" title="Tambah menu lagi ke pesanan ini"><i class="fa-solid fa-plus"></i> Tambah Menu</button>' +
        '<button type="button" class="btn-selesaikan-kartu" data-id="' +
        p.id +
        '"><i class="fa-solid fa-money-bill-wave"></i> Selesaikan Pesanan</button>' +
        "</div>";

      gridAktifKasir.appendChild(kartu);
    });
  }

  function mulaiDengarkanPesananAktif() {
    try {
      const qAktif = query(
        collection(db, NAMA_KOLEKSI),
        where("sumber", "==", "kasir"),
        where("status", "==", "menunggu_pembayaran"),
        orderBy("waktu", "asc"),
      );

      onSnapshot(
        qAktif,
        function (snap) {
          semuaAktifKasir = [];
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            if (!d.waktu) return; // serverTimestamp belum resolve
            semuaAktifKasir.push(petakanDokumen(docSnap));
          });
          renderBadgeAktif();
          renderGridAktif();
        },
        function (err) {
          console.error(
            "pesanan-aktif: query gagal (mungkin butuh index Firestore, cek link di console), fallback tanpa orderBy:",
            err,
          );
          mulaiDengarkanPesananAktifFallback();
        },
      );
    } catch (err) {
      mulaiDengarkanPesananAktifFallback();
    }
  }

  function mulaiDengarkanPesananAktifFallback() {
    const qFallback = query(
      collection(db, NAMA_KOLEKSI),
      where("sumber", "==", "kasir"),
      where("status", "==", "menunggu_pembayaran"),
    );
    onSnapshot(
      qFallback,
      function (snap) {
        semuaAktifKasir = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          if (!d.waktu) return;
          semuaAktifKasir.push(petakanDokumen(docSnap));
        });
        semuaAktifKasir.sort((a, b) => a.waktu - b.waktu);
        renderBadgeAktif();
        renderGridAktif();
      },
      function (err) {
        console.error("pesanan-aktif: gagal memuat pesanan aktif:", err);
        statusAktifKasir.style.display = "block";
        statusAktifKasir.textContent = "Gagal memuat pesanan aktif.";
      },
    );
  }

  // ------------------------------------------------------------
  // 3b. Klik kartu -> buka detail. Klik tombol hapus -> batalkan.
  //     Klik "Selesaikan Pesanan" -> buka modal metode bayar.
  // ------------------------------------------------------------
  let idAkanDiselesaikan = null;
  const modalBayarKasirOverlay = document.getElementById(
    "modalBayarKasirOverlay",
  );
  const modalBayarKasirClose = document.getElementById("modalBayarKasirClose");
  const mbNomorPesanan = document.getElementById("mbNomorPesanan");
  const mbTotalKasir = document.getElementById("mbTotalKasir");
  const chipMetodeCash = document.getElementById("chipMetodeCash");
  const chipMetodeQris = document.getElementById("chipMetodeQris");
  const btnSelesaikanBayarKasir = document.getElementById(
    "btnSelesaikanBayarKasir",
  );
  let metodeTerpilih = null;

  gridAktifKasir.addEventListener("click", async function (e) {
    const btnTambahMenu = e.target.closest(".btn-tambah-menu-kartu");
    if (btnTambahMenu) {
      e.stopPropagation();
      const data = cariAktifDariCache(btnTambahMenu.dataset.id);
      if (!data) return;
      try {
        // Salin item pesanan yang sudah ada ke draft Kasir, simpen id
        // dokumennya, terus balik ke index.html buat nambah menu lagi.
        // Begitu barista klik "Update Pesanan Aktif" di sana, dokumen
        // yang sama ini yang di-update (bukan bikin pesanan baru), lalu
        // otomatis balik lagi ke halaman ini.
        sessionStorage.setItem(KUNCI_DRAFT, JSON.stringify(data.items));
        sessionStorage.setItem(KUNCI_EDIT_ID, data.id);
        sessionStorage.setItem(KUNCI_EDIT_NOMOR, data.nomorPesanan);
      } catch (err) {
        console.error("pesanan-aktif: gagal menyiapkan mode tambah menu:", err);
        tampilkanToast("Gagal membuka menu tambahan. Coba lagi ya.", false);
        return;
      }
      window.location.href = HALAMAN_KASIR;
      return;
    }

    const btnHapus = e.target.closest(".btn-hapus-kartu");
    if (btnHapus) {
      e.stopPropagation();
      const data = cariAktifDariCache(btnHapus.dataset.id);
      const konfirmasi = window.confirm(
        'Batalkan pesanan "' +
          (data ? data.nomorPesanan : "") +
          '"? Pesanan ini akan dihapus permanen & tidak bisa dikembalikan.',
      );
      if (!konfirmasi) return;
      try {
        await deleteDoc(doc(db, NAMA_KOLEKSI, btnHapus.dataset.id));
        tampilkanToast("Pesanan dibatalkan", true);
      } catch (err) {
        console.error("pesanan-aktif: gagal membatalkan pesanan:", err);
        tampilkanToast("Gagal membatalkan pesanan.", false);
      }
      return;
    }

    const btnSelesai = e.target.closest(".btn-selesaikan-kartu");
    if (btnSelesai) {
      e.stopPropagation();
      idAkanDiselesaikan = btnSelesai.dataset.id;
      const data = cariAktifDariCache(idAkanDiselesaikan);
      if (!data) return;
      metodeTerpilih = null;
      chipMetodeCash.classList.remove("aktif");
      chipMetodeQris.classList.remove("aktif");
      btnSelesaikanBayarKasir.disabled = true;
      mbNomorPesanan.textContent = data.nomorPesanan;
      mbTotalKasir.textContent = formatRupiah(data.total);
      modalBayarKasirOverlay.classList.add("show");
      return;
    }

    const kartu = e.target.closest(".kartu-pesanan-lengkap");
    if (kartu) {
      bukaDetailPesanan(kartu.dataset.id, cariAktifDariCache(kartu.dataset.id));
    }
  });

  function pilihMetode(metode) {
    metodeTerpilih = metode;
    chipMetodeCash.classList.toggle("aktif", metode === "cash");
    chipMetodeQris.classList.toggle("aktif", metode === "qris");
    btnSelesaikanBayarKasir.disabled = false;
  }

  chipMetodeCash.addEventListener("click", () => pilihMetode("cash"));
  chipMetodeQris.addEventListener("click", () => pilihMetode("qris"));

  function tutupModalBayarKasir() {
    modalBayarKasirOverlay.classList.remove("show");
    idAkanDiselesaikan = null;
  }
  modalBayarKasirClose.addEventListener("click", tutupModalBayarKasir);
  modalBayarKasirOverlay.addEventListener("click", function (e) {
    if (e.target === modalBayarKasirOverlay) tutupModalBayarKasir();
  });

  btnSelesaikanBayarKasir.addEventListener("click", async function () {
    if (!idAkanDiselesaikan || !metodeTerpilih) return;

    btnSelesaikanBayarKasir.disabled = true;
    btnSelesaikanBayarKasir.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

    try {
      // Menandai pesanan ini "selesai" -- begitu status ini
      // ter-update, riwayat.js (yang membaca SEMUA pesanan
      // berstatus selesai/dibatalkan, tanpa filter sumber) otomatis
      // langsung menampilkannya juga di riwayat.html.
      await updateDoc(doc(db, NAMA_KOLEKSI, idAkanDiselesaikan), {
        metodeBayar: metodeTerpilih,
        status: "selesai",
        dibayarPada: serverTimestamp(),
        selesaiPada: serverTimestamp(),
      });
      tutupModalBayarKasir();
      tampilkanToast("Transaksi selesai — cek Riwayat Transaksi", true);
    } catch (err) {
      console.error("pesanan-aktif: gagal menyelesaikan pembayaran:", err);
      tampilkanToast("Gagal menyimpan pembayaran. Coba lagi ya.", false);
    } finally {
      btnSelesaikanBayarKasir.disabled = false;
      btnSelesaikanBayarKasir.innerHTML =
        '<i class="fa-solid fa-check"></i> Selesaikan Pesanan';
    }
  });
});
