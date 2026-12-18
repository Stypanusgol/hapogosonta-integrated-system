// riwayat.js
// ============================================================
// Halaman "Riwayat Transaksi" — nampilin pesanan yang statusnya
// udah final (selesai / dibatalkan). Beda sama pesanan.js:
// - nggak realtime (onSnapshot), tapi ambil per-halaman
//   (getDocs + startAfter) biar hemat baca Firestore, soalnya
//   riwayat bisa numpuk banyak dan nggak butuh update detik itu
//   juga.
// - klik baris / tombol Detail -> buka modal detail yang sama persis dipakai di
//   pesanan.html & dashboard.html (lihat detail-pesanan.js).
// ============================================================

import { auth, db } from "./firebase-config.js";
import { initDetailPesanan, bukaDetailPesanan } from "./detail-pesanan.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  Timestamp,
  getDocs,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "login.html";
const NAMA_KOLEKSI = "Pesanan";
const STATUS_RIWAYAT = ["selesai", "dibatalkan"];
const JUMLAH_PER_AMBIL = 50; // dokumen per baca Firestore
const BARIS_PER_HALAMAN = 10;

const LABEL_STATUS = {
  selesai: "Selesai",
  dibatalkan: "Dibatalkan",
};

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
    muatUlang();
  });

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
  const isiRiwayat = document.getElementById("isiRiwayat");
  const statusRiwayat = document.getElementById("statusRiwayat");
  const filterStatus = document.getElementById("filterStatus");
  const inputCari = document.getElementById("cariRiwayat");
  const filterPeriode = document.getElementById("filterPeriode");
  const rentangTanggal = document.getElementById("rentangTanggal");
  const tglDari = document.getElementById("tglDari");
  const tglSampai = document.getElementById("tglSampai");
  const infoRiwayat = document.getElementById("infoRiwayat");
  const paginasi = document.getElementById("paginasiRiwayat");

  // ------------------------------------------------------------
  // 3. Helper
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function escapeHtml(teks) {
    const d = document.createElement("div");
    d.textContent = teks == null ? "" : String(teks);
    return d.innerHTML;
  }

  // ------------------------------------------------------------
  // 4. State
  // ------------------------------------------------------------
  let semuaRiwayat = []; // akumulasi semua dokumen yang udah kebaca
  let dokumenTerakhir = null; // cursor buat startAfter
  let masihAdaLagi = true;
  let sedangMuat = false;
  let gagal = false;
  let generasi = 0; // naik tiap periode ganti, hasil lama diabaikan
  let halaman = 1;
  let filterAktif = "semua";
  let kataKunciCari = "";

  // ------------------------------------------------------------
  // 5. Periode + ambil data dari Firestore
  // ------------------------------------------------------------
  // Batas [dari, sampai) sesuai pilihan periode; null = tanpa batas
  function batasPeriode() {
    const pilih = filterPeriode.value;
    const hari = (geser) => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() + geser);
      return d;
    };
    if (pilih === "hari-ini") return [hari(0), null];
    if (pilih === "kemarin") return [hari(-1), hari(0)];
    if (pilih === "7" || pilih === "30") return [hari(1 - Number(pilih)), null];
    if (pilih === "bulan-ini") {
      const d = hari(0);
      d.setDate(1);
      return [d, null];
    }
    if (pilih === "custom") {
      const dari = tglDari.value ? new Date(tglDari.value + "T00:00") : null;
      let sampai = null;
      if (tglSampai.value) {
        sampai = new Date(tglSampai.value + "T00:00");
        sampai.setDate(sampai.getDate() + 1); // tanggal akhir ikut dihitung
      }
      return [dari, sampai];
    }
    return [null, null];
  }

  function muatUlang() {
    generasi++;
    semuaRiwayat = [];
    dokumenTerakhir = null;
    masihAdaLagi = true;
    sedangMuat = false;
    gagal = false;
    halaman = 1;
    perbarui();
  }

  // Baca Firestore seperlunya: cukup untuk halaman ini. Kalau sedang
  // mencari / memfilter status, baca semua data di periode terpilih
  // supaya tidak ada transaksi yang terlewat.
  async function perbarui() {
    render();
    if (sedangMuat) return;
    const gen = generasi;
    const butuhSemua = () => kataKunciCari || filterAktif !== "semua";
    sedangMuat = true;
    gagal = false;
    try {
      while (
        masihAdaLagi &&
        (butuhSemua() || semuaRiwayat.length <= halaman * BARIS_PER_HALAMAN)
      ) {
        render();
        const [dari, sampai] = batasPeriode();
        const klausa = [
          collection(db, NAMA_KOLEKSI),
          where("status", "in", STATUS_RIWAYAT),
        ];
        if (dari) klausa.push(where("waktu", ">=", Timestamp.fromDate(dari)));
        if (sampai)
          klausa.push(where("waktu", "<", Timestamp.fromDate(sampai)));
        klausa.push(orderBy("waktu", "desc"), limit(JUMLAH_PER_AMBIL));
        if (dokumenTerakhir) klausa.push(startAfter(dokumenTerakhir));

        const snap = await getDocs(query(...klausa));
        if (gen !== generasi) return;

        snap.forEach(function (docSnap) {
          const data = docSnap.data();
          if (!data.waktu) return;
          semuaRiwayat.push({
            id: docSnap.id,
            nomorPesanan: data.nomorPesanan || docSnap.id.slice(0, 6),
            namaPembeli: data.namaPembeli || "-",
            meja: data.meja || "-",
            sumber: data.sumber || "online",
            items: Array.isArray(data.items) ? data.items : [],
            total: Number(data.total) || 0,
            status: data.status || "selesai",
            metodeBayar: data.metodeBayar || null,
            waktu: data.waktu.toDate(),
          });
        });
        if (snap.docs.length) dokumenTerakhir = snap.docs[snap.docs.length - 1];
        masihAdaLagi = snap.docs.length === JUMLAH_PER_AMBIL;
      }
    } catch (err) {
      console.error("riwayat: gagal memuat data:", err);
      if (gen !== generasi) return;
      gagal = true;
    }
    sedangMuat = false;
    render();
  }

  filterPeriode.addEventListener("change", function () {
    rentangTanggal.hidden = filterPeriode.value !== "custom";
    muatUlang();
  });
  tglDari.addEventListener("change", muatUlang);
  tglSampai.addEventListener("change", muatUlang);

  // ------------------------------------------------------------
  // 6. Filter chip + pencarian (client-side, di data yg udah kemuat)
  // ------------------------------------------------------------
  filterStatus.addEventListener("click", function (e) {
    const chip = e.target.closest(".chip-filter");
    if (!chip) return;

    filterStatus
      .querySelectorAll(".chip-filter")
      .forEach((c) => c.classList.remove("aktif"));
    chip.classList.add("aktif");
    filterAktif = chip.dataset.filter;
    halaman = 1;
    perbarui();
  });

  let waktuDebounce = null;
  inputCari.addEventListener("input", function () {
    clearTimeout(waktuDebounce);
    waktuDebounce = setTimeout(function () {
      kataKunciCari = inputCari.value.trim().toLowerCase();
      halaman = 1;
      perbarui();
    }, 200);
  });

  function ambilDataTerfilter() {
    let data =
      filterAktif === "semua"
        ? semuaRiwayat
        : semuaRiwayat.filter((p) => p.status === filterAktif);

    if (kataKunciCari) {
      data = data.filter(
        (p) =>
          p.nomorPesanan.toLowerCase().includes(kataKunciCari) ||
          p.namaPembeli.toLowerCase().includes(kataKunciCari),
      );
    }
    return data;
  }

  // ------------------------------------------------------------
  // 7. Render tabel + pagination
  // ------------------------------------------------------------
  function barisHtml(p) {
    const menu = p.items.map(function (item) {
      return (
        "<div>" +
        escapeHtml(item.nama) +
        (item.suhu ? " <small>• " + escapeHtml(item.suhu) + "</small>" : "") +
        (item.qty > 1 ? " <small>×" + Number(item.qty) + "</small>" : "") +
        "</div>"
      );
    });
    // maksimal 2 baris menu supaya tabel tetap ringkas
    const ringkas =
      menu.length > 2
        ? menu[0] +
          "<div><small>+" +
          (menu.length - 1) +
          " menu lain</small></div>"
        : menu.join("");
    const asal =
      p.sumber === "kasir"
        ? '<span class="tag-asal kasir"><i class="fa-solid fa-cash-register"></i> Kasir</span>'
        : '<span class="tag-asal"><i class="fa-solid fa-chair"></i> Meja ' +
          escapeHtml(p.meja) +
          "</span>";
    const batal = p.status === "dibatalkan";

    return (
      '<tr data-id="' +
      escapeHtml(p.id) +
      '">' +
      '<td class="k-nomor"><i class="fa-solid fa-receipt"></i> ' +
      escapeHtml(p.nomorPesanan) +
      "</td>" +
      '<td class="k-pelanggan">' +
      escapeHtml(p.namaPembeli) +
      " " +
      asal +
      "</td>" +
      '<td class="k-menu">' +
      (ringkas || "-") +
      "</td>" +
      '<td class="k-total">' +
      formatRupiah(p.total) +
      (p.metodeBayar
        ? "<small>" +
          (p.metodeBayar === "qris"
            ? "QRIS"
            : p.metodeBayar === "cash"
              ? "Cash"
              : escapeHtml(p.metodeBayar)) +
          "</small>"
        : "") +
      "</td>" +
      '<td class="k-tanggal">' +
      p.waktu.toLocaleDateString("id-ID", {
        day: "numeric",
        month: "short",
        year: "numeric",
      }) +
      "<small>" +
      p.waktu.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      }) +
      "</small></td>" +
      '<td class="k-status"><span class="badge-status-pesanan ' +
      (batal ? "dibatalkan" : "selesai") +
      '"><i class="fa-solid ' +
      (batal ? "fa-circle-xmark" : "fa-circle-check") +
      '"></i> ' +
      (LABEL_STATUS[p.status] || escapeHtml(p.status)) +
      "</span></td>" +
      '<td class="k-aksi"><button type="button" class="btn-detail"><i class="fa-solid fa-eye"></i> Detail</button></td>' +
      "</tr>"
    );
  }

  function render() {
    const data = ambilDataTerfilter();
    const total = Math.max(1, Math.ceil(data.length / BARIS_PER_HALAMAN));
    if (!sedangMuat && halaman > total) halaman = total;
    const awal = (halaman - 1) * BARIS_PER_HALAMAN;
    const tampil = data.slice(awal, awal + BARIS_PER_HALAMAN);

    isiRiwayat.innerHTML = tampil.map(barisHtml).join("");

    let pesan = "";
    if (gagal) {
      pesan =
        "Gagal memuat riwayat. Cek koneksi / index Firestore, lalu muat ulang halaman.";
    } else if (!tampil.length) {
      pesan = sedangMuat
        ? "Memuat riwayat..."
        : kataKunciCari || filterAktif !== "semua"
          ? "Tidak ada transaksi yang cocok."
          : "Belum ada transaksi di periode ini.";
    }
    statusRiwayat.textContent = pesan;
    statusRiwayat.hidden = !pesan;

    // "+" = masih ada data lebih lama yang belum dibaca
    infoRiwayat.textContent = tampil.length
      ? `Menampilkan ${awal + 1}–${awal + tampil.length} dari ${data.length}${masihAdaLagi ? "+" : ""} transaksi`
      : "";

    const tombol = (isi, tujuan, opsi = "") =>
      `<button type="button" data-halaman="${tujuan}" ${opsi}>${isi}</button>`;
    const nomor = [...new Set([1, halaman - 1, halaman, halaman + 1, total])]
      .filter((n) => n >= 1 && n <= total)
      .sort((a, b) => a - b);
    paginasi.innerHTML = tampil.length
      ? tombol(
          "‹",
          halaman - 1,
          'aria-label="Sebelumnya"' + (halaman <= 1 ? " disabled" : ""),
        ) +
        nomor
          .map(
            (n, i) =>
              (i && n - nomor[i - 1] > 1 ? "<span>…</span>" : "") +
              tombol(
                n,
                n,
                n === halaman ? 'class="aktif" aria-current="page"' : "",
              ),
          )
          .join("") +
        tombol(
          "›",
          halaman + 1,
          'aria-label="Berikutnya"' + (halaman >= total ? " disabled" : ""),
        )
      : "";
  }

  paginasi.addEventListener("click", function (e) {
    const tombol = e.target.closest("button");
    if (!tombol || tombol.disabled) return;
    halaman = Number(tombol.dataset.halaman);
    perbarui();
  });

  // ------------------------------------------------------------
  // 8. Klik baris / tombol Detail -> modal detail
  // ------------------------------------------------------------
  isiRiwayat.addEventListener("click", function (e) {
    const baris = e.target.closest("tr[data-id]");
    if (!baris) return;
    bukaDetailPesanan(baris.dataset.id, cariPesananDariCache(baris.dataset.id));
  });

  function cariPesananDariCache(id) {
    return semuaRiwayat.find((p) => p.id === id) || null;
  }
});
