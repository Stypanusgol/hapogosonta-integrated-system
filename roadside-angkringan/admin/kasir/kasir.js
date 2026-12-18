// kasir.js
// ============================================================
// Halaman "Kasir" — POS sederhana buat barista mencatat pesanan
// pelanggan yang datang LANGSUNG ke tempat (bukan lewat website).
//
// PRINSIP UTAMA (biar nyambung ke sistem yang sudah ada):
// - Pesanan Kasir ditulis ke collection Firestore "Pesanan" YANG
//   SAMA dengan pesanan online, cuma ditandai field `sumber: "kasir"`
//   (pesanan online tidak punya field ini / dianggap "online").
//   Karena itu, dashboard.js, riwayat.js, pesanan.js otomatis ikut
//   menghitung transaksi Kasir TANPA perlu diubah.
// - Alur status pesanan Kasir sengaja lebih pendek dari online:
//     menunggu_pembayaran (= "Pesanan Aktif")  ->  selesai
//   (skip status "diproses" / "menunggu_konfirmasi" yang di alur
//   online dipakai buat menunggu konfirmasi QRIS jarak jauh —
//   di Kasir, bayar & konfirmasi terjadi langsung di tempat).
//   Halaman buat melihat & menyelesaikan "Pesanan Aktif" ada di
//   file terpisah: pesanan-aktif.html / pesanan-aktif.js — supaya
//   halaman Kasir ini fokus cuma buat MEMILIH MENU & bikin pesanan.
// - Menu di halaman Kasir DIAMBIL DARI Firestore collection "Menu"
//   (realtime, onSnapshot) -- collection yang SAMA yang dikelola lewat
//   admin/menu-admin.html dan dipakai menu.html customer. Jadi tambah /
//   edit / hapus menu, ubah harga, atau tandai "Sold Out" di Kelola Menu
//   langsung ikut berubah di Kasir tanpa edit kode.
//   Kasir tidak butuh gambar sama sekali (biar hemat), makanya tiap
//   kartu menu cuma nampilin nama & harga. Urutan kartu mengikuti
//   field "urutan" dari Kelola Menu.
// ============================================================

import { auth, db } from "../js/firebase-config.js";
import { suhuTersedia, barisHargaHtml } from "/js/suhu-menu.js";
import { dengarkanKategori, kelasIkon, escapeHtml } from "/js/load-kategori.js";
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
  onSnapshot,
  addDoc,
  updateDoc,
  doc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "../login.html";
const HALAMAN_PESANAN_AKTIF = "pesanan-aktif.html";
const NAMA_KOLEKSI = "Pesanan";
const KUNCI_DRAFT = "roadside_kasir_draft";
const KUNCI_URUT_PESANAN = "roadside_kasir_nomor_urut";
// Dipakai barengan pesanan-aktif.js buat fitur "Tambah Menu (opsional)":
// begitu barista klik "Tambah Menu" di kartu Pesanan Aktif, halaman itu
// nyalin item pesanan yang sudah ada ke KUNCI_DRAFT + nyimpen id dokumen
// Firestore-nya di KUNCI_EDIT_ID, lalu redirect balik ke index.html ini.
// Selama KUNCI_EDIT_ID ada isinya, halaman Kasir dianggap lagi "mode
// tambah menu" -- klik "Buat Pesanan Aktif" jadi UPDATE dokumen lama
// (bukan bikin dokumen baru), terus balik lagi ke pesanan-aktif.html.
const KUNCI_EDIT_ID = "roadside_kasir_edit_id";
const KUNCI_EDIT_NOMOR = "roadside_kasir_edit_nomor";
// Toast yang mau ditampilin di HALAMAN LAIN (pesanan-aktif.html) setelah
// redirect -- soalnya toast biasa (tampilkanToast) ilang begitu halaman
// ini ditinggalkan.
const KUNCI_TOAST_LINTAS_HALAMAN = "roadside_kasir_toast_lintas_halaman";

const NAMA_KOLEKSI_MENU = "Menu";

