import { auth, db } from "./firebase-config.js";
import { initNotifikasiPesanan } from "./push-notifikasi.js";
import { initDetailPesanan, bukaDetailPesanan } from "./detail-pesanan.js";
import { sembunyikanPesanan, idTersembunyi } from "./pesanan-tampilan.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  query,
  where,
  onSnapshot,
  getDocs,
  getCountFromServer,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
// (query "Pesanan Terbaru" sekarang pakai ulang data dari listener
// utama di atas, jadi orderBy/limit terpisah nggak dibutuhkan lagi)

const HALAMAN_LOGIN = "login.html";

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
    // baru dipanggil setelah login valid
    initNotifikasiPesanan(function (id) {
      bukaDetailPesanan(id);
    });
    bukaDetailDariUrl();
  });

  // Kalau halaman ini dibuka lewat klik notifikasi dari halaman lain
  // (mis. ?lihat=ID), langsung buka modal detail pesanan tsb.
  function bukaDetailDariUrl() {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("lihat");
    if (!id) return;
    bukaDetailPesanan(id);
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
  const topbar = document.querySelector(".topbar-admin");

  btnBurger.addEventListener("click", () => {
    sidebar.classList.add("show");
    overlaySidebar.classList.add("show");

    topbar.classList.add("hide");
  });

  overlaySidebar.addEventListener("click", () => {
    sidebar.classList.remove("show");
    overlaySidebar.classList.remove("show");

    topbar.classList.remove("hide");
  });

  // ------------------------------------------------------------
  // 2. Elemen
  // ------------------------------------------------------------
  const tanggalHariIni = document.getElementById("tanggalHariIni");

  const labelPendapatan = document.getElementById("labelPendapatan");
  const filterPendapatan = document.getElementById("filterPendapatan");
  const kpiPendapatanGabungan = document.getElementById(
    "kpiPendapatanGabungan",
  );
  const kpiDeltaGabungan = document.getElementById("kpiDeltaGabungan");
  const kpiDeltaPersen = document.getElementById("kpiDeltaPersen");
  const kpiDeltaVs = document.getElementById("kpiDeltaVs");
  const btnToggleNominal = document.getElementById("btnToggleNominal");
  const kpiTransaksiHari = document.getElementById("kpiTransaksiHari");
  const kpiCupHari = document.getElementById("kpiCupHari");
  const kpiTotalPengunjung = document.getElementById("kpiTotalPengunjung");

  const chartTren = document.getElementById("chartTren");
  const statusChart = document.getElementById("statusChart");
  const hariTersibukInfo = document.getElementById("hariTersibukInfo");

  const daftarTerlaris = document.getElementById("daftarTerlaris");
  const statusTerlaris = document.getElementById("statusTerlaris");

  const donutMetode = document.getElementById("donutMetode");
  const donutTotalTransaksi = document.getElementById("donutTotalTransaksi");
  const legendaMetode = document.getElementById("legendaMetode");
  const statusMetode = document.getElementById("statusMetode");

  const daftarPesananTerbaru = document.getElementById("daftarPesananTerbaru");
  const statusPesanan = document.getElementById("statusPesanan");
  const filterPesananTerbaru = document.getElementById("filterPesananTerbaru");
  const ringkasanPesananTerbaru = document.getElementById(
    "ringkasanPesananTerbaru",
  );

  // ------------------------------------------------------------
  // 3. Helper
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function formatRupiahRingkas(angka) {
    // biar kartu KPI nggak kepotong di layar HP kecil
    const n = Number(angka || 0);
    if (n >= 1000000) return "Rp " + (n / 1000000).toFixed(1) + "jt";
    if (n >= 1000) return "Rp " + Math.round(n / 1000) + "rb";
    return formatRupiah(n);
  }

  function mulaiHari(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
  }

  function tambahHari(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  }

  function kunciTanggal(d) {
    return d.toISOString().slice(0, 10); // "2026-07-18"
  }

  function namaHari(d) {
    return d.toLocaleDateString("id-ID", { weekday: "long" });
  }

  tanggalHariIni.textContent = new Date().toLocaleDateString("id-ID", {
    weekday: "long",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });

  // ------------------------------------------------------------
  // 4. Batas waktu yang dipakai buat query & agregasi
  // ------------------------------------------------------------
  const sekarang = new Date();
  const awalHariIni = mulaiHari(sekarang);
  const awalKemarin = tambahHari(awalHariIni, -1);
  const awal7HariLalu = tambahHari(awalHariIni, -6); // 7 hari termasuk hari ini
  const awalBulanIni = new Date(sekarang.getFullYear(), sekarang.getMonth(), 1);

  // Ambil data dari yang paling awal di antara "awal bulan ini" &
  // "7 hari lalu" supaya satu query Firestore ini cukup buat
  // menghitung SEMUA kartu KPI + chart tren sekaligus.
  const batasAwalQuery =
    awalBulanIni < awal7HariLalu ? awalBulanIni : awal7HariLalu;

  // ------------------------------------------------------------
  // 5. Dengarkan koleksi "Pesanan" secara realtime (untuk KPI +
  //    chart + menu terlaris). onSnapshot dipakai supaya kartu di
  //    dashboard otomatis update begitu ada transaksi baru masuk —
  //    cocok buat kasir yang pantengin layar ini terus.
  // ------------------------------------------------------------
  const qPesananPeriode = query(
    collection(db, "Pesanan"),
    where("waktu", ">=", Timestamp.fromDate(batasAwalQuery)),
  );

  // Data lengkap (SEMUA status, termasuk dibatalkan) buat panel
  // "Pesanan Terbaru" — diisi tiap kali snapshot berubah, dipakai
  // ulang oleh renderPesananTerbaru() tanpa perlu query terpisah.
  let pesananTerbaruSemua = [];

  onSnapshot(
    qPesananPeriode,
    function (snap) {
      const semuaPesananLengkap = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        if (!data.waktu) return; // serverTimestamp belum resolve, skip sementara
        semuaPesananLengkap.push({
          id: docSnap.id,
          nomorPesanan: data.nomorPesanan || docSnap.id.slice(0, 6),
          namaPembeli: data.namaPembeli || "-",
          meja: data.meja || "-",
          sumber: data.sumber || "online",
          status: data.status || "menunggu_pembayaran",
          total: Number(data.total) || 0,
          items: Array.isArray(data.items) ? data.items : [],
          waktu: data.waktu.toDate(),
          metodeBayar: data.metodeBayar || null,
          // null selama pesanan belum dibayar (masih "menunggu_pembayaran").
          // Baru ke-set begitu user pilih Cash/QRIS di struk.html, atau
          // kasir selesaikan pembayaran manual — dipakai sebagai acuan
          // "pendapatan hari ini", BUKAN field "waktu" (waktu pesanan
          // dibuat/masuk).
          dibayarPada: data.dibayarPada ? data.dibayarPada.toDate() : null,
        });
      });

      // KPI/chart/menu terlaris/metode bayar TIDAK menghitung pesanan
      // yang dibatalkan.
      const semuaPesanan = semuaPesananLengkap.filter(
        (p) => p.status !== "dibatalkan",
      );

      hitungDanRenderKpi(semuaPesanan);
      renderChartTren(semuaPesanan);
      renderHariTersibuk(semuaPesanan);
      renderMenuTerlaris(semuaPesanan);
      renderMetodePembayaran(semuaPesanan);

      pesananTerbaruSemua = semuaPesananLengkap;
      renderPesananTerbaru();
    },
    function (err) {
      console.error("dashboard: gagal memuat Pesanan:", err);
      statusChart.textContent = "Gagal memuat data pendapatan.";
      statusTerlaris.textContent = "Gagal memuat data menu terlaris.";
      statusMetode.textContent = "Gagal memuat data metode pembayaran.";
    },
  );

  // ------------------------------------------------------------
  // 6. Hitung & render KPI pendapatan/transaksi/cup
  //    Pendapatan sekarang digabung jadi SATU kartu, nilainya
  //    tinggal dipilih lewat dropdown "Hari Ini / 7 Hari / Bulan
  //    Ini" — data ketiganya tetap dihitung sekaligus di sini,
  //    cuma yang dirender ke kartu cuma satu sesuai filter aktif.
  // ------------------------------------------------------------
  const labelPeriode = {
    hari: "Pendapatan Hari Ini",
    minggu: "Pendapatan 7 Hari Terakhir",
    bulan: "Pendapatan Bulan Ini",
  };

  let dataPendapatan = {
    hari: 0,
    minggu: 0,
    bulan: 0,
    kemarin: 0,
  };

  // --- Fitur hide/unhide nominal (seperti aplikasi m-banking) ---
  // Statusnya disimpan di localStorage biar tetap konsisten walau
  // dashboard di-refresh atau dibuka lagi nanti.
  const KUNCI_NOMINAL_TERSEMBUNYI = "roadside_nominal_tersembunyi";
  let nominalTersembunyi =
    localStorage.getItem(KUNCI_NOMINAL_TERSEMBUNYI) === "1";

  function terapkanIkonToggleNominal() {
    btnToggleNominal.innerHTML = nominalTersembunyi
      ? '<i class="fa-solid fa-eye-slash"></i>'
      : '<i class="fa-solid fa-eye"></i>';
    btnToggleNominal.classList.toggle("aktif", nominalTersembunyi);
    btnToggleNominal.setAttribute(
      "aria-label",
      nominalTersembunyi ? "Tampilkan nominal" : "Sembunyikan nominal",
    );
  }

  btnToggleNominal.addEventListener("click", function () {
    nominalTersembunyi = !nominalTersembunyi;
    localStorage.setItem(
      KUNCI_NOMINAL_TERSEMBUNYI,
      nominalTersembunyi ? "1" : "0",
    );
    terapkanIkonToggleNominal();
    renderPendapatanTerpilih();
  });

  terapkanIkonToggleNominal();

  function renderPendapatanTerpilih() {
    const filterAktif = filterPendapatan.value || "hari";
    labelPendapatan.textContent = labelPeriode[filterAktif];
    kpiPendapatanGabungan.textContent = nominalTersembunyi
      ? "Rp ••••••"
      : formatRupiah(dataPendapatan[filterAktif]);

    // Delta cuma bermakna buat "Hari Ini" (dibanding kemarin).
    // Untuk filter minggu/bulan belum ada data periode sebelumnya
    // buat dibandingkan, jadi tampilkan info netral saja.
    if (filterAktif !== "hari") {
      kpiDeltaPersen.style.display = "none";
      kpiDeltaVs.textContent = "Total pendapatan periode ini";
      kpiDeltaGabungan.className = "kpi-delta-baris";
      return;
    }
    kpiDeltaPersen.style.display = "";

    // Nama hari sebelumnya secara eksplisit, mis. hari ini Sabtu ->
    // "vs Jumat", bukan cuma "vs kemarin" yang generik.
    const labelHariKemarin = namaHari(awalKemarin);

    if (dataPendapatan.kemarin === 0 && dataPendapatan.hari === 0) {
      kpiDeltaPersen.style.display = "none";
      kpiDeltaVs.textContent = "Belum ada transaksi";
      kpiDeltaGabungan.className = "kpi-delta-baris";
    } else if (dataPendapatan.kemarin === 0) {
      // Kemarin (mis. Jumat) belum ada pendapatan sama sekali, jadi
      // kenaikannya tak terhingga secara matematis. Tetap ditampilkan
      // sebagai persentase (dibatasi 100%) biar formatnya konsisten
      // dengan kartu naik/turun lain, bukan teks polos lagi.
      kpiDeltaPersen.textContent = "▲ 100%";
      kpiDeltaVs.textContent = "vs " + labelHariKemarin + " (Rp 0)";
      kpiDeltaGabungan.className = "kpi-delta-baris naik";
    } else {
      const persen =
        ((dataPendapatan.hari - dataPendapatan.kemarin) /
          dataPendapatan.kemarin) *
        100;
      const naik = persen >= 0;
      kpiDeltaPersen.textContent =
        (naik ? "▲ " : "▼ ") + Math.abs(persen).toFixed(0) + "%";
      kpiDeltaVs.textContent = "vs " + labelHariKemarin;
      kpiDeltaGabungan.className =
        "kpi-delta-baris " + (naik ? "naik" : "turun");
    }
  }

  filterPendapatan.addEventListener("change", renderPendapatanTerpilih);

  function hitungDanRenderKpi(semuaPesanan) {
    let pendapatanHari = 0;
    let pendapatanKemarin = 0;
    let pendapatan7Hari = 0;
    let pendapatanBulan = 0;
    let transaksiHari = 0;
    let cupHari = 0;

    semuaPesanan.forEach(function (p) {
      // "Transaksi hari ini" & "Cup hari ini" tetap dihitung dari
      // pesanan yang MASUK (field waktu) — ini angka volume order,
      // beda tujuan dengan pendapatan di bawah.
      if (p.waktu >= awalHariIni) {
        transaksiHari += 1;
        cupHari += p.items.reduce((t, it) => t + (Number(it.qty) || 0), 0);
      }

      // Pendapatan HANYA dihitung dari pesanan yang transaksinya BENERAN
      // sudah kelar sepenuhnya, yaitu status = "selesai" (= Selesai
      // (Cash) / Selesai (QRIS)). SENGAJA bukan cuma cek dibayarPada,
      // soalnya utk Kasus A (bayar langsung), dibayarPada sudah ke-set
      // dari struk.html begitu pelanggan pilih Cash/QRIS -- padahal
      // saat itu status pesanan masih "Diproses", pesanannya belum
      // tentu selesai dibuat & diantar oleh admin. Sesuai aturan
      // bisnis: transaksi baru "masuk ke pendapatan" & "statistik
      // bertambah" setelah admin klik "Tandai Selesai" (utk Kasus A)
      // atau "Catat Pembayaran" (utk Kasus B), yaitu begitu status
      // benar-benar jadi "selesai" -- bukan pas "diproses".
      // Dikelompokkan berdasarkan waktu PEMBAYARAN (dibayarPada),
      // bukan waktu pesanan dibuat — biar "Pendapatan Hari Ini" cuma
      // naik pas transaksinya beneran kelar, bukan pas pesanan baru
      // diketik pelanggan.
      if (p.status !== "selesai" || !p.dibayarPada) return;

      if (p.dibayarPada >= awalBulanIni) pendapatanBulan += p.total;
      if (p.dibayarPada >= awal7HariLalu) pendapatan7Hari += p.total;

      if (p.dibayarPada >= awalHariIni) {
        pendapatanHari += p.total;
      } else if (p.dibayarPada >= awalKemarin && p.dibayarPada < awalHariIni) {
        pendapatanKemarin += p.total;
      }
    });

    dataPendapatan = {
      hari: pendapatanHari,
      minggu: pendapatan7Hari,
      bulan: pendapatanBulan,
      kemarin: pendapatanKemarin,
    };
    renderPendapatanTerpilih();

    kpiTransaksiHari.textContent = transaksiHari;
    kpiCupHari.textContent = cupHari;
  }

  // ------------------------------------------------------------
  // 6b. Metode Pembayaran (donut Tunai vs QRIS) — diambil dari
  //     field "metodeBayar" yang di-set struk.js begitu user
  //     memilih Cash / Scan QR Code di popup "Pilih Metode
  //     Pembayaran". Pesanan yang belum memilih metode (masih
  //     null, status menunggu_pembayaran) tidak dihitung di sini.
  // ------------------------------------------------------------
  function renderMetodePembayaran(semuaPesanan) {
    let jumlahCash = 0;
    let jumlahQris = 0;

    semuaPesanan.forEach(function (p) {
      if (p.waktu < awalBulanIni) return;
      if (p.metodeBayar === "cash") jumlahCash += 1;
      else if (p.metodeBayar === "qris") jumlahQris += 1;
    });

    const totalTransaksi = jumlahCash + jumlahQris;
    donutTotalTransaksi.textContent = totalTransaksi;

    if (totalTransaksi === 0) {
      donutMetode.style.background = "var(--bg-card-soft)";
      legendaMetode.innerHTML =
        '<p class="panel-status" id="statusMetode">Belum ada pesanan yang dibayar bulan ini.</p>';
      return;
    }

    const persenCash = Math.round((jumlahCash / totalTransaksi) * 100);
    const persenQris = 100 - persenCash;

    // conic-gradient: Tunai (accent) duluan, sisanya QRIS (blue)
    donutMetode.style.background =
      "conic-gradient(var(--accent) 0% " +
      persenCash +
      "%, var(--blue) " +
      persenCash +
      "% 100%)";

    legendaMetode.innerHTML =
      '<div class="legenda-item">' +
      '<span class="legenda-dot" style="background:var(--accent)"></span>' +
      '<span class="legenda-nama">Tunai</span>' +
      '<span class="legenda-persen">' +
      persenCash +
      "%</span>" +
      '<span class="legenda-jumlah">(' +
      jumlahCash +
      ")</span>" +
      "</div>" +
      '<div class="legenda-item">' +
      '<span class="legenda-dot" style="background:var(--blue)"></span>' +
      '<span class="legenda-nama">QRIS</span>' +
      '<span class="legenda-persen">' +
      persenQris +
      "%</span>" +
      '<span class="legenda-jumlah">(' +
      jumlahQris +
      ")</span>" +
      "</div>";
  }

  // ------------------------------------------------------------
  // 7. Chart tren 7 hari terakhir (bar chart custom, tanpa library)
  // ------------------------------------------------------------
  function renderChartTren(semuaPesanan) {
    const totalPerHari = {};
    for (let i = 0; i < 7; i++) {
      totalPerHari[kunciTanggal(tambahHari(awal7HariLalu, i))] = 0;
    }

    semuaPesanan.forEach(function (p) {
      // Chart ini tren PENDAPATAN, jadi ikut aturan yang sama kayak
      // kartu KPI: cuma pesanan yang transaksinya BENERAN sudah kelar
      // (status "selesai"), dikelompokkan per hari berdasarkan waktu
      // pembayarannya (dibayarPada), bukan waktu pesanan dibuat.
      if (p.status !== "selesai" || !p.dibayarPada) return;
      if (p.dibayarPada < awal7HariLalu) return;
      const k = kunciTanggal(mulaiHari(p.dibayarPada));
      if (k in totalPerHari) totalPerHari[k] += p.total;
    });

    const nilaiMax = Math.max(1, ...Object.values(totalPerHari));
    const kunciUrut = Object.keys(totalPerHari); // sudah terurut tanggal naik

    chartTren.innerHTML = "";
    kunciUrut.forEach(function (k, indeks) {
      const nilai = totalPerHari[k];
      const tinggiPersen = Math.max(4, (nilai / nilaiMax) * 100);
      const tgl = new Date(k + "T00:00:00");
      const iniHariIni = kunciTanggal(tgl) === kunciTanggal(awalHariIni);

      // Badge persentase dibanding hari sebelumnya (di dalam rentang
      // 7 hari yang sama). Batang paling kiri nggak punya pembanding
      // di dalam rentang ini, jadi dilewati.
      let htmlPersen = "";
      if (indeks > 0) {
        const nilaiSebelum = totalPerHari[kunciUrut[indeks - 1]];
        if (nilaiSebelum === 0 && nilai === 0) {
          htmlPersen = '<span class="batang-persen netral">–</span>';
        } else if (nilaiSebelum === 0) {
          htmlPersen = '<span class="batang-persen naik">▲100%</span>';
        } else {
          const persenHari = ((nilai - nilaiSebelum) / nilaiSebelum) * 100;
          const naikHari = persenHari >= 0;
          htmlPersen =
            '<span class="batang-persen ' +
            (naikHari ? "naik" : "turun") +
            '">' +
            (naikHari ? "▲" : "▼") +
            Math.abs(persenHari).toFixed(0) +
            "%</span>";
        }
      }

      const kolom = document.createElement("div");
      kolom.className = "batang-hari";
      kolom.innerHTML =
        '<span class="batang-nilai">' +
        formatRupiahRingkas(nilai) +
        "</span>" +
        htmlPersen +
        '<div class="batang-visual-wrap">' +
        '<div class="batang-visual' +
        (iniHariIni ? " hari-ini" : "") +
        '" style="height:' +
        tinggiPersen +
        '%"></div>' +
        "</div>" +
        '<span class="batang-label">' +
        tgl.toLocaleDateString("id-ID", { weekday: "short" }) +
        "</span>";
      chartTren.appendChild(kolom);
    });
  }

  // ------------------------------------------------------------
  // 7b. Hari paling ramai (berdasarkan jumlah transaksi per nama
  //     hari, dari seluruh data yang berhasil dimuat — bisa 7 hari
  //     terakhir atau lebih kalau lagi awal bulan).
  // ------------------------------------------------------------
  function renderHariTersibuk(semuaPesanan) {
    const jumlahPerNamaHari = {};

    semuaPesanan.forEach(function (p) {
      const nama = namaHari(p.waktu);
      jumlahPerNamaHari[nama] = (jumlahPerNamaHari[nama] || 0) + 1;
    });

    const entri = Object.entries(jumlahPerNamaHari);
    if (entri.length === 0) {
      hariTersibukInfo.innerHTML =
        '<i class="fa-solid fa-fire"></i> Belum ada data transaksi buat dianalisis.';
      return;
    }

    const jumlahMax = Math.max(...entri.map((e) => e[1]));
    const hariTerramai = entri
      .filter((e) => e[1] === jumlahMax)
      .map((e) => e[0]);

    hariTersibukInfo.innerHTML =
      '<i class="fa-solid fa-fire"></i> Hari paling ramai pelanggan: <strong>' +
      hariTerramai.join(" & ") +
      "</strong> (" +
      jumlahMax +
      " transaksi)";
  }

  // ------------------------------------------------------------
  // 8. Menu terlaris (agregasi qty per nama, dari data bulan ini)
  // ------------------------------------------------------------
  function renderMenuTerlaris(semuaPesanan) {
    const jumlahPerMenu = {};

    semuaPesanan.forEach(function (p) {
      if (p.waktu < awalBulanIni) return;
      p.items.forEach(function (it) {
        const nama = it.nama || "Tanpa nama";
        jumlahPerMenu[nama] =
          (jumlahPerMenu[nama] || 0) + (Number(it.qty) || 0);
      });
    });

    const terurut = Object.entries(jumlahPerMenu)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    daftarTerlaris.innerHTML = "";

    if (terurut.length === 0) {
      const p = document.createElement("p");
      p.className = "panel-status";
      p.textContent = "Belum ada menu terjual bulan ini.";
      daftarTerlaris.appendChild(p);
      return;
    }

    const maxQty = terurut[0][1];

    terurut.forEach(function ([nama, qty], indeks) {
      const persen = Math.max(6, (qty / maxQty) * 100);
      const baris = document.createElement("div");
      baris.className = "item-terlaris";
      baris.innerHTML =
        '<span class="item-terlaris-peringkat">' +
        (indeks + 1) +
        "</span>" +
        '<div class="item-terlaris-info">' +
        '<div class="item-terlaris-nama-row">' +
        "<span>" +
        nama +
        "</span>" +
        "<span>" +
        qty +
        " cup</span>" +
        "</div>" +
        '<div class="bar-terlaris-track">' +
        '<div class="bar-terlaris-isi" style="width:' +
        persen +
        '%"></div>' +
        "</div>" +
        "</div>";
      daftarTerlaris.appendChild(baris);
    });
  }

  // ------------------------------------------------------------
  // 9. Pesanan terbaru (realtime, terpisah dari agregasi periode
  //    di atas supaya tetap tampil walau pesanan itu dari luar
  //    rentang 7 hari/bulan ini)
  // ------------------------------------------------------------
  const LABEL_STATUS = {
    menunggu_pembayaran: "Menunggu Bayar",
    menunggu_konfirmasi: "Cek Bukti QRIS",
    diproses: "Diproses",
    selesai: "Selesai",
    selesai_belum_bayar: "Selesai (Belum Bayar)",
    dibatalkan: "Dibatalkan",
  };

  // Label status dinamis, gabungan status + metodeBayar -- soalnya
  // "Diproses" & "Selesai" perlu nunjukin metode bayarnya (Cash/QRIS)
  // begitu ada. Konsisten dengan labelStatusPesanan() di pesanan.js.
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
    return LABEL_STATUS[status] || status;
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

  filterPesananTerbaru.addEventListener("change", renderPesananTerbaru);

  // Klik kartu -> buka detail. Klik tombol hapus -> sembunyikan kartu
  // itu dari tampilan (data tetap aman di Firestore).
  daftarPesananTerbaru.addEventListener("click", function (e) {
    const btnHapus = e.target.closest(".btn-hapus-kartu");
    if (btnHapus) {
      e.stopPropagation();
      const waktuMs = Number(btnHapus.dataset.waktu) || Date.now();
      sembunyikanPesanan(btnHapus.dataset.id, new Date(waktuMs));
      renderPesananTerbaru();
      return;
    }

    const kartu = e.target.closest(".kartu-pesanan");
    if (kartu) bukaDetailPesanan(kartu.dataset.id);
  });

  function renderPesananTerbaru() {
    const filterTerpilih = filterPesananTerbaru.value || "hari";

    let dataTampil;
    if (filterTerpilih === "kemarin") {
      dataTampil = pesananTerbaruSemua.filter(
        (p) => p.waktu >= awalKemarin && p.waktu < awalHariIni,
      );
    } else if (filterTerpilih === "minggu") {
      dataTampil = pesananTerbaruSemua.filter((p) => p.waktu >= awal7HariLalu);
    } else {
      dataTampil = pesananTerbaruSemua.filter((p) => p.waktu >= awalHariIni);
    }

    // Buang yang udah disembunyikan user, urut dari terbaru
    dataTampil = dataTampil
      .filter((p) => !idTersembunyi(p.id, p.waktu))
      .sort((a, b) => b.waktu - a.waktu);

    // Ringkasan singkat -> "12 pesanan · Rp450.000" (dibatalkan nggak
    // dihitung ke omzet, tapi tetap kelihatan di daftar di bawahnya)
    const pesananValid = dataTampil.filter((p) => p.status !== "dibatalkan");
    const totalOmzet = pesananValid.reduce((t, p) => t + p.total, 0);
    ringkasanPesananTerbaru.textContent =
      pesananValid.length + " pesanan · " + formatRupiah(totalOmzet);

    daftarPesananTerbaru.innerHTML = "";

    if (dataTampil.length === 0) {
      const p = document.createElement("p");
      p.className = "panel-status";
      p.textContent = "Belum ada pesanan di periode ini.";
      daftarPesananTerbaru.appendChild(p);
      return;
    }

    dataTampil.slice(0, 40).forEach(function (data) {
      const items = Array.isArray(data.items) ? data.items : [];
      const ringkasItem = items.map((it) => it.nama + " x" + it.qty).join(", ");
      const status = data.status || "menunggu_pembayaran";

      const kartu = document.createElement("div");
      // Tambah class status ke kartu (bukan cuma badge-nya) supaya
      // kartu yang transaksinya BENERAN sudah kelar (status "selesai",
      // sudah dibayar) bisa dibikin redup/abu-abu lewat CSS -- sesuai
      // spek: "card pesanan menjadi abu-abu/redup" begitu transaksi
      // dianggap selesai sepenuhnya. "selesai_belum_bayar" SENGAJA
      // tidak diredupkan, soalnya transaksinya belum lunas.
      kartu.className = "kartu-pesanan " + status;
      kartu.dataset.id = data.id;
      kartu.innerHTML =
        '<button type="button" class="btn-hapus-kartu" data-id="' +
        data.id +
        '" data-waktu="' +
        data.waktu.getTime() +
        '" aria-label="Sembunyikan kartu ini"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="kartu-pesanan-head">' +
        '<span class="kartu-pesanan-nomor">' +
        data.nomorPesanan +
        "</span>" +
        '<span class="badge-status-pesanan ' +
        status +
        '">' +
        labelStatusPesanan(status, data.metodeBayar) +
        "</span>" +
        "</div>" +
        '<div class="kartu-pesanan-detail">' +
        '<div class="kartu-pesanan-info">' +
        '<p class="kartu-pesanan-nama">' +
        data.namaPembeli +
        (data.sumber === "kasir" ? " · Kasir" : " · Meja " + data.meja) +
        "</p>" +
        '<p class="kartu-pesanan-item">' +
        (ringkasItem || "-") +
        "</p>" +
        "</div>" +
        '<span class="kartu-pesanan-total">' +
        formatRupiah(data.total) +
        "</span>" +
        "</div>" +
        '<p class="kartu-pesanan-waktu">' +
        waktuRelatif(data.waktu) +
        "</p>";
      daftarPesananTerbaru.appendChild(kartu);
    });
  }

  // ------------------------------------------------------------
  // 10. Total pengunjung sepanjang waktu (count agregat, TIDAK
  //     download semua dokumen Masuk_User biar tetap ringan
  //     walau datanya sudah ribuan baris nanti).
  // ------------------------------------------------------------
  (async function muatTotalPengunjung() {
    try {
      const snap = await getCountFromServer(collection(db, "Masuk_User"));
      kpiTotalPengunjung.textContent = snap.data().count;
    } catch (err) {
      console.error("dashboard: getCountFromServer gagal, fallback:", err);
      try {
        const snap = await getDocs(collection(db, "Masuk_User"));
        kpiTotalPengunjung.textContent = snap.size;
      } catch (err2) {
        console.error("dashboard: fallback count juga gagal:", err2);
        kpiTotalPengunjung.textContent = "-";
      }
    }
  })();
});
