// push-notifikasi.js
// ============================================================
// Modul bersama buat notifikasi "Pesanan Masuk" ke admin.
//
// VERSI RINGAN (tanpa Cloud Functions / FCM / Blaze plan):
// - Selama tab dashboard admin kebuka (boleh di-minimize / jadi
//   background tab), script ini dengerin Firestore secara
//   real-time lewat onSnapshot.
// - Begitu ada dokumen BARU masuk ke koleksi "Pesanan" (dibuat
//   SETELAH halaman ini dibuka), langsung muncul toast + bunyi
//   "ding", dan kalau izin notifikasi browser udah diaktifkan,
//   muncul juga notifikasi system (kayak notif WA).
//
// Batasannya: kalau tab/browser-nya beneran DITUTUP TOTAL (bukan
// cuma di-minimize), listener ini ikut mati, jadi notifikasi baru
// bakal ketauan begitu tab dibuka lagi — bukan real-time selamanya
// kayak push notification asli.
//
// Dipanggil dari dashboard.js & pesanan.js — tinggal panggil
// initNotifikasiPesanan() sekali di DOMContentLoaded masing-masing
// halaman.
// ============================================================

import { db } from "./firebase-config.js";
import {
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const NAMA_KOLEKSI = "Pesanan";

// onKlikPesanan(id) dipanggil begitu admin klik toast atau notifikasi
// system-nya — dipakai buat langsung buka modal Detail Pesanan yang
// bersangkutan (lihat dashboard.js / pesanan.js). Kalau nggak
// dikasih callback, fallback-nya arahkan ke pesanan.html?lihat=ID.
export function initNotifikasiPesanan(onKlikPesanan) {
  // Tampilkan banner ajakan aktifkan notifikasi system (opsional —
  // toast + bunyi tetap jalan walau izin ini nggak diaktifkan).
  if ("Notification" in window && Notification.permission === "default") {
    tampilkanBannerIzin();
  }

  // Setup lonceng + panel riwayat notifikasi — cuma jalan kalau
  // halaman ini punya elemen #btnNotifLonceng (mis. dashboard.html).
  // Halaman lain yang belum punya elemen ini tetap aman, cuma toast
  // + bunyi + notifikasi system yang jalan seperti biasa.
  initPanelNotifikasi(onKlikPesanan);

  siapkanPembukaKunciSuara();
  mulaiDengarkanPesananBaru(onKlikPesanan);
  mulaiDengarkanPembayaranMasuk(onKlikPesanan);
}

// ------------------------------------------------------------
// "Pembuka kunci" suara notifikasi.
//
// Kenapa perlu: browser modern (Chrome dkk) MEMBLOKIR audio.play()
// yang dipicu lewat kode (bukan klik langsung user) selama tab itu
// belum pernah dapet interaksi APAPUN dari user (klik/keydown/tap).
// Kasus paling sering: admin buka dashboard ini lalu ditinggal di
// background nunggu notifikasi masuk — begitu notifikasi pertama
// muncul (dipicu Firestore, bukan klik user), audio.play() ditolak
// browser secara DIAM-DIAM (cuma nge-log warning ke console, nggak
// ada tanda apapun buat user) -> kesannya "suaranya hilang".
//
// Fix-nya: begitu ada interaksi PERTAMA user di halaman ini (klik
// atau keydown di mana aja, nggak harus di tombol tertentu), langsung
// mainkan sebentar kedua file suara dengan volume 0 lalu di-pause.
// Ini "membuka kunci" izin autoplay buat tab ini, jadi notifikasi
// suara berikutnya (yang dipicu Firestore tanpa klik user) tetap bisa
// bunyi normal selama tab ini masih kebuka.
// ------------------------------------------------------------
let suaraSudahDibuka = false;

function siapkanPembukaKunciSuara() {
  function bukaKunci() {
    if (suaraSudahDibuka) return;
    suaraSudahDibuka = true;
    ["/assets/audio/notif.mp3", "/assets/audio/ching.mp3"].forEach(
      function (src) {
        try {
          const audio = new Audio(src);
          audio.volume = 0;
          audio
            .play()
            .then(function () {
              audio.pause();
              audio.currentTime = 0;
            })
            .catch(function () {
              // Kalau tetep gagal di sini juga, biarin — fallback sintesis
              // di mainkanSuaraChingSintesis() tetap ada buat jaga-jaga.
            });
        } catch (err) {
          // abaikan
        }
      },
    );

    // AudioContext (dipakai fallback "cha-ching" sintesis) juga perlu
    // di-resume manual kalau kebentuk dalam status "suspended" sebelum
    // ada interaksi user.
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx && !window.__roadsideAudioCtx) {
        window.__roadsideAudioCtx = new AudioCtx();
      }
      if (
        window.__roadsideAudioCtx &&
        window.__roadsideAudioCtx.state === "suspended"
      ) {
        window.__roadsideAudioCtx.resume().catch(function () {});
      }
    } catch (err) {
      // abaikan
    }
  }

  document.addEventListener("pointerdown", bukaKunci, { once: true });
  document.addEventListener("keydown", bukaKunci, { once: true });
}

