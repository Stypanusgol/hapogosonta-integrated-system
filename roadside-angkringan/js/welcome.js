import { db } from "./firebase-config.js";
import {
  doc,
  getDoc,
  runTransaction,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  REGEX_KODE,
  KUNCI_TRACKING,
  KUNCI_KODE,
  normalisasiKode,
  simpanKodeLokal,
  bersihkanJejakJikaOrangLain,
} from "./kode-pelanggan.js";

document.addEventListener("DOMContentLoaded", function () {
  const form = document.getElementById("formNama");
  const inputNama = document.getElementById("inputNama");
  const inputMeja = document.getElementById("inputMeja");
  const namaWrap = inputNama.closest(".input-wrap");
  const mejaWrap = inputMeja.closest(".input-wrap");
  const pesanErrorNama = document.getElementById("pesanError");
  const pesanErrorMeja = document.getElementById("pesanErrorMeja");
  const btnMulai = form.querySelector(".btn-mulai");

  // Pop up generik (pakai gaya .modal-overlay yang sudah ada).
  // dismissable=false -> hanya bisa ditutup lewat tombolnya (dipakai
  // untuk pengingat pembayaran supaya pasti terbaca).
  function bukaPopup(judul, pesan, labelTombol, onTutup, dismissable) {
    const existing = document.querySelector(".modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML =
      '<div class="modal-popup">' +
      '<div class="modal-icon"><i class="fa-solid fa-mug-hot"></i></div>' +
      '<p class="modal-title">' +
      judul +
      "</p>" +
      '<p class="modal-text">' +
      pesan +
      "</p>" +
      '<button type="button" class="modal-btn-close">' +
      labelTombol +
      "</button>" +
      "</div>";

    document.body.appendChild(overlay);
    requestAnimationFrame(function () {
      overlay.classList.add("show");
    });

    function tutupPopup() {
      overlay.classList.remove("show");
      setTimeout(function () {
        overlay.remove();
      }, 250);
      if (typeof onTutup === "function") onTutup();
    }

    overlay
      .querySelector(".modal-btn-close")
      .addEventListener("click", tutupPopup);
    if (dismissable) {
      overlay.addEventListener("click", function (e) {
        if (e.target === overlay) tutupPopup();
      });
    }
  }

  // Pop up peringatan form belum lengkap
  function tampilkanPopup(pesan) {
    bukaPopup("Eits, belum lengkap!", pesan, "Oke, siap!", null, true);
  }

  // Pop up pengingat pembayaran, muncul setelah nama & meja terisi
  // dan sebelum pembeli masuk ke menu.
  function tampilkanPengingatBayar(onLanjut) {
    bukaPopup(
      "Info Penting Sebelum Pesan 💳",
      "Pesanan kamu diproses dan diantar ke meja setelah kamu menyelesaikan pembayaran (Cash atau QRIS). Jadi setelah memilih menu, selesaikan pembayarannya ya 🙏",
      "Oke, Mengerti",
      onLanjut,
      false,
    );
  }

  // Hilangkan status error saat user mulai mengetik lagi
  function pasangResetError(input, wrap, pesanError) {
    input.addEventListener("input", function () {
      wrap.classList.remove("error");
      pesanError.classList.remove("show");
    });
  }
  pasangResetError(inputNama, namaWrap, pesanErrorNama);
  pasangResetError(inputMeja, mejaWrap, pesanErrorMeja);

  // Ambil lastNumber di Counter/USER, naikkan 1, lalu buat dokumen
  // baru di Masuk_User dengan ID format USER001, USER002, dst.
  // Pakai transaction supaya aman kalau ada 2 submit barengan
  // (nggak akan tabrakan dapet nomor yang sama).
  async function simpanSesiPengunjung(nama, meja) {
    const counterRef = doc(db, "Counter", "USER");

    const userId = await runTransaction(db, async (transaction) => {
      const counterSnap = await transaction.get(counterRef);
      const lastNumber = counterSnap.exists()
        ? counterSnap.data().lastNumber
        : 0;
      const nextNumber = lastNumber + 1;
      const nextUserId = "USER" + String(nextNumber).padStart(3, "0");

      const userRef = doc(db, "Masuk_User", nextUserId);
      transaction.set(userRef, {
        Nama: nama,
        Nomor_Meja: Number(meja) || 0,
        Waktu_Masuk: Timestamp.now(),
      });

      transaction.update(counterRef, { lastNumber: nextNumber });

      return nextUserId;
    });

    return userId;
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();

    const namaKosong = inputNama.value.trim() === "";
    const mejaKosong = inputMeja.value.trim() === "";

    namaWrap.classList.toggle("error", namaKosong);
    pesanErrorNama.classList.toggle("show", namaKosong);

    mejaWrap.classList.toggle("error", mejaKosong);
    pesanErrorMeja.classList.toggle("show", mejaKosong);

    if (namaKosong && mejaKosong) {
      tampilkanPopup(
        "Nama dan nomor meja kamu masih kosong nih. Isi dulu ya biar barista bisa antar pesanan ke tempat kamu ☕",
      );
      return;
    }
    if (namaKosong) {
      tampilkanPopup(
        "Nama kamu belum diisi nih, biar barista bisa manggil kamu 😉",
      );
      inputNama.focus();
      return;
    }
    if (mejaKosong) {
      tampilkanPopup(
        "Nomor meja belum diisi nih, biar pesanan sampai ke meja kamu 😉",
      );
      inputMeja.focus();
      return;
    }

    const nama = inputNama.value.trim();
    const meja = inputMeja.value.trim();

    // Pengingat pembayaran dulu; sesi baru disimpan setelah pembeli
    // menekan "Oke, Mengerti".
    tampilkanPengingatBayar(function () {
      lanjutMasukMenu(nama, meja);
    });
  });

  async function lanjutMasukMenu(nama, meja) {
    // kunci tombol biar nggak diklik dobel selagi nunggu Firestore
    btnMulai.disabled = true;
    btnMulai.style.opacity = "0.7";

    try {
      // simpan sesi pengunjung: auto-increment ID lewat Counter/USER,
      // dokumen baru masuk ke collection Masuk_User
      const userId = await simpanSesiPengunjung(nama, meja);

      // Perangkat bisa dipakai bergantian: kalau ini orang lain,
      // buang badge/kode/keranjang milik pelanggan sebelumnya.
      bersihkanJejakJikaOrangLain(nama, meja);

      // simpan juga di sessionStorage: dipakai halaman menu & keranjang
      sessionStorage.setItem("roadside_nama", nama);
      sessionStorage.setItem("roadside_meja", meja);
      sessionStorage.setItem("roadside_user_id", userId);

      window.location.href = "menu.html";
    } catch (err) {
      console.error("Gagal menyimpan sesi ke Firestore:", err);
      btnMulai.disabled = false;
      btnMulai.style.opacity = "1";
      tampilkanPopup(
        "Waduh, koneksi ke server lagi bermasalah. Coba tekan Mulai Ngopi sekali lagi ya 🙏",
      );
    }
  }

  // ============================================================
  // "Sudah pesan? Cek pesananmu" — buka lagi pesanan lewat kode
  // pelanggan (contoh HAPOG-GR12-K7Q4) tanpa isi nama & meja lagi.
  // ============================================================
  document
    .getElementById("btnCekPesanan")
    .addEventListener("click", bukaPopupCekPesanan);

  function bukaPopupCekPesanan() {
    const existing = document.querySelector(".modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML =
      '<div class="modal-popup" role="dialog" aria-labelledby="judulCekKode">' +
      '<div class="modal-icon"><i class="fa-solid fa-receipt"></i></div>' +
      '<p class="modal-title" id="judulCekKode">Cek Pesananmu</p>' +
      '<p class="modal-text">Masukkan kode pelanggan yang muncul setelah kamu bayar (contoh: HAPOG-GR12-K7Q4).</p>' +
      '<div class="input-wrap">' +
      '<i class="fa-solid fa-key icon-user"></i>' +
      '<input type="text" id="inputKode" class="input-kode" placeholder="HAPOG-XXXX-XXXX" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" />' +
      "</div>" +
      '<p class="pesan-error" id="pesanErrorKode"></p>' +
      '<button type="button" class="modal-btn-close" id="btnCekKode">Cek Pesanan</button>' +
      '<button type="button" class="modal-btn-batal" id="btnBatalKode">Batal</button>' +
      "</div>";

    document.body.appendChild(overlay);
    requestAnimationFrame(function () {
      overlay.classList.add("show");
    });

    const inputKode = overlay.querySelector("#inputKode");
    const wrapKode = inputKode.closest(".input-wrap");
    const pesanErrorKode = overlay.querySelector("#pesanErrorKode");
    const btnCek = overlay.querySelector("#btnCekKode");

    // Sengaja TIDAK diisi otomatis: perangkat bisa dipakai bergantian,
    // jadi kode pelanggan sebelumnya jangan sampai kelihatan orang lain.
    setTimeout(function () {
      inputKode.focus();
    }, 250);

    function tutup() {
      overlay.classList.remove("show");
      setTimeout(function () {
        overlay.remove();
      }, 250);
    }

    function tampilkanError(pesan) {
      wrapKode.classList.add("error");
      pesanErrorKode.textContent = pesan;
      pesanErrorKode.classList.add("show");
    }

    inputKode.addEventListener("input", function () {
      wrapKode.classList.remove("error");
      pesanErrorKode.classList.remove("show");
    });
    inputKode.addEventListener("keydown", function (e) {
      if (e.key === "Enter") cekKode();
    });
    overlay.querySelector("#btnBatalKode").addEventListener("click", tutup);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) tutup();
    });
    btnCek.addEventListener("click", cekKode);

    async function cekKode() {
      if (inputKode.value.trim() === "") {
        tampilkanError("Kodenya diisi dulu ya 😉");
        return;
      }
      const kode = normalisasiKode(inputKode.value);
      if (!REGEX_KODE.test(kode)) {
        tampilkanError("Format kodenya belum pas. Contoh: HAPOG-GR12-K7Q4");
        return;
      }

      btnCek.disabled = true;
      btnCek.textContent = "Mencari...";
      try {
        const snap = await getDoc(doc(db, "KodePelanggan", kode));
        const data = snap.exists() ? snap.data() : null;
        const daftar = data && Array.isArray(data.pesanan) ? data.pesanan : [];
        if (daftar.length === 0) {
          tampilkanError(
            "Kode tidak ditemukan. Cek lagi ketikannya, atau tanya kasir ya.",
          );
          return;
        }

        // Pulihkan sesi: pelanggan bisa lihat pesanan & pesan lagi
        // tanpa isi nama/meja, dan kodenya tetap sama. Jejak orang
        // sebelumnya di perangkat ini dibuang dulu.
        localStorage.removeItem(KUNCI_KODE);
        sessionStorage.removeItem("roadside_keranjang");
        sessionStorage.removeItem("roadside_struk_data");
        simpanKodeLokal(kode, data.nama || "", data.meja || "");
        sessionStorage.setItem("roadside_nama", data.nama || "Roadies");
        sessionStorage.setItem("roadside_meja", data.meja || "-");
        sessionStorage.setItem("roadside_user_id", data.userId || kode);

        const idTerakhir = daftar[daftar.length - 1];
        localStorage.setItem(
          KUNCI_TRACKING,
          JSON.stringify({ firestoreId: idTerakhir }),
        );
        window.location.href =
          "order.html?id=" + encodeURIComponent(idTerakhir);
      } catch (err) {
        console.error("welcome: gagal mengecek kode:", err);
        tampilkanError("Koneksi lagi bermasalah. Coba lagi sebentar ya 🙏");
      } finally {
        btnCek.disabled = false;
        btnCek.textContent = "Cek Pesanan";
      }
    }
  }
});