document.addEventListener("DOMContentLoaded", function () {
  // ------------------------------------------------------------
  // 0. Auth guard (identik pola di pesanan.js/dashboard.js)
  // ------------------------------------------------------------
  initDetailPesanan();

  onAuthStateChanged(auth, function (user) {
    if (!user) {
      window.location.replace(HALAMAN_LOGIN);
      return;
    }
    // Barista yang lagi di halaman Kasir tetap dikasih tau kalau ada
    // pesanan ONLINE baru masuk (push-notifikasi.js sendiri yang
    // menyaring supaya pesanan buatan Kasir sendiri tidak ikut
    // memicu notifikasi "Pesanan baru masuk").
    initNotifikasiPesanan(function (id) {
      bukaDetailPesanan(id, null);
    });
    mulaiHitungBadgeAktif();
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

  // ============================================================
  // 3. MENU -- kategori, search, grid. Sumbernya Firestore collection
  //    "Menu" (dikelola di menu-admin.html), realtime, tanpa gambar.
  // ============================================================
  const kategoriTabsKasir = document.getElementById("kategoriTabsKasir");
  const inputCariKasir = document.getElementById("inputCariKasir");
  const gridMenuKasir = document.getElementById("gridMenuKasir");
  const statusMenuKasir = document.getElementById("statusMenuKasir");
  const paginasiMenuKasir = document.getElementById("paginasiMenuKasir");

  // Diisi oleh dengarkanMenuKasir() di bawah setiap kali data Menu di
  // Firestore berubah.
  let DATA_MENU = [];
  let menuSudahDimuat = false;
  let gagalMemuatMenu = false;
  // Kategori dinamis (diatur admin di Kelola Menu > Kelola Kategori).
  let DAFTAR_KATEGORI = [];
  let kategoriAktif = "";
  let kataKunci = "";
  const ITEM_PER_HALAMAN = 6;
  let halamanAktif = 1;

  // Cek apakah sebuah menu (berdasar id) sudah ada di draft pesanan --
  // dipakai buat nentuin ikon kartu: "+" (belum) atau centang (sudah).
  function itemAdaDiDraft(idMenu) {
    return ambilDraft().some(function (i) {
      return i.id === idMenu;
    });
  }

  function renderGridMenu() {
    const kataLower = kataKunci.trim().toLowerCase();
    const hasil = DATA_MENU.filter(function (item) {
      const cocokKategori = item.kategori === kategoriAktif;
      const cocokKata =
        kataLower === "" || item.nama.toLowerCase().includes(kataLower);
      return cocokKategori && cocokKata;
    });

    // --- Paginasi: 6 menu per halaman ---
    const totalHalaman = Math.max(
      1,
      Math.ceil(hasil.length / ITEM_PER_HALAMAN),
    );
    if (halamanAktif > totalHalaman) halamanAktif = totalHalaman;
    if (halamanAktif < 1) halamanAktif = 1;

    const awal = (halamanAktif - 1) * ITEM_PER_HALAMAN;
    const hasilHalaman = hasil.slice(awal, awal + ITEM_PER_HALAMAN);

    gridMenuKasir.innerHTML = "";
    hasilHalaman.forEach(function (item) {
      const soldOut = item.status === "sold-out";
      const sudahDitambah = !soldOut && itemAdaDiDraft(item.id);

      const kartu = document.createElement("article");
      kartu.className =
        "kartu-menu-kasir" +
        (soldOut ? " sold-out" : "") +
        (sudahDitambah ? " ditambahkan" : "");
      kartu.dataset.menuId = item.id;

      kartu.innerHTML =
        '<div class="kmk-icon"><i class="fa-solid fa-mug-saucer"></i></div>' +
        '<div class="kmk-body">' +
        '<p class="kmk-nama">' +
        escapeHtml(item.nama) +
        "</p>" +
        '<p class="kmk-harga">' +
        suhuTersedia(item)
          .map((suhu) => barisHargaHtml(item, suhu))
          .join("") +
        "</p>" +
        "</div>" +
        (soldOut
          ? '<span class="kmk-aksi-soldout">Habis</span>'
          : '<span class="kmk-aksi" aria-hidden="true"><i class="fa-solid ' +
            (sudahDitambah ? "fa-check" : "fa-plus") +
            '"></i></span>');

      if (!soldOut) {
        kartu.addEventListener("click", function () {
          bukaModalItem(item);
        });
      }

      gridMenuKasir.appendChild(kartu);
    });

    let pesanStatus = "";
    if (gagalMemuatMenu) {
      pesanStatus =
        "Gagal memuat menu. Cek koneksi internet lalu muat ulang halaman.";
    } else if (!menuSudahDimuat) {
      pesanStatus = "Memuat menu...";
    } else if (DATA_MENU.length === 0) {
      pesanStatus = "Belum ada menu. Tambahkan dulu di Kelola Menu.";
    } else if (hasil.length === 0) {
      pesanStatus = "Menu tidak ditemukan.";
    }
    statusMenuKasir.style.display = pesanStatus ? "block" : "none";
    statusMenuKasir.textContent = pesanStatus;

    renderPaginasiMenu(totalHalaman);
  }

  function renderPaginasiMenu(totalHalaman) {
    paginasiMenuKasir.innerHTML = "";
    if (totalHalaman <= 1) return;

    function buatTombol(label, halaman, opsi) {
      opsi = opsi || {};
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "paginasi-btn" + (opsi.aktif ? " aktif" : "");
      btn.textContent = label;
      btn.disabled = !!opsi.nonaktif;
      btn.addEventListener("click", function () {
        halamanAktif = halaman;
        renderGridMenu();
        gridMenuKasir.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return btn;
    }

    paginasiMenuKasir.appendChild(
      buatTombol("‹", halamanAktif - 1, { nonaktif: halamanAktif === 1 }),
    );
    for (let h = 1; h <= totalHalaman; h++) {
      paginasiMenuKasir.appendChild(
        buatTombol(String(h), h, { aktif: h === halamanAktif }),
      );
    }
    paginasiMenuKasir.appendChild(
      buatTombol("›", halamanAktif + 1, {
        nonaktif: halamanAktif === totalHalaman,
      }),
    );
  }

  // Tab kategori dibuat dari Firestore (collection "Kategori")
  function renderTabsKategoriKasir() {
    const masihAda = DAFTAR_KATEGORI.some(function (k) {
      return k.nama === kategoriAktif;
    });
    if (!masihAda) {
      kategoriAktif = DAFTAR_KATEGORI.length ? DAFTAR_KATEGORI[0].nama : "";
    }
    kategoriTabsKasir.innerHTML = "";
    DAFTAR_KATEGORI.forEach(function (k) {
      const tombol = document.createElement("button");
      tombol.type = "button";
      tombol.className =
        "tab-kategori-kasir" + (k.nama === kategoriAktif ? " aktif" : "");
      tombol.dataset.kategori = k.nama;
      tombol.innerHTML =
        '<i class="' + kelasIkon(k.ikon) + '"></i> ' + escapeHtml(k.nama);
      kategoriTabsKasir.appendChild(tombol);
    });
  }

  kategoriTabsKasir.addEventListener("click", function (e) {
    const tombol = e.target.closest(".tab-kategori-kasir");
    if (!tombol) return;
    kategoriTabsKasir
      .querySelectorAll(".tab-kategori-kasir")
      .forEach((t) => t.classList.remove("aktif"));
    tombol.classList.add("aktif");
    kategoriAktif = tombol.dataset.kategori;
    halamanAktif = 1;
    renderGridMenu();
  });

  inputCariKasir.addEventListener("input", function () {
    kataKunci = inputCariKasir.value;
    halamanAktif = 1;
    renderGridMenu();
  });

  // Dengarkan collection "Menu" secara realtime. Bentuk item disamakan
  // dengan yang dipakai render kartu/modal di bawah ({id, kategori,
  // nama, harga, gambar, status}), jadi kode render tidak berubah.
  // Diurutkan di sisi klien (bukan orderBy Firestore) supaya menu yang
  // belum punya field "urutan" tetap tampil -- sama seperti menu-admin.
  function dengarkanMenuKasir() {
    onSnapshot(
      collection(db, NAMA_KOLEKSI_MENU),
      function (snap) {
        const daftar = [];
        snap.forEach(function (docSnap) {
          const data = docSnap.data();
          daftar.push({
            id: docSnap.id,
            kategori: data.kategori || "Coffee",
            nama: data.nama || "Tanpa nama",
            suhu: data.suhu || "Panas",
            harga: Number(data.harga) || 0,
            hargaDingin:
              Number(data.hargaDingin) > 0 ? Number(data.hargaDingin) : null,
            gambar: "", // sengaja kosong -- Kasir tidak pakai gambar sama sekali
            status: data.status === "sold-out" ? "sold-out" : "ready",
            urutan: data.urutan != null ? Number(data.urutan) || 0 : 0,
          });
        });
        daftar.sort(function (a, b) {
          return a.urutan - b.urutan || a.nama.localeCompare(b.nama, "id");
        });
        DATA_MENU = daftar;
        menuSudahDimuat = true;
        gagalMemuatMenu = false;
        renderGridMenu();
      },
      function (err) {
        console.error("kasir: gagal memuat koleksi Menu:", err);
        menuSudahDimuat = true;
        gagalMemuatMenu = true;
        renderGridMenu();
      },
    );
  }

  // ============================================================
  // 4. DRAFT PESANAN (pesanan yang lagi "dibangun" buat pelanggan
  //    yang ada di depan barista sekarang). Disimpan sementara di
  //    sessionStorage supaya nggak hilang kalau halaman ke-refresh
  //    nggak sengaja -- TAPI belum masuk Firestore sampai barista
  //    klik "Buat Pesanan Aktif".
  // ============================================================
  function ambilDraft() {
    try {
      const raw = sessionStorage.getItem(KUNCI_DRAFT);
      return raw ? JSON.parse(raw) : [];
    } catch (err) {
      return [];
    }
  }

  function simpanDraft(draft) {
    sessionStorage.setItem(KUNCI_DRAFT, JSON.stringify(draft));
  }

  function totalDraft(draft) {
    return draft.reduce((t, i) => t + i.harga * i.qty, 0);
  }

  function jumlahItemDraft(draft) {
    return draft.reduce((t, i) => t + i.qty, 0);
  }

  // ------------------------------------------------------------
  // 4a-bis. Mode "Tambah Menu" -- lihat catatan KUNCI_EDIT_ID di atas.
  // ------------------------------------------------------------
  function ambilModeEdit() {
    try {
      const id = sessionStorage.getItem(KUNCI_EDIT_ID);
      if (!id) return null;
      return { id: id, nomor: sessionStorage.getItem(KUNCI_EDIT_NOMOR) || "" };
    } catch (err) {
      return null;
    }
  }

  function keluarModeEdit() {
    try {
      sessionStorage.removeItem(KUNCI_EDIT_ID);
      sessionStorage.removeItem(KUNCI_EDIT_NOMOR);
    } catch (err) {
      /* abaikan */
    }
  }

  function simpanToastLintasHalaman(pesan, sukses) {
    try {
      sessionStorage.setItem(
        KUNCI_TOAST_LINTAS_HALAMAN,
        JSON.stringify({ pesan: pesan, sukses: !!sukses }),
      );
    } catch (err) {
      /* abaikan */
    }
  }

  let modeEdit = ambilModeEdit();

  function perbaruiTampilanModeEdit() {
    if (modeEdit) {
      draftModeEditInfo.hidden = false;
      draftModeEditNomor.textContent = modeEdit.nomor || "pesanan ini";
      btnBuatPesananAktif.innerHTML =
        '<i class="fa-solid fa-receipt"></i> Update Pesanan Aktif';
    } else {
      draftModeEditInfo.hidden = true;
      btnBuatPesananAktif.innerHTML =
        '<i class="fa-solid fa-receipt"></i> Buat Pesanan Aktif';
    }
  }

  const barDraftKasir = document.getElementById("barDraftKasir");

  function perbaruiBarDraft() {
    const draft = ambilDraft();
    const jumlah = jumlahItemDraft(draft);

    barDraftKasir.classList.toggle("show", jumlah > 0);
    document.getElementById("barDraftJumlah").textContent = jumlah + " item";
    document.getElementById("barDraftTotal").textContent = formatRupiah(
      totalDraft(draft),
    );
  }

  // ------------------------------------------------------------
  // 4b. Modal detail item (pilih suhu / jumlah / catatan) -- tanpa
  //     gambar, cuma nama, harga, suhu, jumlah, catatan.
  // ------------------------------------------------------------
  const modalItemOverlay = document.getElementById("modalItemOverlay");
  const modalItemClose = document.getElementById("modalItemClose");
  const miNama = document.getElementById("miNama");
  const miHarga = document.getElementById("miHarga");
  const suhuToggleKasir = document.getElementById("suhuToggleKasir");
  const miJumlah = document.getElementById("miJumlah");
  const miKurang = document.getElementById("miKurang");
  const miTambah = document.getElementById("miTambah");
  const miCatatan = document.getElementById("miCatatan");
  const miTotal = document.getElementById("miTotal");
  const btnTambahKePesanan = document.getElementById("btnTambahKePesanan");

  let itemAktifModal = null;
  let jumlahAktifModal = 1;
  let suhuAktifModal = "Panas";
  const MAX_QTY = 99;

  // Harga sesuai suhu. `harga` = Panas; kalau hargaDingin kosong,
  // harga Dingin sama dengan Panas.
  function hargaSuhu(item, suhu) {
    return suhu === "Dingin" && item.hargaDingin
      ? item.hargaDingin
      : item.harga;
  }

  function bukaModalItem(item) {
    itemAktifModal = item;
    jumlahAktifModal = 1;
    const tersedia = suhuTersedia(item);
    suhuAktifModal = tersedia[0];
    miCatatan.value = "";

    miNama.textContent = item.nama;
    miHarga.textContent = formatRupiah(hargaSuhu(item, suhuAktifModal));

    suhuToggleKasir.querySelectorAll(".btn-suhu-kasir").forEach((b) => {
      b.classList.toggle("aktif", b.dataset.suhu === suhuAktifModal);
      b.disabled = !tersedia.includes(b.dataset.suhu);
    });

    perbaruiTampilanModalItem();
    modalItemOverlay.classList.add("show");
  }

  function tutupModalItem() {
    modalItemOverlay.classList.remove("show");
    itemAktifModal = null;
  }

  function perbaruiTampilanModalItem() {
    if (!itemAktifModal) return;
    miJumlah.textContent = jumlahAktifModal;
    miHarga.textContent = formatRupiah(
      hargaSuhu(itemAktifModal, suhuAktifModal),
    );
    miTotal.textContent = formatRupiah(
      hargaSuhu(itemAktifModal, suhuAktifModal) * jumlahAktifModal,
    );
    miKurang.disabled = jumlahAktifModal <= 1;
    miTambah.disabled = jumlahAktifModal >= MAX_QTY;
  }

  modalItemClose.addEventListener("click", tutupModalItem);
  modalItemOverlay.addEventListener("click", function (e) {
    if (e.target === modalItemOverlay) tutupModalItem();
  });

  suhuToggleKasir.addEventListener("click", function (e) {
    const tombol = e.target.closest(".btn-suhu-kasir");
    if (!tombol || tombol.disabled) return;
    suhuToggleKasir
      .querySelectorAll(".btn-suhu-kasir")
      .forEach((b) => b.classList.remove("aktif"));
    tombol.classList.add("aktif");
    suhuAktifModal = tombol.dataset.suhu;
    perbaruiTampilanModalItem();
  });

  miKurang.addEventListener("click", function () {
    if (jumlahAktifModal > 1) {
      jumlahAktifModal -= 1;
      perbaruiTampilanModalItem();
    }
  });
  miTambah.addEventListener("click", function () {
    if (jumlahAktifModal < MAX_QTY) {
      jumlahAktifModal += 1;
      perbaruiTampilanModalItem();
    }
  });

  btnTambahKePesanan.addEventListener("click", function () {
    if (!itemAktifModal) return;

    const draft = ambilDraft();
    // Kunci baris = id menu + suhu, sama seperti pola keranjang customer,
    // supaya "Kopi Panas" & "Kopi Dingin" tetap jadi 2 baris terpisah.
    const index = draft.findIndex(
      (i) => i.id === itemAktifModal.id && i.suhu === suhuAktifModal,
    );
    const catatanBersih = miCatatan.value.trim();

    if (index === -1) {
      draft.push({
        id: itemAktifModal.id,
        nama: itemAktifModal.nama,
        harga: hargaSuhu(itemAktifModal, suhuAktifModal),
        qty: jumlahAktifModal,
        suhu: suhuAktifModal,
        catatan: catatanBersih,
      });
    } else {
      draft[index].qty += jumlahAktifModal;
      draft[index].catatan = catatanBersih || draft[index].catatan;
    }

    simpanDraft(draft);
    perbaruiBarDraft();
    renderGridMenu();
    tampilkanToast(itemAktifModal.nama + " ditambahkan ke pesanan", true);
    tutupModalItem();
  });

  // ------------------------------------------------------------
  // 4c. Modal keranjang / "Pesanan Berjalan"
  // ------------------------------------------------------------
  const modalDraftOverlay = document.getElementById("modalDraftOverlay");
  const modalDraftClose = document.getElementById("modalDraftClose");
  const btnLihatDraft = document.getElementById("btnLihatDraft");
  const daftarDraftKasir = document.getElementById("daftarDraftKasir");
  const draftTotalModal = document.getElementById("draftTotalModal");
  const btnBuatPesananAktif = document.getElementById("btnBuatPesananAktif");
  const draftModeEditInfo = document.getElementById("draftModeEditInfo");
  const draftModeEditNomor = document.getElementById("draftModeEditNomor");
  const btnBatalModeEdit = document.getElementById("btnBatalModeEdit");

  function renderDaftarDraft() {
    const draft = ambilDraft();
    daftarDraftKasir.innerHTML = "";

    if (draft.length === 0) {
      daftarDraftKasir.innerHTML =
        '<p class="panel-status">Belum ada item. Pilih menu dulu ya.</p>';
    }

    draft.forEach(function (item, index) {
      const detail = [];
      if (item.suhu) detail.push(item.suhu);
      if (item.catatan) detail.push(item.catatan);

      const baris = document.createElement("div");
      baris.className = "baris-draft-kasir";
      baris.innerHTML =
        '<div class="bdk-nama-wrap">' +
        '<p class="bdk-nama">' +
        escapeHtml(item.nama) +
        (detail.length
          ? "<small>" + escapeHtml(detail.join(" · ")) + "</small>"
          : "") +
        "</p>" +
        "</div>" +
        '<div class="bdk-qty-ctrl">' +
        '<button type="button" class="bdk-qty-btn" data-aksi="kurang" data-index="' +
        index +
        '"><i class="fa-solid fa-minus"></i></button>' +
        '<span class="bdk-qty-val">' +
        item.qty +
        "</span>" +
        '<button type="button" class="bdk-qty-btn" data-aksi="tambah" data-index="' +
        index +
        '"><i class="fa-solid fa-plus"></i></button>' +
        "</div>" +
        '<button type="button" class="bdk-hapus" data-aksi="hapus" data-index="' +
        index +
        '"><i class="fa-solid fa-trash"></i></button>';

      daftarDraftKasir.appendChild(baris);
    });

    draftTotalModal.textContent = formatRupiah(totalDraft(draft));
    btnBuatPesananAktif.disabled = draft.length === 0;
  }

  daftarDraftKasir.addEventListener("click", function (e) {
    const tombol = e.target.closest("button[data-aksi]");
    if (!tombol) return;
    const draft = ambilDraft();
    const index = Number(tombol.dataset.index);
    if (!(index in draft)) return;

    if (tombol.dataset.aksi === "kurang") {
      draft[index].qty -= 1;
      if (draft[index].qty <= 0) draft.splice(index, 1);
    } else if (tombol.dataset.aksi === "tambah") {
      draft[index].qty += 1;
    } else if (tombol.dataset.aksi === "hapus") {
      draft.splice(index, 1);
    }

    simpanDraft(draft);
    renderDaftarDraft();
    perbaruiBarDraft();
    renderGridMenu();
  });

  function bukaModalDraft() {
    renderDaftarDraft();
    perbaruiTampilanModeEdit();
    modalDraftOverlay.classList.add("show");
  }
  function tutupModalDraft() {
    modalDraftOverlay.classList.remove("show");
  }

  btnBatalModeEdit.addEventListener("click", function () {
    keluarModeEdit();
    modeEdit = null;
    simpanDraft([]);
    renderDaftarDraft();
    perbaruiTampilanModeEdit();
    perbaruiBarDraft();
    renderGridMenu();
    tampilkanToast("Dibatalkan, mulai pesanan baru ya", true);
  });

  btnLihatDraft.addEventListener("click", bukaModalDraft);
  modalDraftClose.addEventListener("click", tutupModalDraft);
  modalDraftOverlay.addEventListener("click", function (e) {
    if (e.target === modalDraftOverlay) tutupModalDraft();
  });

  // ------------------------------------------------------------
  // 4d. Simpan draft jadi "Pesanan Aktif" beneran di Firestore.
  //     Nomor pesanan dibuat URUT ("Pesanan01", "Pesanan02", dst,
  //     reset tiap hari) -- GANTI dari format lama "KSR-xxx" acak.
  //     Begitu tersimpan, langsung nongol di halaman
  //     pesanan-aktif.html, dan setelah "Selesai" di sana otomatis
  //     ikut kehitung di riwayat.html.
  // ------------------------------------------------------------
  function buatNomorPesananKasir() {
    const kunciTanggal = new Date().toISOString().slice(0, 10); // yyyy-mm-dd
    const kunciCounter = KUNCI_URUT_PESANAN + "_" + kunciTanggal;
    let urut = 0;
    try {
      urut = Number(localStorage.getItem(kunciCounter) || "0");
    } catch (err) {
      urut = 0;
    }
    urut += 1;
    try {
      localStorage.setItem(kunciCounter, String(urut));
    } catch (err) {
      /* abaikan kalau localStorage nggak tersedia */
    }
    return "Pesanan" + String(urut).padStart(2, "0");
  }

  btnBuatPesananAktif.addEventListener("click", async function () {
    const draft = ambilDraft();
    if (draft.length === 0) return;

    btnBuatPesananAktif.disabled = true;
    btnBuatPesananAktif.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

    try {
      if (modeEdit) {
        // Mode "Tambah Menu": UPDATE dokumen pesanan aktif yang sudah
        // ada -- nomorPesanan & data lain dibiarkan, cuma items & total
        // yang diperbarui dengan menu tambahan.
        await updateDoc(doc(db, NAMA_KOLEKSI, modeEdit.id), {
          items: draft,
          total: totalDraft(draft),
        });
        simpanToastLintasHalaman(
          "Menu ditambahkan ke " +
            (modeEdit.nomor || "pesanan") +
            " - cek Pesanan Aktif",
          true,
        );
      } else {
        await addDoc(collection(db, NAMA_KOLEKSI), {
          nomorPesanan: buatNomorPesananKasir(),
          namaPembeli: "Pelanggan Langsung",
          meja: "Kasir",
          userId: null,
          sumber: "kasir",
          items: draft,
          total: totalDraft(draft),
          status: "menunggu_pembayaran",
          metodeBayar: null,
          waktuLokal: new Date().toISOString(),
          waktu: serverTimestamp(),
        });
        simpanToastLintasHalaman(
          "Pesanan aktif dibuat - cek Pesanan Aktif",
          true,
        );
      }

      simpanDraft([]);
      keluarModeEdit();
      // Langsung buka halaman Pesanan Aktif -- barista gak perlu klik
      // manual "Pesanan Aktif" di sidebar lagi.
      window.location.href = HALAMAN_PESANAN_AKTIF;
    } catch (err) {
      console.error("kasir: gagal menyimpan pesanan aktif:", err);
      tampilkanToast("Gagal menyimpan pesanan. Coba lagi ya.", false);
      btnBuatPesananAktif.disabled = false;
      perbaruiTampilanModeEdit();
    }
  });

  // ============================================================
  // 5. Badge jumlah "Pesanan Aktif" di sidebar -- cuma ngitung,
  //    daftar lengkapnya ada di halaman pesanan-aktif.html.
  // ============================================================
  const badgeAktifSidebar = document.getElementById("badgeAktifSidebar");
  // Badge yang sama juga ditampilkan di bottom-nav-kasir (mobile/tablet).
  const badgeAktifBn = document.getElementById("badgeAktifBn");

  function mulaiHitungBadgeAktif() {
    try {
      const qAktif = query(
        collection(db, NAMA_KOLEKSI),
        where("sumber", "==", "kasir"),
        where("status", "==", "menunggu_pembayaran"),
      );
      onSnapshot(
        qAktif,
        function (snap) {
          const jumlah = snap.size;
          badgeAktifSidebar.textContent = jumlah;
          badgeAktifSidebar.hidden = jumlah === 0;
          if (badgeAktifBn) {
            badgeAktifBn.textContent = jumlah;
            badgeAktifBn.hidden = jumlah === 0;
          }
        },
        function (err) {
          console.error("kasir: gagal menghitung pesanan aktif:", err);
        },
      );
    } catch (err) {
      console.error("kasir: gagal memasang listener badge aktif:", err);
    }
  }

  // ------------------------------------------------------------
  // 6. Inisialisasi tampilan awal
  // ------------------------------------------------------------
  renderGridMenu(); // tampil dulu "Memuat menu..." sampai data Firestore masuk
  dengarkanKategori(db, function (daftarKategori) {
    DAFTAR_KATEGORI = daftarKategori;
    renderTabsKategoriKasir();
    halamanAktif = 1;
    renderGridMenu();
  });
  dengarkanMenuKasir();
  perbaruiBarDraft();
  perbaruiTampilanModeEdit();
  // Kalau datang dari "Tambah Menu" di pesanan-aktif.html (draft sudah
  // diisi item pesanan lama), langsung buka modal biar kelihatan.
  if (modeEdit) {
    bukaModalDraft();
  }
});