// ------------------------------------------------------------
// Banner kecil ajakan aktifkan notifikasi system
// ------------------------------------------------------------
function tampilkanBannerIzin() {
  if (document.querySelector(".banner-izin-notif")) return;

  const banner = document.createElement("div");
  banner.className = "banner-izin-notif";
  banner.innerHTML =
    '<i class="fa-solid fa-bell"></i>' +
    "<span>Aktifkan notifikasi biar HP/laptop kamu bunyi tiap ada pesanan baru masuk (selama dashboard ini tetap kebuka).</span>" +
    '<button type="button" class="btn-aktifkan-notif">Aktifkan</button>' +
    '<button type="button" class="btn-tutup-notif" aria-label="Tutup">&times;</button>';
  document.body.appendChild(banner);

  banner
    .querySelector(".btn-aktifkan-notif")
    .addEventListener("click", async function () {
      await Notification.requestPermission();
      banner.remove();
    });

  banner
    .querySelector(".btn-tutup-notif")
    .addEventListener("click", function () {
      banner.remove();
    });
}

// ------------------------------------------------------------
// Dengerin dokumen BARU di koleksi "Pesanan" — cuma yang waktunya
// SETELAH halaman ini dibuka, biar pesanan lama nggak numpuk
// notifikasi begitu halaman baru dimuat.
// ------------------------------------------------------------
function mulaiDengarkanPesananBaru(onKlikPesanan) {
  const sejakDibuka = Timestamp.now();

  const qPesananBaru = query(
    collection(db, NAMA_KOLEKSI),
    where("waktu", ">", sejakDibuka),
    orderBy("waktu", "asc"),
  );

  onSnapshot(
    qPesananBaru,
    function (snap) {
      snap.docChanges().forEach(function (change) {
        if (change.type !== "added") return;
        prosesPesananBaru(change.doc.id, change.doc.data(), onKlikPesanan);
      });
    },
    function (err) {
      console.error("notifikasi-pesanan: gagal dengarkan Pesanan:", err);
    },
  );
}

function bukaPesananDiklik(id, onKlikPesanan) {
  if (typeof onKlikPesanan === "function") {
    onKlikPesanan(id);
    return;
  }
  // Fallback: halaman ini nggak nyediain callback (mis. dipanggil dari
  // halaman lain) -> arahkan ke pesanan.html sambil bawa id-nya,
  // pesanan.js/dashboard.js nanti otomatis buka modal detailnya.
  window.location.href = "pesanan.html?lihat=" + encodeURIComponent(id);
}

function prosesPesananBaru(id, data, onKlikPesanan) {
  // Pesanan yang dicatat barista sendiri lewat halaman Kasir nggak
  // perlu memicu notifikasi "Pesanan baru masuk" — barista yang
  // bersangkutan udah pasti tau, dia sendiri yang barusan input.
  // Notifikasi ini tetap jalan seperti biasa buat pesanan ONLINE
  // (termasuk saat halaman Kasir lagi kebuka juga).
  if (data.sumber === "kasir") return;

  const items = Array.isArray(data.items) ? data.items : [];
  const jumlahCup = items.reduce((t, it) => t + (Number(it.qty) || 0), 0);
  const namaPembeli = data.namaPembeli || "Pembeli";
  const meja = data.meja || "-";
  const total = Number(data.total) || 0;

  // Pesanan online langsung dibuat dengan status "Sudah Bayar (Diproses)"
  // begitu pelanggan memilih Cash/QRIS.
  const labelMetode = data.metodeBayar === "qris" ? "QRIS" : "Cash";
  const judul = "☕ Pesanan baru masuk (Sudah Bayar)!";
  const isi =
    namaPembeli +
    " · Meja " +
    meja +
    " · " +
    jumlahCup +
    " item · " +
    labelMetode +
    " · Rp " +
    total.toLocaleString("id-ID");

  tampilkanToastNotif(judul, isi, function () {
    bukaPesananDiklik(id, onKlikPesanan);
  });
  mainkanSuaraNotif();
  tambahKeDaftarNotifikasi(id, judul, isi, onKlikPesanan);

  // Notifikasi system (kayak notif WA) — cuma muncul kalau izin
  // browser udah granted. Tetap butuh tab/browser tetap jalan
  // (boleh di-minimize), beda dengan push notification asli yang
  // jalan walau browser ditutup total.
  if ("Notification" in window && Notification.permission === "granted") {
    const notif = new Notification(judul, {
      body: isi,
      icon: "/assets/img/logo-roadside.png",
      tag: "roadside-pesanan-masuk",
      renotify: true,
    });
    notif.onclick = function () {
      window.focus();
      bukaPesananDiklik(id, onKlikPesanan);
      notif.close();
    };
  }
}

