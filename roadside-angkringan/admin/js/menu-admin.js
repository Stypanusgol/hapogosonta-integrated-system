import { auth, db } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  doc,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  NAMA_KOLEKSI_KATEGORI,
  KATEGORI_BAWAAN,
  IKON_PILIHAN,
  dengarkanKategori,
  kelasIkon,
  escapeHtml,
} from "/js/load-kategori.js";
import { suhuTersedia, formatRibuan, barisHargaHtml } from "/js/suhu-menu.js";

const HALAMAN_LOGIN = "login.html";
const NAMA_KOLEKSI = "Menu";
const PREFIX_ID_MENU = "menu_";

// ============================================================
// KONFIGURASI CLOUDINARY — WAJIB DIISI SEBELUM UPLOAD BISA JALAN
// ============================================================
// 1. Buat akun gratis di https://cloudinary.com
// 2. Di Dashboard, salin "Cloud Name" -> isi CLOUDINARY_CLOUD_NAME
// 3. Settings > Upload > Upload presets > Add upload preset
//    - Signing Mode: pilih "Unsigned"
//    - simpan, lalu salin nama presetnya -> isi CLOUDINARY_UPLOAD_PRESET
// (unsigned preset supaya upload bisa langsung dari browser tanpa
//  perlu backend/API secret)
const CLOUDINARY_CLOUD_NAME = "qhlzuysl";
const CLOUDINARY_UPLOAD_PRESET = "roadside";

