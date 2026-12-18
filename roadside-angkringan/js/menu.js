import { dengarkanMenu, hargaUntukSuhu } from "./load-menu.js";
import { db } from "./firebase-config.js";
import { dengarkanKategori, kelasIkon, escapeHtml } from "./load-kategori.js";
import { suhuTersedia, barisHargaHtml, hargaSaja } from "./suhu-menu.js";
// Menu sekarang diambil realtime dari Firestore (collection "Menu")
// lewat load-menu.js — bukan hardcode lagi. Admin atur isinya dari
// admin/menu-admin.html, dan perubahannya langsung tampil di sini
// tanpa perlu refresh (lihat pemasangan dengarkanMenu() di bagian 13).

document.addEventListener("DOMContentLoaded", function () {
  /* ==========================================
   CEK APAKAH USER SUDAH LEWAT WELCOME
========================================== */

  const namaSession = sessionStorage.getItem("roadside_nama");
  const mejaSession = sessionStorage.getItem("roadside_meja");
  const userIdSession = sessionStorage.getItem("roadside_user_id");

  if (!namaSession || !mejaSession || !userIdSession) {
    window.location.replace("welcome.html");
    return;
  }

  // ------------------------------------------------------------
  // 0. Elemen-elemen utama
  // ------------------------------------------------------------
  const namaUserEl = document.getElementById("namaUser");
  const btnCart = document.getElementById("btnCart");
  const cartBadge = document.getElementById("cartBadge");
  const kategoriTabs = document.getElementById("kategoriTabs");
  const cariWrap = document.querySelector(".cari-wrap");
  const suhuToggle = document.getElementById("suhuToggle");
  const promoBanner = document.getElementById("promoBanner");
  const inputCari = document.getElementById("inputCari");
  const menuGrid = document.getElementById("menuGrid");
  const menuKosong = document.getElementById("menuKosong");
  const btnExplore = document.getElementById("btnExplore");
  const favoritSection = document.querySelector(".favorit-section");
  const topbar = document.querySelector(".topbar");
  const fabStruk = document.getElementById("fabStruk");

  // Elemen modal detail menu
  const modalOverlay = document.getElementById("modalMenuOverlay");
  const modalSheet = document.getElementById("modalMenuSheet");
  const modalClose = document.getElementById("modalClose");
  const modalGambar = document.getElementById("modalGambar");
  const modalNama = document.getElementById("modalNama");
  const modalRating = document.getElementById("modalRating");
  const modalDeskripsi = document.getElementById("modalDeskripsi");
  const modalHarga = document.getElementById("modalHarga");
  const modalSuhuBadge = document.getElementById("modalSuhuBadge");
  const modalStatusBadge = document.getElementById("modalStatusBadge");
  const modalJumlah = document.getElementById("modalJumlah");
  const modalCatatan = document.getElementById("modalCatatan");
  const modalTotal = document.getElementById("modalTotal");
  const btnKurangJumlah = document.getElementById("btnKurangJumlah");
  const btnTambahJumlah = document.getElementById("btnTambahJumlah");
  const btnPesanSekarang = document.getElementById("btnPesanSekarang");
  const btnMasukKeranjang = document.getElementById("btnMasukKeranjang");

  // ------------------------------------------------------------
  // 1. Sapaan — ambil nama dari sessionStorage (diisi di welcome.js
  //    saat submit form, hasil dari dokumen Masuk_User di Firestore)
  // ------------------------------------------------------------
  const namaPengunjung = sessionStorage.getItem("roadside_nama");
  if (namaUserEl) {
    namaUserEl.textContent =
      namaPengunjung && namaPengunjung.trim() !== ""
        ? namaPengunjung
        : "Roadies";
  }

  // ------------------------------------------------------------
  // 2. Data menu — sekarang dinamis dari Firestore
  //    Diisi oleh dengarkanMenu() (lihat bagian 13. Inisialisasi).
  //    Bentuk tiap item sama seperti dulu ({id, kategori, suhu,
  //    nama, harga, rating, stok, deskripsi, gambar, status}) jadi
  //    seluruh kode render kartu/modal di bawah tidak perlu diubah.
  // ------------------------------------------------------------
  let DATA_MENU = [];
  let menuSudahDimuat = false;

  // ------------------------------------------------------------
  // 3. State tampilan
  // ------------------------------------------------------------
  // Kategori sekarang dinamis (diatur admin di Kelola Menu > Kelola Kategori).
  // kategoriAktif diisi otomatis dengan kategori pertama setelah data dimuat.
  let DAFTAR_KATEGORI = [];
  let kategoriAktif = "";
  let kataKunci = "";
  // suhu yang lagi aktif di toggle Panas/Dingin (dipakai buat nentuin
  // badge suhu di popup — bukan dari item.suhu bawaan lagi)
  let suhuAktif = "Panas";

  // Terapkan class suhu ("panas"/"dingin") ke <body> dan ke promo banner
  // sekaligus, supaya background utama halaman & banner promo ikut
  // berganti (plus efek partikel bara/salju tipis dari CSS).
  function terapkanSuhu(suhu) {
    const kelas = suhu === "Dingin" ? "dingin" : "panas";

    document.body.classList.remove("suhu-panas", "suhu-dingin");
    document.body.classList.add(
      kelas === "dingin" ? "suhu-dingin" : "suhu-panas",
    );

    if (promoBanner) {
      promoBanner.classList.remove("panas", "dingin");
      promoBanner.classList.add(kelas);
    }
  }

  // Item & jumlah yang lagi aktif di dalam modal
  let itemModalAktif = null;
  let jumlahModalAktif = 1;

  // ------------------------------------------------------------
  // 4. Keranjang — disimpan di sessionStorage supaya siap dibaca
  //    oleh keranjang.html nanti. Formatnya: array of
  //    { id, nama, harga, qty }
  // ------------------------------------------------------------
  function ambilKeranjang() {
    try {
      const raw = sessionStorage.getItem("roadside_keranjang");
      return raw ? JSON.parse(raw) : [];
    } catch (err) {
      return [];
    }
  }

  function simpanKeranjang(keranjang) {
    sessionStorage.setItem("roadside_keranjang", JSON.stringify(keranjang));
  }

  function totalItemKeranjang(keranjang) {
    return keranjang.reduce(function (total, item) {
      return total + item.qty;
    }, 0);
  }

  function perbaruiBadgeKeranjang() {
    const total = totalItemKeranjang(ambilKeranjang());
    cartBadge.textContent = total;
    cartBadge.classList.toggle("show", total > 0);
  }

  // PENTING: item di keranjang diidentifikasi dari kombinasi id + suhu,
  // bukan id doang. Jadi "Cappuccino Panas" dan "Cappuccino Dingin"
  // dianggap 2 pesanan yang beda, bisa masuk keranjang bersamaan.
  function itemSudahDipilih(menuId) {
    return ambilKeranjang().some(function (i) {
      return i.id === menuId && i.suhu === suhuAktif;
    });
  }

  function qtyDiKeranjang(menuId) {
    const item = ambilKeranjang().find(function (i) {
      return i.id === menuId && i.suhu === suhuAktif;
    });
    return item ? item.qty : 0;
  }

  // Ambil catatan yang udah pernah dituliskan user buat item ini
  // (kalau item-nya udah ada di keranjang sebelumnya, dengan suhu yang sama)
  function catatanDiKeranjang(menuId) {
    const item = ambilKeranjang().find(function (i) {
      return i.id === menuId && i.suhu === suhuAktif;
    });
    return item && item.catatan ? item.catatan : "";
  }

  // Set jumlah + catatan + suhu item di keranjang secara eksplisit
  // (bukan cuma toggle). qty 0 -> item dihapus dari keranjang.
  // Setiap item di keranjang sudah punya "id" unik (id menu itu
  // sendiri) yang juga dipakai buat nyimpen catatan & suhu-nya, jadi
  // datanya otomatis ke-attach ke item yang tepat. Gambar & suhu ikut
  // disimpan di sini supaya keranjang.html bisa render kartu tanpa
  // perlu akses ulang ke DATA_MENU.
  function upsertItemKeranjang(menuItem, qty, catatan, suhu) {
    const keranjang = ambilKeranjang();
    const suhuDipilih = suhu || "Panas";
    // Kunci pencarian item = id + suhu, supaya "Cappuccino Panas" dan
    // "Cappuccino Dingin" dianggap 2 baris keranjang yang terpisah.
    const index = keranjang.findIndex(function (i) {
      return i.id === menuItem.id && i.suhu === suhuDipilih;
    });
    const catatanBersih = (catatan || "").trim();

    if (qty <= 0) {
      if (index !== -1) keranjang.splice(index, 1);
    } else if (index === -1) {
      keranjang.push({
        id: menuItem.id,
        nama: menuItem.nama,
        harga: hargaUntukSuhu(menuItem, suhuDipilih),
        gambar: menuItem.gambar || "",
        qty: qty,
        catatan: catatanBersih,
        suhu: suhuDipilih,
      });
    } else {
      keranjang[index].qty = qty;
      keranjang[index].harga = hargaUntukSuhu(menuItem, suhuDipilih);
      keranjang[index].catatan = catatanBersih;
      keranjang[index].suhu = suhuDipilih;
      keranjang[index].gambar = menuItem.gambar || "";
    }

    simpanKeranjang(keranjang);
    perbaruiBadgeKeranjang();
  }

  function perbaruiTampilanTombolKartu(menuId) {
    const tombol = menuGrid.querySelector(
      '.btn-tambah[data-menu-id="' + menuId + '"]',
    );
    if (!tombol) return;
    const dipilih = itemSudahDipilih(menuId);
    tombol.classList.toggle("dipilih", dipilih);
    tombol.setAttribute("aria-pressed", dipilih ? "true" : "false");
    tombol.innerHTML = dipilih
      ? '<i class="fa-solid fa-check"></i>'
      : '<i class="fa-solid fa-plus"></i>';
  }

  // ------------------------------------------------------------
  // 4b. FAB "Pesanan Saya" — kalau user sempat checkout (pesan
  //     sekarang / bayar dari keranjang) lalu balik lagi ke sini
  //     lewat tombol back di struk.html sebelum kelar bayar,
  //     data "roadside_struk_data" masih ada di sessionStorage.
  //     FAB ini muncul supaya dia gampang balik ke struk buat
  //     lanjut bayar, nggak perlu mesan ulang dari nol.
  // ------------------------------------------------------------
  function cekPesananTertunda() {
    if (!fabStruk) return;
    const raw = sessionStorage.getItem("roadside_struk_data");
    let adaStruk = !!raw;

    // Kalau pesanan QRIS sudah keklik "Bayar" (dibayarPada ke-set di
    // Firestore), struk.js nandain "sudahDibayar: true" di data ini walau
    // sessionStorage-nya sengaja belum dihapus (masih dipakai qrcode.html
    // buat nampilin QR + link WA). FAB "Pesanan Saya" nggak perlu nongol
    // lagi buat pesanan yang sudah kelar dibayar ini.
    if (adaStruk) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.sudahDibayar) adaStruk = false;
      } catch (err) {
        // JSON rusak -> anggap masih ada struk tertunda seperti biasa
      }
    }

    fabStruk.classList.toggle("show", adaStruk);
  }

  if (fabStruk) {
    fabStruk.addEventListener("click", function () {
      window.location.href = "struk.html";
    });
  }

  // Dicek lagi tiap kali user balik ke tab/halaman ini (mis. dari
  // struk.html pakai tombol back browser, bukan cuma tombol back
  // custom di struk.js), supaya FAB tetap sinkron sama sessionStorage.
  window.addEventListener("pageshow", cekPesananTertunda);

  // ------------------------------------------------------------
  // 5. Render kartu menu
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka).toLocaleString("id-ID");
  }

  function buatKartuMenu(item) {
    const soldOut = item.status === "sold-out";

    const kartu = document.createElement("article");
    kartu.className = "menu-card";
    // atribut data-* ini yang nanti dipakai panel admin untuk
    // menarget & mengubah kartu tanpa perlu render ulang semuanya
    kartu.dataset.menuId = item.id;
    kartu.dataset.kategori = item.kategori;
    kartu.dataset.suhu = item.suhu;
    kartu.dataset.status = item.status;

    const gambarWrap = document.createElement("div");
    gambarWrap.className = "menu-card-img";
    if (item.gambar && item.gambar.trim() !== "") {
      gambarWrap.style.backgroundImage = `url("${item.gambar}")`;
    } else {
      gambarWrap.classList.add("no-image");
    }

    const btnTambah = document.createElement("button");
    btnTambah.type = "button";
    btnTambah.className = "btn-tambah";
    btnTambah.dataset.aksi = "tambah";
    btnTambah.dataset.menuId = item.id;
    btnTambah.setAttribute("aria-label", "Pilih " + item.nama);
    btnTambah.disabled = soldOut;

    const sudahDipilih = !soldOut && itemSudahDipilih(item.id);
    btnTambah.innerHTML = sudahDipilih
      ? '<i class="fa-solid fa-check"></i>'
      : '<i class="fa-solid fa-plus"></i>';
    btnTambah.classList.toggle("dipilih", sudahDipilih);
    btnTambah.setAttribute("aria-pressed", sudahDipilih ? "true" : "false");
    gambarWrap.appendChild(btnTambah);

    // Icon suhu (api/es) di pojok kartu, mengikuti toggle Panas/Dingin
    // yang lagi aktif — biar keliatan varian mana yang bakal dipesan.
    const dinginAktif = suhuAktif === "Dingin";
    const iconSuhu = document.createElement("span");
    iconSuhu.className =
      "menu-card-suhu-icon " + (dinginAktif ? "dingin" : "panas");
    iconSuhu.setAttribute(
      "aria-label",
      dinginAktif ? "Varian dingin" : "Varian panas",
    );
    iconSuhu.innerHTML = dinginAktif
      ? '<i class="fa-solid fa-snowflake"></i>'
      : '<i class="fa-solid fa-fire"></i>';
    gambarWrap.appendChild(iconSuhu);

    const body = document.createElement("div");
    body.className = "menu-card-body";
    body.innerHTML =
      '<p class="menu-card-nama" data-field="nama">' +
      item.nama +
      "</p>" +
      '<p class="menu-card-harga" data-field="harga">' +
      hargaSaja(item, suhuAktif) +
      "</p>" +
      '<p class="menu-card-desk" data-field="deskripsi">' +
      item.deskripsi +
      "</p>" +
      '<span class="badge-status ' +
      (soldOut ? "sold-out" : "ready") +
      '" data-field="status">' +
      '<i class="fa-solid ' +
      (soldOut ? "fa-xmark" : "fa-check") +
      '"></i> ' +
      (soldOut ? "Sold Out" : "Ready") +
      "</span>";

    kartu.appendChild(gambarWrap);
    kartu.appendChild(body);
    return kartu;
  }

  function renderGrid() {
    const kataLower = kataKunci.trim().toLowerCase();

    const hasil = DATA_MENU.filter(function (item) {
      const cocokKategori = item.kategori === kategoriAktif;
      const cocokKata =
        kataLower === "" || item.nama.toLowerCase().includes(kataLower);
      const cocokSuhu = suhuTersedia(item).includes(suhuAktif);
      return cocokKategori && cocokKata && cocokSuhu;
    });

    menuGrid.innerHTML = "";
    hasil.forEach(function (item) {
      menuGrid.appendChild(buatKartuMenu(item));
    });

    menuKosong.classList.toggle("show", hasil.length === 0);
    if (!menuSudahDimuat) {
      menuKosong.textContent = "Memuat menu...";
    } else {
      menuKosong.textContent = "Menu tidak ditemukan 😔";
    }
  }

  // ------------------------------------------------------------
  // 5b. Tab kategori — dibuat dari Firestore (collection "Kategori")
  // ------------------------------------------------------------
  function renderTabsKategori() {
    // kategori aktif sudah dihapus / belum ada -> pindah ke yang pertama
    const masihAda = DAFTAR_KATEGORI.some(function (k) {
      return k.nama === kategoriAktif;
    });
    if (!masihAda) {
      kategoriAktif = DAFTAR_KATEGORI.length ? DAFTAR_KATEGORI[0].nama : "";
    }

    kategoriTabs.innerHTML = "";
    DAFTAR_KATEGORI.forEach(function (k) {
      const tombol = document.createElement("button");
      tombol.type = "button";
      tombol.className =
        "tab-kategori" + (k.nama === kategoriAktif ? " aktif" : "");
      tombol.dataset.kategori = k.nama;
      tombol.innerHTML =
        '<i class="' + kelasIkon(k.ikon) + '"></i> ' + escapeHtml(k.nama);
      kategoriTabs.appendChild(tombol);
    });

    // tinggi tab berubah -> hitung ulang posisi sticky
    aturOffsetSticky();
  }

  // ------------------------------------------------------------
  // 6. Event: ganti kategori
  // ------------------------------------------------------------
  kategoriTabs.addEventListener("click", function (e) {
    const tombol = e.target.closest(".tab-kategori");
    if (!tombol) return;

    kategoriTabs.querySelectorAll(".tab-kategori").forEach(function (t) {
      t.classList.remove("aktif");
    });
    tombol.classList.add("aktif");

    kategoriAktif = tombol.dataset.kategori;
    renderGrid();
  });

  // ------------------------------------------------------------
  // 7. Event: toggle suhu (Panas/Dingin)
  //    Grid hanya menampilkan menu yang dijual pada suhu ini.
  // ------------------------------------------------------------
  suhuToggle.addEventListener("click", function (e) {
    const tombol = e.target.closest(".btn-suhu");
    if (!tombol) return;

    suhuToggle.querySelectorAll(".btn-suhu").forEach(function (t) {
      t.classList.remove("aktif");
    });
    tombol.classList.add("aktif");

    suhuAktif = tombol.dataset.suhu;

    // Ganti background body & promo banner sesuai suhu yang aktif:
    // "Panas" -> efek bara, "Dingin" -> efek salju
    terapkanSuhu(suhuAktif);

    // Render ulang kartu: status "sudah di keranjang" (centang) itu
    // sekarang tergantung suhu yang aktif, jadi harus dievaluasi ulang
    // tiap kali suhu diganti — kartu yang tadi keceklis (mis. Panas)
    // bisa balik jadi "+" kalau varian Dingin-nya belum dipesan.
    renderGrid();
  });

  // ------------------------------------------------------------
  // 8. Event: cari menu
  // ------------------------------------------------------------
  inputCari.addEventListener("input", function () {
    kataKunci = inputCari.value;
    renderGrid();
  });

  // ============================================================
  // 9. MODAL DETAIL MENU
  //    Dibuka saat klik tombol "+" di kartu manapun (Coffee,
  //    Non Coffee, Tea — semua kartu pakai kelas .btn-tambah yang
  //    sama, jadi otomatis berlaku untuk semua kategori).
  // ============================================================

  function bukaModalMenu(item) {
    itemModalAktif = item;

    // jumlah awal: kalau item ini sudah ada di keranjang, mulai dari
    // qty yang sudah tersimpan; kalau belum, mulai dari 1
    const qtyTersimpan = qtyDiKeranjang(item.id);
    jumlahModalAktif = qtyTersimpan > 0 ? qtyTersimpan : 1;

    modalNama.textContent = item.nama;
    modalRating.textContent =
      item.rating != null ? item.rating.toFixed(1) : "-";
    modalDeskripsi.textContent = item.deskripsi;
    modalHarga.innerHTML = barisHargaHtml(item, suhuAktif);

    if (item.gambar && item.gambar.trim() !== "") {
      modalGambar.style.backgroundImage = `url("${item.gambar}")`;
      modalGambar.classList.remove("no-image");
    } else {
      modalGambar.style.backgroundImage = "";
      modalGambar.classList.add("no-image");
    }

    // Badge suhu ikut tombol Panas/Dingin yang lagi aktif di halaman
    // menu (suhuAktif), bukan dari suhu bawaan item lagi
    const dingin = suhuAktif === "Dingin";
    modalSuhuBadge.classList.toggle("dingin", dingin);
    modalSuhuBadge.innerHTML = dingin
      ? '<i class="fa-solid fa-snowflake"></i> <span>Ice</span>'
      : '<i class="fa-solid fa-mug-hot"></i> <span>Hot</span>';

    // Ready / Sold Out tetap ikut status item aslinya (sama seperti
    // yang tertera di card sebelum modal dibuka)
    const soldOut = item.status === "sold-out";
    modalStatusBadge.classList.toggle("sold-out", soldOut);
    modalStatusBadge.innerHTML = soldOut
      ? '<i class="fa-solid fa-xmark"></i> <span>Sold Out</span>'
      : '<i class="fa-solid fa-circle-check"></i> <span>Ready</span>';

    modalCatatan.value = catatanDiKeranjang(item.id);

    btnPesanSekarang.disabled = soldOut;
    btnMasukKeranjang.disabled = soldOut;
    btnMasukKeranjang.classList.toggle("sudah-masuk", qtyTersimpan > 0);
    btnMasukKeranjang.innerHTML =
      qtyTersimpan > 0
        ? '<i class="fa-solid fa-check"></i> Diperbarui di Keranjang'
        : '<i class="fa-solid fa-cart-plus"></i> Masukkan ke Keranjang';

    perbaruiTampilanJumlahModal();

    modalOverlay.classList.add("show");
    document.body.style.overflow = "hidden";
  }

  function tutupModalMenu() {
    modalOverlay.classList.remove("show");
    document.body.style.overflow = "";
    itemModalAktif = null;
  }

  // Batas jumlah pesanan per item lewat modal (nggak lagi ngikut stok,
  // karena info stok sudah dihilangkan dari tampilan)
  const MAX_QTY_MODAL = 99;

  function perbaruiTampilanJumlahModal() {
    if (!itemModalAktif) return;
    modalJumlah.textContent = jumlahModalAktif;
    modalTotal.textContent = formatRupiah(
      hargaUntukSuhu(itemModalAktif, suhuAktif) * jumlahModalAktif,
    );

    btnKurangJumlah.disabled = jumlahModalAktif <= 1;
    btnTambahJumlah.disabled = jumlahModalAktif >= MAX_QTY_MODAL;
  }

  btnKurangJumlah.addEventListener("click", function () {
    if (jumlahModalAktif > 1) {
      jumlahModalAktif -= 1;
      perbaruiTampilanJumlahModal();
    }
  });

  btnTambahJumlah.addEventListener("click", function () {
    if (jumlahModalAktif < MAX_QTY_MODAL) {
      jumlahModalAktif += 1;
      perbaruiTampilanJumlahModal();
    }
  });

  modalClose.addEventListener("click", tutupModalMenu);
  modalOverlay.addEventListener("click", function (e) {
    if (e.target === modalOverlay) tutupModalMenu();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && modalOverlay.classList.contains("show")) {
      tutupModalMenu();
    }
  });

  // Tombol "Masukkan ke Keranjang" di dalam modal
  btnMasukKeranjang.addEventListener("click", function () {
    if (!itemModalAktif) return;
    upsertItemKeranjang(
      itemModalAktif,
      jumlahModalAktif,
      modalCatatan.value,
      suhuAktif,
    );
    perbaruiTampilanTombolKartu(itemModalAktif.id);
    tutupModalMenu();
  });

  // Tombol "Pesan Sekarang" di dalam modal — checkout langsung 1 item,
  // hasilnya disimpan lalu diarahkan ke struk.html (dibuat di step
  // berikutnya).
  btnPesanSekarang.addEventListener("click", function () {
    if (!itemModalAktif) return;

    const item = itemModalAktif;
    const qty = jumlahModalAktif;
    const catatan = modalCatatan.value.trim();
    const hargaSatuan = hargaUntukSuhu(item, suhuAktif);

    const dataPesanan = {
      namaPembeli: namaSession,
      meja: mejaSession,
      userId: userIdSession,
      items: [
        {
          id: item.id,
          nama: item.nama,
          harga: hargaSatuan,
          qty: qty,
          catatan: catatan,
          suhu: suhuAktif,
        },
      ],
      total: hargaSatuan * qty,
      waktu: new Date().toISOString(),
    };

    sessionStorage.setItem("roadside_struk_data", JSON.stringify(dataPesanan));
    window.location.href = "struk.html";
  });

  // ------------------------------------------------------------
  // 10. Event: tambah ke keranjang (delegasi klik di dalam grid)
  //     Sekarang klik "+" membuka MODAL, bukan langsung toggle.
  // ------------------------------------------------------------
  menuGrid.addEventListener("click", function (e) {
    const tombol = e.target.closest('[data-aksi="tambah"]');
    if (!tombol || tombol.disabled) return;

    const item = DATA_MENU.find(function (i) {
      return i.id === tombol.dataset.menuId;
    });
    if (!item) return;

    // Kalau tombolnya udah keceklis (berarti item ini udah ada di
    // keranjang), sekali klik lagi = batal pesan menu ini langsung,
    // tombol balik jadi "+" lagi — tanpa perlu buka modal dulu.
    // Modal cuma dibuka kalau user mau pilih/atur jumlah menu baru.
    const sudahDipilih = tombol.classList.contains("dipilih");
    if (sudahDipilih) {
      upsertItemKeranjang(item, 0, "", suhuAktif);
      perbaruiTampilanTombolKartu(item.id);

      tombol.classList.add("btn-tambah-klik");
      tombol.addEventListener(
        "animationend",
        function () {
          tombol.classList.remove("btn-tambah-klik");
        },
        { once: true },
      );
      return;
    }

    bukaModalMenu(item);
  });

  // ------------------------------------------------------------
  // 11. Event: buka keranjang
  // ------------------------------------------------------------
  btnCart.addEventListener("click", function () {
    window.location.href = "keranjang.html";
  });

  // ------------------------------------------------------------
  // 12. Event: tombol "Explore Now" scroll ke daftar menu
  // ------------------------------------------------------------
  if (btnExplore && favoritSection) {
    btnExplore.addEventListener("click", function () {
      favoritSection.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  // ------------------------------------------------------------
  // 13. Inisialisasi
  // ------------------------------------------------------------
  perbaruiBadgeKeranjang();
  cekPesananTertunda(); // FAB "Pesanan Saya" tampil kalau ada struk tertunda
  terapkanSuhu(suhuAktif); // set background body & banner sesuai suhu default (Panas)
  renderGrid(); // render awal: kosong + "Memuat menu..." sampai data datang

  // Dengarkan koleksi "Menu" di Firestore secara realtime. Setiap
  // kali admin menambah/mengedit/menghapus menu dari
  // admin/menu-admin.html, grid di sini otomatis di-render ulang
  // tanpa perlu refresh halaman.
  // Dengarkan daftar kategori (realtime). Admin menambah / menghapus /
  // mengurutkan kategori -> tab di atas langsung ikut berubah.
  dengarkanKategori(db, function (daftarKategori) {
    DAFTAR_KATEGORI = daftarKategori;
    renderTabsKategori();
    renderGrid();
  });

  dengarkanMenu(function (daftarMenu) {
    DATA_MENU = daftarMenu;
    menuSudahDimuat = true;
    renderGrid();
  });

  // Hitung tinggi topbar & kategori-tabs supaya kategori-tabs dan
  // cari-wrap bisa nempel (sticky) tepat di bawahnya tanpa numpuk.
  function aturOffsetSticky() {
    if (topbar) {
      document.documentElement.style.setProperty(
        "--topbar-h",
        `${topbar.getBoundingClientRect().height}px`,
      );
    }
    if (kategoriTabs) {
      document.documentElement.style.setProperty(
        "--kategori-h",
        `${kategoriTabs.getBoundingClientRect().height}px`,
      );
    }
  }

  aturOffsetSticky();
  window.addEventListener("resize", aturOffsetSticky);

  window.addEventListener("scroll", function () {
    if (window.scrollY > 10) {
      topbar.classList.add("scrolled");
      if (cariWrap) cariWrap.classList.add("scrolled");
    } else {
      topbar.classList.remove("scrolled");
      if (cariWrap) cariWrap.classList.remove("scrolled");
    }
  });
});