// ============================================================
// Notifikasi "Pembayaran masuk" — TERPISAH dari "Pesanan masuk".
//
// Trigger-nya bukan pesanan baru dibuat, tapi field "dibayarPada"
// ke-set di dokumen Pesanan (terjadi begitu pelanggan pilih metode
// Cash/QRIS di struk.html, atau kasir selesaikan pembayaran manual
// lewat halaman Kasir). Momen inilah yang dihitung dashboard.js
// sebagai "Pendapatan Hari Ini", jadi notifikasi ini juga baru
// muncul di saat yang sama — bukan pas pesanan pertama kali masuk.
// ------------------------------------------------------------
const idPembayaranSudahDinotif = new Set();

function mulaiDengarkanPembayaranMasuk(onKlikPesanan) {
  const sejakDibuka = Timestamp.now();

  // Cuma dokumen yang dibayarPada-nya SETELAH halaman ini dibuka yang
  // match query ini. Dokumen lama yang sudah lunas sebelum dashboard
  // dibuka nggak akan pernah masuk sini, persis pola "Pesanan masuk"
  // di atas — jadi nggak numpuk notifikasi pembayaran lama.
  const qPembayaranBaru = query(
    collection(db, NAMA_KOLEKSI),
    where("dibayarPada", ">", sejakDibuka),
  );

  onSnapshot(
    qPembayaranBaru,
    function (snap) {
      snap.docChanges().forEach(function (change) {
        // "added" = dokumen baru pertama kali cocok query ini (paling
        // umum: baru aja dibayar). "modified" bisa aja muncul lagi
        // kalau field lain di dokumen yang sama berubah belakangan
        // (mis. status diubah kasir jadi "selesai") — idPembayaranSudahDinotif
        // di bawah mencegah notifikasi dobel buat kasus itu.
        if (change.type === "removed") return;
        prosesPembayaranMasuk(change.doc.id, change.doc.data(), onKlikPesanan);
      });
    },
    function (err) {
      console.error("notifikasi-pembayaran: gagal dengarkan Pesanan:", err);
    },
  );
}

function prosesPembayaranMasuk(id, data, onKlikPesanan) {
  if (idPembayaranSudahDinotif.has(id)) return;
  idPembayaranSudahDinotif.add(id);

  const namaPembeli = data.namaPembeli || "Pembeli";
  const total = Number(data.total) || 0;
  const labelMetode = data.metodeBayar === "qris" ? "QRIS" : "Cash";

  const judul = "💰 Pembayaran masuk!";
  const isi =
    namaPembeli +
    " · " +
    labelMetode +
    " · Rp " +
    total.toLocaleString("id-ID") +
    " masuk ke pendapatan hari ini";

  tampilkanToastNotif(
    judul,
    isi,
    function () {
      bukaPesananDiklik(id, onKlikPesanan);
    },
    "pembayaran",
  );
  mainkanSuaraChing();
  tambahKeDaftarNotifikasi(id, judul, isi, onKlikPesanan, "pembayaran");

  if ("Notification" in window && Notification.permission === "granted") {
    const notif = new Notification(judul, {
      body: isi,
      icon: "/assets/img/logo-roadside.png",
      tag: "roadside-pembayaran-" + id,
      renotify: true,
    });
    notif.onclick = function () {
      window.focus();
      bukaPesananDiklik(id, onKlikPesanan);
      notif.close();
    };
  }
}