document.addEventListener("DOMContentLoaded", function () {
  // ------------------------------------------------------------
  // 0. Auth guard — halaman ini cuma boleh diakses admin yang
  //    sudah login (pola sama seperti admin/js/login.js)
  // ------------------------------------------------------------
  onAuthStateChanged(auth, function (user) {
    if (!user) {
      window.location.replace(HALAMAN_LOGIN);
    }
  });

  const btnLogout = document.getElementById("btnLogout");
  btnLogout.addEventListener("click", async function () {
    await signOut(auth);
    window.location.replace(HALAMAN_LOGIN);
  });

  // ------------------------------------------------------------
  // 1. Elemen-elemen
  // ------------------------------------------------------------
  const sidebar = document.getElementById("sidebar");
  const overlaySidebar = document.getElementById("overlaySidebar");
  const btnBurger = document.getElementById("btnBurger");

  const gridMenuAdmin = document.getElementById("gridMenuAdmin");
  const statusKosong = document.getElementById("statusKosong");
  const filterKategori = document.getElementById("filterKategori");
  const inputCariMenu = document.getElementById("inputCariMenu");
  const btnClearCari = document.getElementById("btnClearCari");
  const paginationMenu = document.getElementById("paginationMenu");

  const ringkasanTotal = document.getElementById("ringkasanTotal");
  const ringkasanReady = document.getElementById("ringkasanReady");
  const ringkasanSoldOut = document.getElementById("ringkasanSoldOut");

  const btnBukaFormTambah = document.getElementById("btnBukaFormTambah");
  const modalFormOverlay = document.getElementById("modalFormOverlay");
  const formMenu = document.getElementById("formMenu");
  const judulModalForm = document.getElementById("judulModalForm");
  const btnTutupForm = document.getElementById("btnTutupForm");
  const btnSimpanMenu = document.getElementById("btnSimpanMenu");
  const pesanErrorForm = document.getElementById("pesanErrorForm");

  const inputMenuId = document.getElementById("inputMenuId");
  const inputNama = document.getElementById("inputNama");
  const inputKategori = document.getElementById("inputKategori");
  const inputSuhu = document.getElementById("inputSuhu");
  const inputHarga = document.getElementById("inputHarga");
  const inputHargaDingin = document.getElementById("inputHargaDingin");
  const inputStok = document.getElementById("inputStok");
  const inputRating = document.getElementById("inputRating");
  const inputStatus = document.getElementById("inputStatus");
  const inputDeskripsi = document.getElementById("inputDeskripsi");
  const inputUrutan = document.getElementById("inputUrutan");

  const inputGambar = document.getElementById("inputGambar");
  const previewGambar = document.getElementById("previewGambar");
  const progresUpload = document.getElementById("progresUpload");

  const modalHapusOverlay = document.getElementById("modalHapusOverlay");
  const konfirmasiNamaMenu = document.getElementById("konfirmasiNamaMenu");
  const btnBatalHapus = document.getElementById("btnBatalHapus");
  const btnKonfirmasiHapus = document.getElementById("btnKonfirmasiHapus");

  // ------------------------------------------------------------
  // 2. Sidebar mobile (burger menu)
  // ------------------------------------------------------------
  function bukaSidebar() {
    sidebar.classList.add("show");
    overlaySidebar.classList.add("show");
  }
  function tutupSidebar() {
    sidebar.classList.remove("show");
    overlaySidebar.classList.remove("show");
  }
  btnBurger.addEventListener("click", bukaSidebar);
  overlaySidebar.addEventListener("click", tutupSidebar);

  // ------------------------------------------------------------
  // 3. State
  // ------------------------------------------------------------
  let semuaMenu = [];
  let kategoriFilterAktif = "Semua";
  let kataKunciCari = "";
  let halamanAktif = 1;
  const MENU_PER_HALAMAN = 6;
  let gambarUrlTerpilih = "";
  let menuSudahDimuat = false;

  // "22.000" -> 22000
  function angkaDari(teks) {
    return Number(String(teks).replace(/\D/g, "")) || 0;
  }

  // Titik ribuan muncul langsung saat diketik, posisi kursor dijaga
  function formatInputHarga(input) {
    const kursor = input.selectionStart ?? input.value.length;
    let digitKiri = input.value.slice(0, kursor).replace(/\D/g, "").length;
    const angka = angkaDari(input.value);
    input.value = angka ? formatRibuan(angka) : "";
    let posisi = 0;
    while (posisi < input.value.length && digitKiri > 0) {
      if (input.value[posisi] !== ".") digitKiri--;
      posisi++;
    }
    input.setSelectionRange(posisi, posisi);
  }

  // Hanya kolom harga milik suhu yang dipilih yang aktif. Nilai kolom
  // nonaktif disimpan sementara, jadi kembali kalau diaktifkan lagi.
  function aturInputHarga() {
    const suhu = inputSuhu.value;
    [
      [inputHarga, suhu !== "Dingin", "22.000"],
      [inputHargaDingin, suhu !== "Panas", "29.500"],
    ].forEach(([input, aktif, contoh]) => {
      if (!aktif && !input.disabled) {
        input.dataset.simpanan = input.value;
        input.value = "";
      } else if (aktif && input.disabled) {
        input.value = input.dataset.simpanan || "";
      }
      input.disabled = !aktif;
      input.placeholder = aktif ? contoh : "Tidak aktif";
    });
  }

  inputSuhu.addEventListener("change", aturInputHarga);
  [inputHarga, inputHargaDingin].forEach((input) =>
    input.addEventListener("input", () => formatInputHarga(input)),
  );

  // ------------------------------------------------------------
  // 4. Render grid + ringkasan
  // ------------------------------------------------------------
  function renderRingkasan() {
    ringkasanTotal.textContent = semuaMenu.length;
    ringkasanReady.textContent = semuaMenu.filter(
      (m) => m.status !== "sold-out",
    ).length;
    ringkasanSoldOut.textContent = semuaMenu.filter(
      (m) => m.status === "sold-out",
    ).length;
  }

  function buatKartuAdmin(item) {
    const soldOut = item.status === "sold-out";

    const kartu = document.createElement("article");
    kartu.className = "kartu-menu-admin";

    const gambarWrap = document.createElement("div");
    gambarWrap.className = "kartu-menu-admin-img";
    if (item.gambar) {
      gambarWrap.style.backgroundImage = `url("${item.gambar}")`;
    } else {
      gambarWrap.innerHTML = '<i class="fa-solid fa-image"></i>';
    }
    gambarWrap.innerHTML +=
      '<span class="kartu-menu-admin-badge ' +
      (soldOut ? "sold-out" : "") +
      '">' +
      (soldOut ? "Sold Out" : "Ready") +
      "</span>";

    const body = document.createElement("div");
    body.className = "kartu-menu-admin-body";
    body.innerHTML =
      '<span class="kartu-menu-admin-kategori">' +
      escapeHtml(item.kategori) +
      "</span>" +
      '<p class="kartu-menu-admin-nama">' +
      item.nama +
      "</p>" +
      '<p class="kartu-menu-admin-harga">' +
      suhuTersedia(item)
        .map((suhu) => barisHargaHtml(item, suhu))
        .join("") +
      "</p>" +
      '<p class="kartu-menu-admin-stok">Stok: ' +
      (item.stok != null ? item.stok : "-") +
      "</p>" +
      '<div class="kartu-menu-admin-aksi">' +
      '<button type="button" class="btn-edit-menu" data-aksi="edit"><i class="fa-solid fa-pen"></i> Edit</button>' +
      '<button type="button" class="btn-hapus-menu" data-aksi="hapus"><i class="fa-solid fa-trash"></i> Hapus</button>' +
      "</div>";

    kartu.appendChild(gambarWrap);
    kartu.appendChild(body);

    kartu
      .querySelector('[data-aksi="edit"]')
      .addEventListener("click", () => bukaFormEdit(item));
    kartu
      .querySelector('[data-aksi="hapus"]')
      .addEventListener("click", () => bukaKonfirmasiHapus(item));

    return kartu;
  }

  function ambilMenuTersaring() {
    const kataKunci = kataKunciCari.trim().toLowerCase();
    return semuaMenu.filter((m) => {
      const cocokKategori =
        kategoriFilterAktif === "Semua" || m.kategori === kategoriFilterAktif;
      const cocokKataKunci =
        !kataKunci || m.nama.toLowerCase().includes(kataKunci);
      return cocokKategori && cocokKataKunci;
    });
  }

  function renderGridAdmin() {
    const hasil = ambilMenuTersaring();

    const totalHalaman = Math.max(
      1,
      Math.ceil(hasil.length / MENU_PER_HALAMAN),
    );
    if (halamanAktif > totalHalaman) halamanAktif = totalHalaman;
    if (halamanAktif < 1) halamanAktif = 1;

    const mulai = (halamanAktif - 1) * MENU_PER_HALAMAN;
    const hasilHalaman = hasil.slice(mulai, mulai + MENU_PER_HALAMAN);

    gridMenuAdmin.innerHTML = "";
    hasilHalaman.forEach((item) =>
      gridMenuAdmin.appendChild(buatKartuAdmin(item)),
    );

    const kosong = hasil.length === 0;
    statusKosong.classList.toggle("show", kosong);
    statusKosong.textContent = !menuSudahDimuat
      ? "Memuat menu..."
      : kataKunciCari.trim()
        ? `Tidak ada menu yang cocok dengan "${kataKunciCari.trim()}".`
        : "Belum ada menu di kategori ini.";

    renderPagination(totalHalaman);
    renderRingkasan();
  }

  function renderPagination(totalHalaman) {
    paginationMenu.innerHTML = "";
    if (totalHalaman <= 1) return;

    function buatTombolHalaman(label, halaman, opsi) {
      opsi = opsi || {};
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pg-btn" + (opsi.aktif ? " aktif" : "");
      btn.textContent = label;
      if (opsi.disabled) btn.disabled = true;
      btn.addEventListener("click", function () {
        halamanAktif = halaman;
        renderGridAdmin();
        gridMenuAdmin.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return btn;
    }

    function buatTitik() {
      const span = document.createElement("span");
      span.className = "pg-titik";
      span.textContent = "…";
      return span;
    }

    paginationMenu.appendChild(
      buatTombolHalaman("‹", halamanAktif - 1, {
        disabled: halamanAktif === 1,
      }),
    );

    const halamanDitampilkan = new Set([1, totalHalaman]);
    for (let h = halamanAktif - 1; h <= halamanAktif + 1; h++) {
      if (h >= 1 && h <= totalHalaman) halamanDitampilkan.add(h);
    }

    let halamanSebelumnya = 0;
    Array.from(halamanDitampilkan)
      .sort((a, b) => a - b)
      .forEach((h) => {
        if (halamanSebelumnya && h - halamanSebelumnya > 1) {
          paginationMenu.appendChild(buatTitik());
        }
        paginationMenu.appendChild(
          buatTombolHalaman(String(h), h, { aktif: h === halamanAktif }),
        );
        halamanSebelumnya = h;
      });

    paginationMenu.appendChild(
      buatTombolHalaman("›", halamanAktif + 1, {
        disabled: halamanAktif === totalHalaman,
      }),
    );
  }

  filterKategori.addEventListener("click", function (e) {
    const tombol = e.target.closest(".filter-btn");
    if (!tombol) return;
    filterKategori.querySelectorAll(".filter-btn").forEach((t) => {
      t.classList.remove("aktif");
    });
    tombol.classList.add("aktif");
    kategoriFilterAktif = tombol.dataset.kategori;
    perbaruiBarTambahKategori();
    halamanAktif = 1;
    renderGridAdmin();
  });

  // ------------------------------------------------------------
  // 3b. Pencarian menu (berdasarkan nama)
  // ------------------------------------------------------------
  let timeoutCari = null;
  inputCariMenu.addEventListener("input", function () {
    btnClearCari.classList.toggle("show", inputCariMenu.value.length > 0);
    clearTimeout(timeoutCari);
    timeoutCari = setTimeout(function () {
      kataKunciCari = inputCariMenu.value;
      halamanAktif = 1;
      renderGridAdmin();
    }, 200);
  });

  btnClearCari.addEventListener("click", function () {
    inputCariMenu.value = "";
    kataKunciCari = "";
    btnClearCari.classList.remove("show");
    halamanAktif = 1;
    renderGridAdmin();
    inputCariMenu.focus();
  });

  // ------------------------------------------------------------
  // 5. Dengarkan Firestore realtime
  // ------------------------------------------------------------
  onSnapshot(
    collection(db, NAMA_KOLEKSI),
    function (snap) {
      semuaMenu = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        semuaMenu.push({
          id: docSnap.id,
          nama: data.nama || "",
          kategori: data.kategori || "Coffee",
          suhu: data.suhu || "Panas",
          harga: Number(data.harga) || 0,
          hargaDingin:
            Number(data.hargaDingin) > 0 ? Number(data.hargaDingin) : null,
          stok: data.stok != null ? Number(data.stok) : 0,
          rating: data.rating != null ? Number(data.rating) : null,
          deskripsi: data.deskripsi || "",
          gambar: data.gambar || "",
          status: data.status || "ready",
          urutan: data.urutan != null ? Number(data.urutan) : 0,
        });
      });
      semuaMenu.sort((a, b) => a.urutan - b.urutan);
      menuSudahDimuat = true;
      renderGridAdmin();
      renderDaftarKategori();
    },
    function (err) {
      console.error("menu-admin: gagal memuat koleksi Menu:", err);
      menuSudahDimuat = true;
      statusKosong.classList.add("show");
      statusKosong.textContent =
        "Gagal memuat data menu. Cek koneksi / aturan Firestore.";
    },
  );

  // ------------------------------------------------------------
  // 5b. KATEGORI dinamis (collection "Kategori")
  //     Daftar kategori dipakai di: filter di halaman ini, dropdown form
  //     menu, tab di menu.html (pelanggan), dan tab di Kasir. Karena
  //     semuanya membaca collection yang sama, perubahan di sini langsung
  //     terlihat di mana-mana.
  // ------------------------------------------------------------
  const btnBukaKategori = document.getElementById("btnBukaKategori");
  const modalKategoriOverlay = document.getElementById("modalKategoriOverlay");
  const btnTutupKategori = document.getElementById("btnTutupKategori");
  const daftarKategoriEl = document.getElementById("daftarKategori");
  const formKategori = document.getElementById("formKategori");
  const labelFormKategori = document.getElementById("labelFormKategori");
  const inputNamaKategori = document.getElementById("inputNamaKategori");
  const ikonGridKategori = document.getElementById("ikonGridKategori");
  const pesanErrorKategori = document.getElementById("pesanErrorKategori");
  const btnSimpanKategori = document.getElementById("btnSimpanKategori");
  const btnBatalEditKategori = document.getElementById("btnBatalEditKategori");

  let daftarKategori = [];
  let sudahIsiBawaan = false;
  let idKategoriDiedit = null;
  let ikonTerpilih = IKON_PILIHAN[0].ikon;
  let timerYakinHapus = null;

  function jumlahMenuDiKategori(nama) {
    return semuaMenu.filter((m) => m.kategori === nama).length;
  }

  // --- Filter di atas grid ---
  function renderFilterKategori() {
    if (
      kategoriFilterAktif !== "Semua" &&
      !daftarKategori.some((k) => k.nama === kategoriFilterAktif)
    ) {
      kategoriFilterAktif = "Semua";
    }
    filterKategori.innerHTML = "";
    const buatTombol = (nama) => {
      const b = document.createElement("button");
      b.className =
        "filter-btn" + (nama === kategoriFilterAktif ? " aktif" : "");
      b.dataset.kategori = nama;
      b.textContent = nama;
      filterKategori.appendChild(b);
    };
    buatTombol("Semua");
    daftarKategori.forEach((k) => buatTombol(k.nama));
    perbaruiBarTambahKategori();
  }

  // Bar "Tambah Menu di <kategori>" -- hanya tampil saat filter bukan "Semua"
  const barTambahKategori = document.getElementById("barTambahKategori");
  const namaKategoriAktif = document.getElementById("namaKategoriAktif");
  const labelTambahDiKategori = document.getElementById(
    "labelTambahDiKategori",
  );
  const btnTambahDiKategori = document.getElementById("btnTambahDiKategori");

  function perbaruiBarTambahKategori() {
    const tampil = kategoriFilterAktif !== "Semua";
    barTambahKategori.hidden = !tampil;
    if (!tampil) return;
    namaKategoriAktif.textContent = kategoriFilterAktif;
    labelTambahDiKategori.textContent = "Tambah Menu " + kategoriFilterAktif;
  }

  // --- Dropdown di form tambah/edit menu ---
  function pastikanOpsiKategori(nama) {
    // menu lama bisa punya kategori yang sudah tidak ada di daftar
    if (!nama) return;
    const ada = Array.from(inputKategori.options).some((o) => o.value === nama);
    if (!ada) {
      const opt = document.createElement("option");
      opt.value = nama;
      opt.textContent = nama + " (tidak ada di daftar)";
      inputKategori.appendChild(opt);
    }
  }

  function renderOpsiKategori() {
    const nilaiLama = inputKategori.value;
    inputKategori.innerHTML = "";
    daftarKategori.forEach((k) => {
      const opt = document.createElement("option");
      opt.value = k.nama;
      opt.textContent = k.nama;
      inputKategori.appendChild(opt);
    });
    if (nilaiLama) {
      pastikanOpsiKategori(nilaiLama);
      inputKategori.value = nilaiLama;
    }
  }

  // --- Daftar di dalam modal Kelola Kategori ---
  function renderDaftarKategori() {
    daftarKategoriEl.innerHTML = "";
    daftarKategori.forEach((k, i) => {
      const jumlah = jumlahMenuDiKategori(k.nama);
      const li = document.createElement("li");
      li.className =
        "item-kategori" + (k.id === idKategoriDiedit ? " sedang-diedit" : "");
      li.innerHTML =
        '<span class="item-kategori-ikon"><i class="' +
        kelasIkon(k.ikon) +
        '"></i></span>' +
        '<div class="item-kategori-info">' +
        '<p class="item-kategori-nama">' +
        escapeHtml(k.nama) +
        "</p>" +
        '<p class="item-kategori-jumlah">' +
        jumlah +
        " menu</p></div>" +
        '<div class="item-kategori-aksi">' +
        '<button type="button" class="btn-aksi-kategori" data-aksi="naik" data-id="' +
        k.id +
        '" title="Naikkan"' +
        (i === 0 ? " disabled" : "") +
        '><i class="fa-solid fa-arrow-up"></i></button>' +
        '<button type="button" class="btn-aksi-kategori" data-aksi="turun" data-id="' +
        k.id +
        '" title="Turunkan"' +
        (i === daftarKategori.length - 1 ? " disabled" : "") +
        '><i class="fa-solid fa-arrow-down"></i></button>' +
        '<button type="button" class="btn-aksi-kategori" data-aksi="edit" data-id="' +
        k.id +
        '" title="Ubah"><i class="fa-solid fa-pen"></i></button>' +
        '<button type="button" class="btn-aksi-kategori hapus" data-aksi="hapus" data-id="' +
        k.id +
        '" title="Hapus"><i class="fa-solid fa-trash-can"></i></button>' +
        "</div>";
      daftarKategoriEl.appendChild(li);
    });
  }

  function renderIkonGrid() {
    ikonGridKategori.innerHTML = "";
    IKON_PILIHAN.forEach((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ikon-pilih" + (p.ikon === ikonTerpilih ? " aktif" : "");
      b.dataset.ikon = p.ikon;
      b.title = p.label;
      b.innerHTML = '<i class="' + kelasIkon(p.ikon) + '"></i>';
      ikonGridKategori.appendChild(b);
    });
  }

  function setPesanKategori(teks) {
    pesanErrorKategori.textContent = teks || "";
  }

  function keModeTambah() {
    idKategoriDiedit = null;
    inputNamaKategori.value = "";
    ikonTerpilih = IKON_PILIHAN[0].ikon;
    labelFormKategori.textContent = "Tambah kategori baru";
    btnSimpanKategori.innerHTML =
      '<i class="fa-solid fa-plus"></i> Tambah Kategori';
    btnBatalEditKategori.hidden = true;
    setPesanKategori("");
    renderIkonGrid();
    renderDaftarKategori();
  }

  function keModeEdit(kat) {
    idKategoriDiedit = kat.id;
    inputNamaKategori.value = kat.nama;
    ikonTerpilih = kat.ikon;
    labelFormKategori.textContent = "Ubah kategori";
    btnSimpanKategori.innerHTML =
      '<i class="fa-solid fa-floppy-disk"></i> Simpan Perubahan';
    btnBatalEditKategori.hidden = false;
    setPesanKategori("");
    renderIkonGrid();
    renderDaftarKategori();
    inputNamaKategori.focus();
  }

  // Pertama kali (collection masih kosong): simpan 3 kategori bawaan
  // supaya bisa langsung diubah/dihapus. ID tetap -> aman diulang.
  // Dicoba lagi setelah login admin selesai dicek.
  let kosongDiServer = false;
  function cobaIsiBawaan() {
    if (!kosongDiServer || sudahIsiBawaan || !auth.currentUser) return;
    sudahIsiBawaan = true;
    const batch = writeBatch(db);
    KATEGORI_BAWAAN.forEach((k) => {
      batch.set(doc(db, NAMA_KOLEKSI_KATEGORI, k.id), {
        nama: k.nama,
        ikon: k.ikon,
        urutan: k.urutan,
      });
    });
    batch
      .commit()
      .catch((err) =>
        console.warn("menu-admin: gagal mengisi kategori bawaan:", err),
      );
  }
  onAuthStateChanged(auth, cobaIsiBawaan);

  // Dengarkan Firestore (realtime)
  dengarkanKategori(db, function (daftar, info) {
    daftarKategori = daftar;

    kosongDiServer = info.kosong && !info.dariCache;
    cobaIsiBawaan();

    if (idKategoriDiedit && !daftar.some((k) => k.id === idKategoriDiedit)) {
      keModeTambah();
    }
    renderFilterKategori();
    renderOpsiKategori();
    renderDaftarKategori();
    renderGridAdmin();
  });

  // Buka / tutup modal
  btnBukaKategori.addEventListener("click", function () {
    keModeTambah();
    modalKategoriOverlay.classList.add("show");
  });
  function tutupModalKategori() {
    modalKategoriOverlay.classList.remove("show");
  }
  btnTutupKategori.addEventListener("click", tutupModalKategori);
  modalKategoriOverlay.addEventListener("click", function (e) {
    if (e.target === modalKategoriOverlay) tutupModalKategori();
  });

  ikonGridKategori.addEventListener("click", function (e) {
    const tombol = e.target.closest(".ikon-pilih");
    if (!tombol) return;
    ikonTerpilih = tombol.dataset.ikon;
    renderIkonGrid();
  });

  btnBatalEditKategori.addEventListener("click", keModeTambah);

  // Urutkan ulang: tulis ulang nomor urutan 1..n sesuai susunan baru
  async function simpanUrutanKategori(susunanBaru) {
    const batch = writeBatch(db);
    susunanBaru.forEach((k, i) => {
      if (k.urutan !== i + 1) {
        batch.update(doc(db, NAMA_KOLEKSI_KATEGORI, k.id), { urutan: i + 1 });
      }
    });
    await batch.commit();
  }

  async function hapusKategori(kat) {
    if (daftarKategori.length <= 1) {
      setPesanKategori("Minimal harus ada 1 kategori.");
      return;
    }
    const jumlah = jumlahMenuDiKategori(kat.nama);
    if (jumlah > 0) {
      setPesanKategori(
        'Kategori "' +
          kat.nama +
          '" masih dipakai ' +
          jumlah +
          " menu. Pindahkan atau hapus menu-nya dulu.",
      );
      return;
    }
    await deleteDoc(doc(db, NAMA_KOLEKSI_KATEGORI, kat.id));
    // susun ulang nomor urutan supaya tidak bolong
    await simpanUrutanKategori(daftarKategori.filter((k) => k.id !== kat.id));
  }

  daftarKategoriEl.addEventListener("click", async function (e) {
    const tombol = e.target.closest(".btn-aksi-kategori");
    if (!tombol || tombol.disabled) return;
    const kat = daftarKategori.find((k) => k.id === tombol.dataset.id);
    if (!kat) return;
    const aksi = tombol.dataset.aksi;
    setPesanKategori("");

    try {
      if (aksi === "edit") {
        keModeEdit(kat);
      } else if (aksi === "naik" || aksi === "turun") {
        const susunan = daftarKategori.slice();
        const i = susunan.findIndex((k) => k.id === kat.id);
        const j = aksi === "naik" ? i - 1 : i + 1;
        if (j < 0 || j >= susunan.length) return;
        [susunan[i], susunan[j]] = [susunan[j], susunan[i]];
        await simpanUrutanKategori(susunan);
      } else if (aksi === "hapus") {
        // klik 2x untuk konfirmasi
        if (!tombol.classList.contains("yakin")) {
          tombol.classList.add("yakin");
          tombol.textContent = "Yakin?";
          clearTimeout(timerYakinHapus);
          timerYakinHapus = setTimeout(renderDaftarKategori, 3000);
          return;
        }
        clearTimeout(timerYakinHapus);
        await hapusKategori(kat);
      }
    } catch (err) {
      console.error("Gagal memproses kategori:", err);
      setPesanKategori(
        "Gagal menyimpan. Pastikan aturan Firestore (firestore.rules) sudah di-deploy.",
      );
    }
  });

  formKategori.addEventListener("submit", async function (e) {
    e.preventDefault();
    setPesanKategori("");

    const nama = inputNamaKategori.value.trim().replace(/\s+/g, " ");
    if (!nama) {
      setPesanKategori("Nama kategori wajib diisi.");
      return;
    }
    const kembar = daftarKategori.some(
      (k) =>
        k.id !== idKategoriDiedit &&
        k.nama.toLowerCase() === nama.toLowerCase(),
    );
    if (kembar) {
      setPesanKategori('Kategori "' + nama + '" sudah ada.');
      return;
    }

    btnSimpanKategori.disabled = true;
    try {
      if (idKategoriDiedit) {
        const lama = daftarKategori.find((k) => k.id === idKategoriDiedit);
        if (!lama) return;
        const batch = writeBatch(db);
        batch.update(doc(db, NAMA_KOLEKSI_KATEGORI, lama.id), {
          nama: nama,
          ikon: ikonTerpilih,
        });
        // ganti nama -> semua menu di kategori itu ikut pindah ke nama baru
        // (batch Firestore maks. 500 operasi; sisanya di batch berikutnya)
        if (nama !== lama.nama) {
          const idMenu = semuaMenu
            .filter((m) => m.kategori === lama.nama)
            .map((m) => m.id);
          if (idMenu.length <= 450) {
            idMenu.forEach((id) =>
              batch.update(doc(db, NAMA_KOLEKSI, id), { kategori: nama }),
            );
          } else {
            for (let i = 0; i < idMenu.length; i += 450) {
              const b2 = writeBatch(db);
              idMenu
                .slice(i, i + 450)
                .forEach((id) =>
                  b2.update(doc(db, NAMA_KOLEKSI, id), { kategori: nama }),
                );
              await b2.commit();
            }
          }
        }
        await batch.commit();
        keModeTambah();
      } else {
        const urutanBaru =
          daftarKategori.reduce((maks, k) => Math.max(maks, k.urutan), 0) + 1;
        const id = "kat_" + Date.now().toString(36);
        await setDoc(doc(db, NAMA_KOLEKSI_KATEGORI, id), {
          nama: nama,
          ikon: ikonTerpilih,
          urutan: urutanBaru,
        });
        keModeTambah();
      }
    } catch (err) {
      console.error("Gagal menyimpan kategori:", err);
      setPesanKategori(
        "Gagal menyimpan. Pastikan aturan Firestore (firestore.rules) sudah di-deploy.",
      );
    } finally {
      btnSimpanKategori.disabled = false;
    }
  });

  // ------------------------------------------------------------
  // 6. Form tambah / edit
  // ------------------------------------------------------------
  function resetForm() {
    formMenu.reset();
    inputMenuId.value = "";
    gambarUrlTerpilih = "";
    previewGambar.style.backgroundImage = "";
    previewGambar.innerHTML =
      '<i class="fa-solid fa-image"></i><span>Belum ada gambar</span>';
    progresUpload.textContent = "";
    pesanErrorForm.textContent = "";
    inputStatus.value = "ready";
    inputSuhu.value = "Panas";
    delete inputHarga.dataset.simpanan;
    delete inputHargaDingin.dataset.simpanan;
    aturInputHarga();
    // kategori awal = kategori yang sedang difilter (kalau ada), kalau tidak
    // kategori pertama di daftar
    const awal =
      kategoriFilterAktif !== "Semua"
        ? kategoriFilterAktif
        : daftarKategori.length
          ? daftarKategori[0].nama
          : "";
    pastikanOpsiKategori(awal);
    inputKategori.value = awal;
    inputKategori.disabled = false;
    hitungKarakterDeskripsi();
  }

  // Penghitung karakter deskripsi
  const hitungDeskripsi = document.getElementById("hitungDeskripsi");
  function hitungKarakterDeskripsi() {
    hitungDeskripsi.textContent =
      inputDeskripsi.value.length + " / " + inputDeskripsi.maxLength;
  }
  inputDeskripsi.addEventListener("input", hitungKarakterDeskripsi);

  // kunciKategori = true -> dibuka dari tombol "Tambah Menu <kategori>",
  // jadi kategorinya dikunci ke kategori itu saja.
  function bukaFormTambah(kunciKategori) {
    resetForm();
    if (kunciKategori === true && kategoriFilterAktif !== "Semua") {
      judulModalForm.textContent = "Tambah Menu " + kategoriFilterAktif;
      inputKategori.disabled = true;
    } else {
      judulModalForm.textContent = "Tambah Menu";
    }
    modalFormOverlay.classList.add("show");
  }

  function bukaFormEdit(item) {
    resetForm();
    judulModalForm.textContent = "Edit Menu";
    inputMenuId.value = item.id;
    inputNama.value = item.nama;
    pastikanOpsiKategori(item.kategori);
    inputKategori.value = item.kategori;
    const tersedia = suhuTersedia(item);
    inputSuhu.value = tersedia.length === 2 ? "Panas & Dingin" : tersedia[0];
    // aktifkan dulu sesuai suhu, baru isi nilainya
    aturInputHarga();
    if (tersedia.includes("Panas") && item.harga) {
      inputHarga.value = formatRibuan(item.harga);
    }
    if (tersedia.includes("Dingin")) {
      const dingin = item.hargaDingin || item.harga;
      inputHargaDingin.value = dingin ? formatRibuan(dingin) : "";
    }
    inputStok.value = item.stok;
    inputRating.value = item.rating != null ? item.rating : "";
    inputStatus.value = item.status;
    inputDeskripsi.value = item.deskripsi;
    hitungKarakterDeskripsi();
    inputUrutan.value = item.urutan || 0;

    gambarUrlTerpilih = item.gambar || "";
    if (gambarUrlTerpilih) {
      previewGambar.style.backgroundImage = `url("${gambarUrlTerpilih}")`;
      previewGambar.innerHTML = "";
    }

    modalFormOverlay.classList.add("show");
  }

  function tutupForm() {
    modalFormOverlay.classList.remove("show");
  }

  btnBukaFormTambah.addEventListener("click", function () {
    bukaFormTambah(false);
  });
  btnTambahDiKategori.addEventListener("click", function () {
    bukaFormTambah(true);
  });
  btnTutupForm.addEventListener("click", tutupForm);
  modalFormOverlay.addEventListener("click", function (e) {
    if (e.target === modalFormOverlay) tutupForm();
  });

  // ------------------------------------------------------------
  // 7. Upload gambar ke Cloudinary (unsigned upload)
  // ------------------------------------------------------------
  inputGambar.addEventListener("change", async function () {
    const file = inputGambar.files[0];
    if (!file) return;

    if (
      CLOUDINARY_CLOUD_NAME.startsWith("GANTI_") ||
      CLOUDINARY_UPLOAD_PRESET.startsWith("GANTI_")
    ) {
      pesanErrorForm.textContent =
        "Cloudinary belum dikonfigurasi. Isi CLOUDINARY_CLOUD_NAME & CLOUDINARY_UPLOAD_PRESET di admin/js/menu-admin.js dulu ya.";
      inputGambar.value = "";
      return;
    }

    // Preview lokal dulu sambil upload berjalan
    const previewLokal = URL.createObjectURL(file);
    previewGambar.style.backgroundImage = `url("${previewLokal}")`;
    previewGambar.innerHTML = "";

    progresUpload.textContent = "Mengunggah gambar...";
    pesanErrorForm.textContent = "";

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);

      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
        { method: "POST", body: formData },
      );

      if (!res.ok) throw new Error("Upload gagal, status: " + res.status);

      const hasil = await res.json();
      gambarUrlTerpilih = hasil.secure_url;
      progresUpload.textContent = "Gambar berhasil diunggah ✅";
    } catch (err) {
      console.error("Gagal upload ke Cloudinary:", err);
      progresUpload.textContent = "";
      pesanErrorForm.textContent =
        "Gagal mengunggah gambar. Coba lagi atau cek koneksi.";
      gambarUrlTerpilih = "";
    }
  });

  // ------------------------------------------------------------
  // 7b. Buat ID rapi (menu_01, menu_02, dst) pakai Counter/MENU
  //     Polanya sama seperti Counter/USER di js/welcome.js —
  //     pakai transaction supaya aman kalau 2 admin nambah menu
  //     di waktu bersamaan (nggak akan tabrakan dapet ID sama).
  // ------------------------------------------------------------
  async function tambahMenuBaru(dataMenu) {
    const counterRef = doc(db, "Counter", "MENU");

    const idMenuBaru = await runTransaction(db, async (transaction) => {
      const counterSnap = await transaction.get(counterRef);
      const lastNumber = counterSnap.exists()
        ? counterSnap.data().lastNumber
        : 0;
      const nextNumber = lastNumber + 1;
      const nextMenuId = PREFIX_ID_MENU + String(nextNumber).padStart(2, "0");

      const menuRef = doc(db, NAMA_KOLEKSI, nextMenuId);
      transaction.set(menuRef, dataMenu);

      // merge: true -> otomatis bikin dokumen Counter/MENU kalau
      // ini pertama kalinya (dokumennya belum ada sama sekali)
      transaction.set(counterRef, { lastNumber: nextNumber }, { merge: true });

      return nextMenuId;
    });

    return idMenuBaru;
  }

  // ------------------------------------------------------------
  // 8. Submit form -> simpan ke Firestore (tambahMenuBaru / updateDoc)
  // ------------------------------------------------------------
  formMenu.addEventListener("submit", async function (e) {
    e.preventDefault();
    pesanErrorForm.textContent = "";

    const nama = inputNama.value.trim();
    const pakaiPanas = !inputHarga.disabled;
    const pakaiDingin = !inputHargaDingin.disabled;
    const hargaPanas = pakaiPanas ? angkaDari(inputHarga.value) : 0;
    const hargaDingin = pakaiDingin ? angkaDari(inputHargaDingin.value) : 0;

    if (!nama) {
      pesanErrorForm.textContent = "Nama menu wajib diisi.";
      return;
    }
    if (pakaiPanas && !hargaPanas) {
      pesanErrorForm.textContent = "Harga Panas wajib diisi.";
      return;
    }
    if (pakaiDingin && !hargaDingin) {
      pesanErrorForm.textContent = "Harga Dingin wajib diisi.";
      return;
    }

    const dataMenu = {
      nama,
      kategori: inputKategori.value,
      suhu: inputSuhu.value,
      // menu khusus Dingin: `harga` ikut diisi harga Dingin supaya
      // bagian lain yang membaca `harga` tidak mendapat Rp 0
      harga: hargaPanas || hargaDingin,
      hargaDingin, // 0 = tidak dijual dingin
      stok: Number(inputStok.value) || 0,
      rating: inputRating.value ? Number(inputRating.value) : null,
      status: inputStatus.value,
      deskripsi: inputDeskripsi.value.trim(),
      gambar: gambarUrlTerpilih,
      urutan: Number(inputUrutan.value) || 0,
      updatedAt: serverTimestamp(),
    };

    btnSimpanMenu.disabled = true;
    const teksAsli = btnSimpanMenu.innerHTML;
    btnSimpanMenu.innerHTML =
      '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

    try {
      const idMenu = inputMenuId.value;
      if (idMenu) {
        // Edit menu yang sudah ada
        await updateDoc(doc(db, NAMA_KOLEKSI, idMenu), dataMenu);
      } else {
        // Tambah menu baru dengan ID rapi: menu_01, menu_02, dst
        dataMenu.createdAt = serverTimestamp();
        await tambahMenuBaru(dataMenu);
      }
      tutupForm();
    } catch (err) {
      console.error("Gagal menyimpan menu:", err);
      pesanErrorForm.textContent =
        "Gagal menyimpan ke Firestore. Coba lagi ya.";
    } finally {
      btnSimpanMenu.disabled = false;
      btnSimpanMenu.innerHTML = teksAsli;
    }
  });

  // ------------------------------------------------------------
  // 9. Hapus menu
  // ------------------------------------------------------------
  let idMenuAkanDihapus = "";

  function bukaKonfirmasiHapus(item) {
    idMenuAkanDihapus = item.id;
    konfirmasiNamaMenu.textContent = `"${item.nama}" akan langsung hilang dari menu.html.`;
    modalHapusOverlay.classList.add("show");
  }

  function tutupKonfirmasiHapus() {
    modalHapusOverlay.classList.remove("show");
    idMenuAkanDihapus = "";
  }

  btnBatalHapus.addEventListener("click", tutupKonfirmasiHapus);
  modalHapusOverlay.addEventListener("click", function (e) {
    if (e.target === modalHapusOverlay) tutupKonfirmasiHapus();
  });

  btnKonfirmasiHapus.addEventListener("click", async function () {
    if (!idMenuAkanDihapus) return;
    btnKonfirmasiHapus.disabled = true;
    try {
      await deleteDoc(doc(db, NAMA_KOLEKSI, idMenuAkanDihapus));
      tutupKonfirmasiHapus();
    } catch (err) {
      console.error("Gagal menghapus menu:", err);
      alert("Gagal menghapus menu. Coba lagi ya.");
    } finally {
      btnKonfirmasiHapus.disabled = false;
    }
  });
});
