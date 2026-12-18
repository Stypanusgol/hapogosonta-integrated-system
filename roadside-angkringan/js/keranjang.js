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
  const btnBack = document.getElementById("btnBack");
  const topbarBadge = document.getElementById("topbarBadge");
  const keranjangList = document.getElementById("keranjangList");
  const keranjangKosong = document.getElementById("keranjangKosong");
  const btnKeMenu = document.getElementById("btnKeMenu");
  const keranjangFooter = document.getElementById("keranjangFooter");

  const checkSemua = document.getElementById("checkSemua");
  const jumlahDipilih = document.getElementById("jumlahDipilih");
  const subtotalNilai = document.getElementById("subtotalNilai");
  const totalNilai = document.getElementById("totalNilai");
  const btnPesanSekarang = document.getElementById("btnPesanSekarang");

  const MAX_QTY_ITEM = 99;
  // Lebar area tombol hapus yang kebuka waktu item digeser ke kiri
  const LEBAR_HAPUS = 84;

  // id-id item yang lagi dicentang buat dipesan sekarang.
  // Default: semua item yang ada di keranjang otomatis kecentang.
  let dipilihSet = new Set();

  // ------------------------------------------------------------
  // 1. Helper keranjang (sessionStorage)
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

  function formatRupiah(angka) {
    return "Rp " + Number(angka).toLocaleString("id-ID");
  }

  // ------------------------------------------------------------
  // 2. Toast kecil buat validasi ringan
  // ------------------------------------------------------------
  let toastTimeout = null;
  function tampilkanToast(pesan) {
    let toast = document.querySelector(".toast-kecil");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "toast-kecil";
      document.body.appendChild(toast);
    }
    toast.textContent = pesan;
    toast.classList.add("show");

    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(function () {
      toast.classList.remove("show");
    }, 2200);
  }

  // ------------------------------------------------------------
  // 3. Tutup semua item yang lagi kegeser (swipe kebuka)
  // ------------------------------------------------------------
  function tutupSemuaSwipe(kecuali) {
    keranjangList
      .querySelectorAll(".keranjang-item-konten")
      .forEach(function (konten) {
        if (konten === kecuali) return;
        konten.classList.add("geser-transisi");
        konten.style.transform = "translateX(0px)";
        konten.dataset.translate = "0";
      });
  }

  // ------------------------------------------------------------
  // 4. Render satu kartu item keranjang
  // ------------------------------------------------------------
  function buatKartuItem(item) {
    const wrap = document.createElement("div");
    wrap.className = "keranjang-item";
    wrap.dataset.id = item.id;

    const dingin = item.suhu === "Dingin";

    wrap.innerHTML =
      '<div class="keranjang-item-swipe-bg">' +
      '<button type="button" class="btn-hapus-item" data-aksi="hapus" aria-label="Hapus ' +
      item.nama +
      '"><i class="fa-solid fa-trash"></i></button>' +
      "</div>" +
      '<div class="keranjang-item-konten geser-transisi" data-drag="konten">' +
      '<label class="item-check">' +
      '<input type="checkbox" class="item-check-input" data-aksi="pilih" ' +
      (dipilihSet.has(item.id) ? "checked" : "") +
      " />" +
      '<span class="item-check-kotak"><i class="fa-solid fa-check"></i></span>' +
      "</label>" +
      '<div class="item-img' +
      (item.gambar && item.gambar.trim() !== "" ? "" : " no-image") +
      '" style="' +
      (item.gambar && item.gambar.trim() !== ""
        ? "background-image:url(&quot;" + item.gambar + "&quot;)"
        : "") +
      '"></div>' +
      '<div class="item-info">' +
      '<div class="item-info-top">' +
      '<p class="item-nama">' +
      item.nama +
      "</p>" +
      '<span class="item-suhu-badge' +
      (dingin ? " dingin" : "") +
      '"><i class="fa-solid ' +
      (dingin ? "fa-snowflake" : "fa-mug-hot") +
      '"></i> ' +
      (dingin ? "Ice" : "Hot") +
      "</span>" +
      "</div>" +
      (item.catatan && item.catatan.trim() !== ""
        ? '<p class="item-catatan"><i class="fa-solid fa-note-sticky"></i> <span>' +
          item.catatan +
          "</span></p>"
        : '<p class="item-catatan item-catatan-kosong"><i class="fa-solid fa-note-sticky"></i> <span>Tidak ada catatan</span></p>') +
      '<div class="item-bottom-row">' +
      '<span class="item-harga">' +
      formatRupiah(item.harga * item.qty) +
      "</span>" +
      '<div class="item-stepper">' +
      '<button type="button" class="item-stepper-btn" data-aksi="kurang" aria-label="Kurangi jumlah">' +
      '<i class="fa-solid fa-minus"></i></button>' +
      '<span class="item-stepper-value">' +
      item.qty +
      "</span>" +
      '<button type="button" class="item-stepper-btn" data-aksi="tambah" aria-label="Tambah jumlah">' +
      '<i class="fa-solid fa-plus"></i></button>' +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>";

    const btnKurang = wrap.querySelector('[data-aksi="kurang"]');
    btnKurang.disabled = item.qty <= 1;

    const btnTambah = wrap.querySelector('[data-aksi="tambah"]');
    btnTambah.disabled = item.qty >= MAX_QTY_ITEM;

    return wrap;
  }

  // ------------------------------------------------------------
  // 5. Render seluruh list + footer ringkasan
  // ------------------------------------------------------------
  function renderKeranjang() {
    const keranjang = ambilKeranjang();

    // buang id yang udah nggak ada lagi dari set pilihan
    const idValid = new Set(
      keranjang.map(function (i) {
        return i.id;
      }),
    );
    dipilihSet.forEach(function (id) {
      if (!idValid.has(id)) dipilihSet.delete(id);
    });

    const totalQty = keranjang.reduce(function (t, i) {
      return t + i.qty;
    }, 0);
    topbarBadge.textContent = totalQty;

    const kosong = keranjang.length === 0;
    keranjangKosong.classList.toggle("show", kosong);
    keranjangFooter.classList.toggle("show", !kosong);
    keranjangList.style.display = kosong ? "none" : "flex";

    keranjangList.innerHTML = "";
    keranjang.forEach(function (item) {
      keranjangList.appendChild(buatKartuItem(item));
    });

    perbaruiRingkasan(keranjang);
  }

  // ------------------------------------------------------------
  // 6. Ringkasan pembayaran (subtotal, total, checkbox semua)
  // ------------------------------------------------------------
  function perbaruiRingkasan(keranjangParam) {
    const keranjang = keranjangParam || ambilKeranjang();

    const terpilih = keranjang.filter(function (i) {
      return dipilihSet.has(i.id);
    });

    const subtotal = terpilih.reduce(function (t, i) {
      return t + i.harga * i.qty;
    }, 0);

    // Untuk sekarang Total = Subtotal (belum ada biaya layanan/ongkir).
    // Dipisah dari awal biar gampang nambah biaya tambahan nanti.
    const total = subtotal;

    subtotalNilai.textContent = formatRupiah(subtotal);
    totalNilai.textContent = formatRupiah(total);
    jumlahDipilih.textContent = "(" + terpilih.length + ")";

    checkSemua.checked =
      keranjang.length > 0 && terpilih.length === keranjang.length;

    btnPesanSekarang.disabled = terpilih.length === 0;
  }

  // ------------------------------------------------------------
  // 7. Event: checkbox pilih semua
  // ------------------------------------------------------------
  checkSemua.addEventListener("change", function () {
    const keranjang = ambilKeranjang();
    if (checkSemua.checked) {
      keranjang.forEach(function (i) {
        dipilihSet.add(i.id);
      });
    } else {
      dipilihSet.clear();
    }

    keranjangList
      .querySelectorAll('[data-aksi="pilih"]')
      .forEach(function (cb) {
        cb.checked = checkSemua.checked;
      });

    perbaruiRingkasan(keranjang);
  });

  // ------------------------------------------------------------
  // 8. Event delegasi di dalam list: pilih item, +/-, hapus
  // ------------------------------------------------------------
  keranjangList.addEventListener("click", function (e) {
    const btnHapus = e.target.closest('[data-aksi="hapus"]');
    if (btnHapus) {
      const kartu = btnHapus.closest(".keranjang-item");
      hapusItem(kartu.dataset.id);
      return;
    }

    const btnKurang = e.target.closest('[data-aksi="kurang"]');
    if (btnKurang) {
      const kartu = btnKurang.closest(".keranjang-item");
      ubahJumlahItem(kartu.dataset.id, -1);
      return;
    }

    const btnTambah = e.target.closest('[data-aksi="tambah"]');
    if (btnTambah) {
      const kartu = btnTambah.closest(".keranjang-item");
      ubahJumlahItem(kartu.dataset.id, 1);
      return;
    }
  });

  keranjangList.addEventListener("change", function (e) {
    const checkbox = e.target.closest('[data-aksi="pilih"]');
    if (!checkbox) return;

    const kartu = checkbox.closest(".keranjang-item");
    const id = kartu.dataset.id;

    if (checkbox.checked) {
      dipilihSet.add(id);
    } else {
      dipilihSet.delete(id);
    }

    perbaruiRingkasan();
  });

  function hapusItem(id) {
    const keranjang = ambilKeranjang().filter(function (i) {
      return i.id !== id;
    });
    dipilihSet.delete(id);
    simpanKeranjang(keranjang);
    renderKeranjang();
  }

  function ubahJumlahItem(id, delta) {
    const keranjang = ambilKeranjang();
    const item = keranjang.find(function (i) {
      return i.id === id;
    });
    if (!item) return;

    const jumlahBaru = item.qty + delta;
    if (jumlahBaru < 1 || jumlahBaru > MAX_QTY_ITEM) return;

    item.qty = jumlahBaru;
    simpanKeranjang(keranjang);
    renderKeranjang();
  }

  // ------------------------------------------------------------
  // 9. Swipe ke kiri buat munculin tombol hapus
  //    Pakai Pointer Events supaya jalan di mouse & touch.
  // ------------------------------------------------------------
  let dragState = null;

  keranjangList.addEventListener("pointerdown", function (e) {
    // Jangan mulai drag kalau nyentuh checkbox/tombol/stepper
    if (e.target.closest("button, input, label")) return;

    const konten = e.target.closest(".keranjang-item-konten");
    if (!konten) return;

    tutupSemuaSwipe(konten);

    dragState = {
      konten: konten,
      startX: e.clientX,
      startTranslate: parseFloat(konten.dataset.translate || "0"),
      pointerId: e.pointerId,
    };
    konten.classList.remove("geser-transisi");
    konten.setPointerCapture(e.pointerId);
  });

  keranjangList.addEventListener("pointermove", function (e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;

    const deltaX = e.clientX - dragState.startX;
    let translate = dragState.startTranslate + deltaX;
    translate = Math.max(-LEBAR_HAPUS, Math.min(0, translate));

    dragState.konten.style.transform = "translateX(" + translate + "px)";
    dragState.konten.dataset.translate = String(translate);
  });

  function selesaiDrag(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;

    const konten = dragState.konten;
    const translateSekarang = parseFloat(konten.dataset.translate || "0");

    konten.classList.add("geser-transisi");
    const bukaPenuh = translateSekarang < -LEBAR_HAPUS / 2;
    const translateAkhir = bukaPenuh ? -LEBAR_HAPUS : 0;

    konten.style.transform = "translateX(" + translateAkhir + "px)";
    konten.dataset.translate = String(translateAkhir);

    dragState = null;
  }

  keranjangList.addEventListener("pointerup", selesaiDrag);
  keranjangList.addEventListener("pointercancel", selesaiDrag);

  // Klik di luar item (misal di area kosong) nutup swipe yang kebuka
  document.addEventListener("pointerdown", function (e) {
    if (!e.target.closest(".keranjang-item")) {
      tutupSemuaSwipe(null);
    }
  });

  // ------------------------------------------------------------
  // 10. Event: tombol kembali & tombol ke menu (keranjang kosong)
  // ------------------------------------------------------------
  btnBack.addEventListener("click", function () {
    window.location.href = "menu.html";
  });

  if (btnKeMenu) {
    btnKeMenu.addEventListener("click", function () {
      window.location.href = "menu.html";
    });
  }

  // ------------------------------------------------------------
  // 11. Event: Pesan Sekarang — checkout item yang dicentang
  // ------------------------------------------------------------
  btnPesanSekarang.addEventListener("click", function () {
    const keranjang = ambilKeranjang();
    const terpilih = keranjang.filter(function (i) {
      return dipilihSet.has(i.id);
    });

    if (terpilih.length === 0) {
      tampilkanToast("Pilih minimal 1 menu dulu ya ☕");
      return;
    }

    const total = terpilih.reduce(function (t, i) {
      return t + i.harga * i.qty;
    }, 0);

    const dataPesanan = {
      namaPembeli: namaSession,
      meja: mejaSession,
      userId: userIdSession,
      items: terpilih.map(function (i) {
        return {
          id: i.id,
          nama: i.nama,
          harga: i.harga,
          qty: i.qty,
          catatan: i.catatan || "",
          suhu: i.suhu || "Panas",
        };
      }),
      total: total,
      waktu: new Date().toISOString(),
    };

    sessionStorage.setItem("roadside_struk_data", JSON.stringify(dataPesanan));

    // Item yang udah dipesan dikeluarin dari keranjang, sisanya
    // (yang nggak dicentang) tetap ketinggalan buat dipesan nanti.
    const sisaKeranjang = keranjang.filter(function (i) {
      return !dipilihSet.has(i.id);
    });
    simpanKeranjang(sisaKeranjang);

    window.location.href = "struk.html";
  });

  // ------------------------------------------------------------
  // 12. Inisialisasi — default semua item kecentang
  // ------------------------------------------------------------
  ambilKeranjang().forEach(function (item) {
    dipilihSet.add(item.id);
  });
  renderKeranjang();
});