// ------------------------------------------------------------
// Toast + suara buat notifikasi in-page
// ------------------------------------------------------------
function tampilkanToastNotif(judul, isi, onKlik, jenis) {
  const toast = document.createElement("div");
  toast.className =
    "toast-notif-pesanan" +
    (jenis === "pembayaran" ? " toast-notif-pembayaran" : "");
  toast.style.cursor = "pointer";
  const ikon = jenis === "pembayaran" ? "fa-sack-dollar" : "fa-mug-hot";
  toast.innerHTML =
    '<i class="fa-solid ' +
    ikon +
    '"></i>' +
    "<div>" +
    "<strong>" +
    judul +
    "</strong>" +
    "<span>" +
    isi +
    "</span>" +
    '<span class="toast-notif-hint">Klik buat lihat detail →</span>' +
    "</div>";
  document.body.appendChild(toast);

  let sudahHilang = false;
  function hilangkanToast() {
    if (sudahHilang) return;
    sudahHilang = true;
    toast.classList.remove("show");
    setTimeout(function () {
      toast.remove();
    }, 300);
  }

  toast.addEventListener("click", function () {
    if (typeof onKlik === "function") onKlik();
    hilangkanToast();
  });

  requestAnimationFrame(function () {
    toast.classList.add("show");
  });

  setTimeout(hilangkanToast, 6000);
}

function mainkanSuaraNotif() {
  try {
    const audio = new Audio("/assets/audio/notif.mp3");
    audio.volume = 1.0; // atur volume 0.0 - 1.0
    audio.play().catch(function (err) {
      // Browser kadang blokir autoplay sebelum ada interaksi user
      console.warn("Gagal mainkan suara notif:", err);
    });
  } catch (err) {
    // Toast visual tetap muncul walau suara gagal
  }
}

// Suara khusus notifikasi "Pembayaran masuk" — beda dari "ding" biasa
// di atas. Path filenya sudah disiapkan di sini:
//
//     assets/audio/ching.mp3
//
// Tinggal taruh file suara "cha-ching" kasir kamu di path itu (nama
// file HARUS persis "ching.mp3"). Selama filenya belum ada / gagal
// dimuat, fungsi ini otomatis fallback ke suara "cha-ching" sintesis
// (dibuat langsung lewat Web Audio API, bukan file) biar notifikasi
// tetap ada bunyinya walau file belum di-upload.
function mainkanSuaraChing() {
  try {
    const audio = new Audio("/assets/audio/ching.mp3");
    audio.volume = 1.0; // atur volume 0.0 - 1.0
    let sudahFallback = false;

    audio.addEventListener("error", function () {
      if (sudahFallback) return;
      sudahFallback = true;
      mainkanSuaraChingSintesis();
    });

    audio.play().catch(function () {
      // Browser blokir autoplay, atau file belum ada/gagal dimuat
      if (sudahFallback) return;
      sudahFallback = true;
      mainkanSuaraChingSintesis();
    });
  } catch (err) {
    mainkanSuaraChingSintesis();
  }
}

// Fallback suara "cha-ching" sintesis (dua nada pendek naik ala mesin
// kasir), dipakai selama assets/audio/ching.mp3 belum di-upload.
function mainkanSuaraChingSintesis() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const mulai = ctx.currentTime;

    function nada(frekuensi, jedaMulai, durasi, volume) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = frekuensi;
      gain.gain.setValueAtTime(0, mulai + jedaMulai);
      gain.gain.linearRampToValueAtTime(volume, mulai + jedaMulai + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, mulai + jedaMulai + durasi);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(mulai + jedaMulai);
      osc.stop(mulai + jedaMulai + durasi);
    }

    // "cha-ching": nada pendek lalu nada tinggi yang berdenting lebih lama
    nada(1046.5, 0, 0.12, 0.3); // C6
    nada(1567.98, 0.09, 0.4, 0.3); // G6
  } catch (err) {
    // Toast visual tetap muncul walau suara gagal
  }
}

// ============================================================
// Panel riwayat notifikasi (lonceng di topbar + sidepan kanan)
// ============================================================
// Daftar notifikasi disimpan di memory doang (reset kalau halaman
// di-refresh) — sama seperti toast, cuma buat sesi selama dashboard
// ini kebuka. Setiap pesanan baru masuk ke sini bareng toast-nya.
let daftarNotifikasi = [];
let elemenPanel = null;

