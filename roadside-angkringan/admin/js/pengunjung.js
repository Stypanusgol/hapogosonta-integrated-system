import { auth, db } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  deleteDoc,
  doc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const HALAMAN_LOGIN = "login.html";
const NAMA_KOLEKSI = "Masuk_User";

document.addEventListener("DOMContentLoaded", function () {
  // ------------------------------------------------------------
  // 0. Auth guard
  // ------------------------------------------------------------
  onAuthStateChanged(auth, function (user) {
    if (!user) window.location.replace(HALAMAN_LOGIN);
  });

  document.getElementById("btnLogout").addEventListener(
    "click",
    async function () {
      await signOut(auth);
      window.location.replace(HALAMAN_LOGIN);
    },
  );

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
  const ringkasanTotal = document.getElementById("ringkasanTotal");
  const ringkasanHariIni = document.getElementById("ringkasanHariIni");
  const ringkasanDitampilkan = document.getElementById(
    "ringkasanDitampilkan",
  );

  const inputSearch = document.getElementById("inputSearch");
  const btnClearSearch = document.getElementById("btnClearSearch");
  const searchWrap = inputSearch.closest(".search-wrap");

  const isiTabelPengunjung = document.getElementById("isiTabelPengunjung");
  const statusPengunjung = document.getElementById("statusPengunjung");

  const modalHapusOverlay = document.getElementById("modalHapusOverlay");
  const konfirmasiNamaPengunjung = document.getElementById(
    "konfirmasiNamaPengunjung",
  );
  const btnBatalHapus = document.getElementById("btnBatalHapus");
  const btnKonfirmasiHapus = document.getElementById("btnKonfirmasiHapus");

  // ------------------------------------------------------------
  // 3. Helper
  // ------------------------------------------------------------
  function mulaiHari(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  }

  function formatWaktu(tanggal) {
    return (
      tanggal.toLocaleDateString("id-ID", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }) +
      " · " +
      tanggal.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      }) +
      " WIB"
    );
  }

  function escapeHtml(teks) {
    const d = document.createElement("div");
    d.textContent = teks;
    return d.innerHTML;
  }

  // ------------------------------------------------------------
  // 4. Simpan data pengunjung terbaru di sini (module scope),
  //    supaya search bisa filter ulang tanpa query Firestore lagi.
  // ------------------------------------------------------------
  let semuaPengunjung = [];

  const qPengunjung = query(
    collection(db, NAMA_KOLEKSI),
    orderBy("Waktu_Masuk", "desc"),
  );

  onSnapshot(
    qPengunjung,
    function (snap) {
      semuaPengunjung = [];
      snap.forEach(function (docSnap) {
        const data = docSnap.data();
        semuaPengunjung.push({
          id: docSnap.id,
          nama: data.Nama || "-",
          meja: data.Nomor_Meja != null ? data.Nomor_Meja : "-",
          waktu: data.Waktu_Masuk ? data.Waktu_Masuk.toDate() : null,
        });
      });

      renderRingkasan();
      renderTabel();
    },
    function (err) {
      console.error("pengunjung: gagal memuat data:", err);
      statusPengunjung.textContent = "Gagal memuat data pengunjung.";
      statusPengunjung.style.display = "block";
      isiTabelPengunjung.innerHTML = "";
    },
  );

  // ------------------------------------------------------------
  // 5. Ringkasan (Total & Masuk Hari Ini) — dihitung dari SEMUA
  //    data, bukan dari hasil filter search.
  // ------------------------------------------------------------
  function renderRingkasan() {
    const awalHariIni = mulaiHari(new Date());
    let hariIni = 0;

    semuaPengunjung.forEach(function (p) {
      if (p.waktu && p.waktu >= awalHariIni) hariIni += 1;
    });

    ringkasanTotal.textContent = semuaPengunjung.length;
    ringkasanHariIni.textContent = hariIni;
  }

  // ------------------------------------------------------------
  // 6. Render tabel (dipakai ulang tiap ada data baru ATAU tiap
  //    kata kunci pencarian berubah)
  // ------------------------------------------------------------
  function ambilDataTerfilter() {
    const kataKunci = inputSearch.value.trim().toLowerCase();
    if (!kataKunci) return semuaPengunjung;

    return semuaPengunjung.filter(function (p) {
      const namaCocok = String(p.nama).toLowerCase().includes(kataKunci);
      const mejaCocok = String(p.meja).toLowerCase().includes(kataKunci);
      return namaCocok || mejaCocok;
    });
  }

  function renderTabel() {
    const dataTampil = ambilDataTerfilter();
    ringkasanDitampilkan.textContent = dataTampil.length;

    isiTabelPengunjung.innerHTML = "";

    if (semuaPengunjung.length === 0) {
      statusPengunjung.textContent = "Belum ada pengunjung yang masuk.";
      statusPengunjung.style.display = "block";
      return;
    }

    if (dataTampil.length === 0) {
      statusPengunjung.textContent =
        'Tidak ada hasil untuk "' + inputSearch.value.trim() + '".';
      statusPengunjung.style.display = "block";
      return;
    }

    statusPengunjung.style.display = "none";

    dataTampil.forEach(function (p, indeks) {
      const baris = document.createElement("tr");
      baris.innerHTML =
        "<td>" +
        (indeks + 1) +
        "</td>" +
        '<td class="nama-pengunjung">' +
        escapeHtml(String(p.nama)) +
        "</td>" +
        "<td>" +
        '<span class="badge-meja">' +
        escapeHtml(String(p.meja)) +
        "</span>" +
        "</td>" +
        '<td class="waktu-pengunjung">' +
        (p.waktu ? formatWaktu(p.waktu) : "-") +
        "</td>" +
        '<td class="kolom-aksi-sel">' +
        '<button type="button" class="btn-hapus-baris" data-id="' +
        p.id +
        '" data-nama="' +
        escapeHtml(String(p.nama)) +
        '" aria-label="Hapus">' +
        '<i class="fa-solid fa-trash-can"></i>' +
        "</button>" +
        "</td>";
      isiTabelPengunjung.appendChild(baris);
    });
  }

  // ------------------------------------------------------------
  // 7. Search
  // ------------------------------------------------------------
  inputSearch.addEventListener("input", function () {
    searchWrap.classList.toggle("ada-isi", inputSearch.value.trim() !== "");
    renderTabel();
  });

  btnClearSearch.addEventListener("click", function () {
    inputSearch.value = "";
    searchWrap.classList.remove("ada-isi");
    renderTabel();
    inputSearch.focus();
  });

  // ------------------------------------------------------------
  // 8. Hapus data pengunjung
  // ------------------------------------------------------------
  let idAkanDihapus = null;

  isiTabelPengunjung.addEventListener("click", function (e) {
    const tombol = e.target.closest(".btn-hapus-baris");
    if (!tombol) return;

    idAkanDihapus = tombol.dataset.id;
    konfirmasiNamaPengunjung.textContent =
      "Data \"" +
      tombol.dataset.nama +
      "\" akan dihapus permanen dari Firestore.";
    modalHapusOverlay.classList.add("show");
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
      console.error("pengunjung: gagal menghapus data:", err);
      alert("Waduh, gagal menghapus data. Coba lagi ya.");
    } finally {
      btnKonfirmasiHapus.disabled = false;
      btnKonfirmasiHapus.textContent = "Ya, Hapus";
    }
  });
});