function initPanelNotifikasi(onKlikPesanan) {
  const btnLonceng = document.getElementById("btnNotifLonceng");
  if (!btnLonceng) return; // halaman ini nggak punya lonceng, skip

  if (!elemenPanel) {
    elemenPanel = buatElemenPanel(onKlikPesanan);
  }

  btnLonceng.addEventListener("click", function () {
    bukaPanelNotifikasi();
  });
}

function buatElemenPanel(onKlikPesanan) {
  const overlay = document.createElement("div");
  overlay.className = "overlay-panel-notif";
  overlay.id = "overlayPanelNotif";

  const panel = document.createElement("aside");
  panel.className = "panel-notif-pesanan";
  panel.id = "panelNotifPesanan";
  panel.innerHTML =
    '<div class="panel-notif-header">' +
    "<h2>Notifikasi Pesanan</h2>" +
    '<div class="panel-notif-header-aksi">' +
    '<button type="button" class="btn-hapus-semua-notif" id="btnHapusSemuaNotif">Hapus semua</button>' +
    '<button type="button" class="btn-tutup-panel-notif" id="btnTutupPanelNotif" aria-label="Tutup"><i class="fa-solid fa-xmark"></i></button>' +
    "</div>" +
    "</div>" +
    '<div class="panel-notif-list" id="panelNotifList"></div>';

  document.body.appendChild(overlay);
  document.body.appendChild(panel);

  overlay.addEventListener("click", tutupPanelNotifikasi);
  panel
    .querySelector("#btnTutupPanelNotif")
    .addEventListener("click", tutupPanelNotifikasi);
  panel
    .querySelector("#btnHapusSemuaNotif")
    .addEventListener("click", function () {
      if (daftarNotifikasi.length === 0) return;
      if (!confirm("Hapus semua notifikasi?")) return;
      daftarNotifikasi = [];
      renderDaftarNotifikasi(onKlikPesanan);
      perbaruiBadgeLonceng();
    });

  renderDaftarNotifikasi(onKlikPesanan);
  return panel;
}

function bukaPanelNotifikasi() {
  document.getElementById("overlayPanelNotif").classList.add("show");
  document.getElementById("panelNotifPesanan").classList.add("show");
}

function tutupPanelNotifikasi() {
  document.getElementById("overlayPanelNotif").classList.remove("show");
  document.getElementById("panelNotifPesanan").classList.remove("show");
}

function tambahKeDaftarNotifikasi(pesananId, judul, isi, onKlikPesanan, jenis) {
  daftarNotifikasi.unshift({
    notifId: "n_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    pesananId: pesananId,
    judul: judul,
    isi: isi,
    waktu: new Date(),
    jenis: jenis || "pesanan", // "pesanan" | "pembayaran"
  });

  renderDaftarNotifikasi(onKlikPesanan);
  perbaruiBadgeLonceng();

  // Kasih efek "denting" kecil di ikon lonceng biar keliatan ada yang baru masuk
  const btnLonceng = document.getElementById("btnNotifLonceng");
  if (btnLonceng) {
    btnLonceng.classList.remove("berdenting");
    void btnLonceng.offsetWidth; // trik restart animasi CSS
    btnLonceng.classList.add("berdenting");
  }
}

function perbaruiBadgeLonceng() {
  const badge = document.getElementById("badgeNotifLonceng");
  if (!badge) return;
  const jumlah = daftarNotifikasi.length;
  if (jumlah === 0) {
    badge.hidden = true;
    return;
  }
  badge.hidden = false;
  badge.textContent = jumlah > 9 ? "9+" : String(jumlah);
}

function formatWaktuNotif(tanggal) {
  const detikLalu = Math.floor((Date.now() - tanggal.getTime()) / 1000);
  if (detikLalu < 60) return "Baru saja";
  if (detikLalu < 3600) return Math.floor(detikLalu / 60) + " menit lalu";
  return tanggal.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderDaftarNotifikasi(onKlikPesanan) {
  const list = document.getElementById("panelNotifList");
  if (!list) return;

  if (daftarNotifikasi.length === 0) {
    list.innerHTML =
      '<div class="panel-notif-kosong">' +
      '<i class="fa-regular fa-bell-slash"></i>' +
      "<span>Belum ada notifikasi pesanan.</span>" +
      "</div>";
    return;
  }

  list.innerHTML = "";
  daftarNotifikasi.forEach(function (n) {
    list.appendChild(buatItemNotifikasi(n, onKlikPesanan));
  });
}

function buatItemNotifikasi(n, onKlikPesanan) {
  const jenisPembayaran = n.jenis === "pembayaran";
  const wrap = document.createElement("div");
  wrap.className = "item-notif-pesanan";
  wrap.dataset.notifId = n.notifId;
  wrap.innerHTML =
    '<div class="item-notif-hapus-bg"><i class="fa-solid fa-trash"></i></div>' +
    '<div class="item-notif-konten" tabindex="0">' +
    '<div class="item-notif-ikon' +
    (jenisPembayaran ? " item-notif-ikon-pembayaran" : "") +
    '"><i class="fa-solid ' +
    (jenisPembayaran ? "fa-sack-dollar" : "fa-mug-hot") +
    '"></i></div>' +
    '<div class="item-notif-teks">' +
    "<strong>" +
    n.judul +
    "</strong>" +
    "<span>" +
    n.isi +
    "</span>" +
    '<span class="item-notif-waktu">' +
    formatWaktuNotif(n.waktu) +
    "</span>" +
    "</div>" +
    '<button type="button" class="btn-hapus-item-notif" aria-label="Hapus notifikasi ini"><i class="fa-solid fa-xmark"></i></button>' +
    "</div>";

  const konten = wrap.querySelector(".item-notif-konten");
  const btnHapus = wrap.querySelector(".btn-hapus-item-notif");

  // Klik notifikasi -> buka detail pesanan (kecuali klik tombol hapus)
  konten.addEventListener("click", function () {
    tutupPanelNotifikasi();
    bukaPesananDiklik(n.pesananId, onKlikPesanan);
  });
  btnHapus.addEventListener("click", function (e) {
    e.stopPropagation();
    hapusSatuNotifikasi(n.notifId, onKlikPesanan);
  });

  pasangGeserHapus(wrap, konten, function () {
    hapusSatuNotifikasi(n.notifId, onKlikPesanan);
  });

  return wrap;
}

function hapusSatuNotifikasi(notifId, onKlikPesanan) {
  daftarNotifikasi = daftarNotifikasi.filter(function (n) {
    return n.notifId !== notifId;
  });
  renderDaftarNotifikasi(onKlikPesanan);
  perbaruiBadgeLonceng();
}

// ------------------------------------------------------------
// Swipe (geser) buat hapus notifikasi, ala notifikasi HP.
// Dipasang pakai Pointer Events biar jalan di mobile (jari) &
// desktop (mouse) sekaligus.
// ------------------------------------------------------------
function pasangGeserHapus(wrapEl, kontenEl, onHapus) {
  const AMBANG_HAPUS = 90; // px geser minimal buat kehapus
  let mulaiX = 0;
  let posisiX = 0;
  let sedangGeser = false;
  let sudahDihapus = false;

  kontenEl.addEventListener("pointerdown", function (e) {
    // Cuma mulai geser kalau bukan klik tombol hapus
    if (e.target.closest(".btn-hapus-item-notif")) return;
    sedangGeser = true;
    mulaiX = e.clientX;
    kontenEl.classList.add("geser");
    kontenEl.setPointerCapture(e.pointerId);
  });

  kontenEl.addEventListener("pointermove", function (e) {
    if (!sedangGeser) return;
    posisiX = Math.min(0, e.clientX - mulaiX); // cuma boleh geser ke kiri
    kontenEl.style.transform = "translateX(" + posisiX + "px)";
  });

  function selesaiGeser() {
    if (!sedangGeser) return;
    sedangGeser = false;
    kontenEl.classList.remove("geser");

    if (Math.abs(posisiX) > AMBANG_HAPUS && !sudahDihapus) {
      sudahDihapus = true;
      kontenEl.classList.add("hilang");
      wrapEl.style.maxHeight = wrapEl.offsetHeight + "px";
      requestAnimationFrame(function () {
        wrapEl.style.transition =
          "max-height 0.25s ease 0.1s, margin 0.25s ease 0.1s";
        wrapEl.style.maxHeight = "0px";
        wrapEl.style.marginBottom = "0px";
      });
      setTimeout(onHapus, 260);
    } else {
      kontenEl.style.transform = "translateX(0)";
    }
    posisiX = 0;
  }

  kontenEl.addEventListener("pointerup", selesaiGeser);
  kontenEl.addEventListener("pointercancel", selesaiGeser);
}
