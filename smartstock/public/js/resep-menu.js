// resep-menu.js
// ============================================================
// Halaman Resep & Menu (PHASE 6): daftar menu, atur resep,
// HPP, margin, estimasi porsi, dan riwayat versi resep.
//
// DAFTAR MENU punya dua jalur masuk (khusus owner):
//   1. "Sinkronkan dari Roadside" (juga berjalan OTOMATIS sekali saat owner
//      membuka halaman ini kalau ada perubahan di Roadside): menyalin daftar menu dari project
//      roadside-angkringan, koleksi "Menu" (HANYA DIBACA, SmartStock tidak
//      pernah menulis ke Roadside). Hasil salinan terakhir disimpan di
//      shops/{shopId}/settings/roadsideMenuSync, jadi daftar di halaman ini
//      baru berubah kalau owner menekan tombol sinkron lagi. Nama, kategori,
//      dan harga menu Roadside tidak bisa diubah di sini (sumbernya Roadside).
//   2. "Tambah Menu Manual": menu yang tidak ada di Roadside. Nama, kategori,
//      harga jual, dan resep diisi sendiri (manual: true, roadsideId: "").
// Setelah menu tampil, owner tinggal mengatur RESEP (bahan + takaran).
//
// Penghubung: dokumen resep di SmartStock memakai ID yang SAMA dengan
// dokumen Menu di Roadside (menus/{idMenuRoadside}) + field roadsideId.
// Menu lama yang dulu dibuat manual (tanpa penanda manual) dicocokkan lewat
// nama saat sinkron, lalu otomatis tersambung.
//
// Kenapa daftar hasil sinkron tidak ditulis sebagai dokumen di "menus":
// aturan Firestore mewajibkan dokumen menu punya resep minimal 1 bahan,
// dan halaman lain (Laporan, Stock Usage) menganggap semua dokumen di
// "menus" adalah menu yang sudah punya resep.
//
// Data di Firestore (project smart-stok):
//
//   shops/{shopId}/menus/{menuId}
//     roadsideId       <- ID dokumen di Roadside /Menu ("" untuk menu manual)
//     manual           <- true untuk menu yang ditambah manual di SmartStock
//     nama, kategori, hargaJual  <- salinan terakhir dari Roadside, aktif,
//     versi            <- nomor versi resep yang sedang berlaku (mulai 1)
//     suhu             <- "Panas" | "Dingin" | "Panas & Dingin" (salinan dari
//                         Roadside; menu manual diisi owner)
//     resep            <- resep PANAS (menu yang hanya Dingin: resep Dingin)
//     resepDingin      <- resep LENGKAP Dingin, takarannya sendiri
//     resepTerpisah    <- true: resepDingin = resep lengkap (bukan tambahan).
//                         Menu lama (tanpa penanda ini) memakai cara lama:
//                         resep dasar + tambahan Dingin. Begitu resepnya
//                         disimpan ulang dari halaman ini, otomatis diubah
//                         ke resep terpisah tanpa mengubah takaran.
//     hargaDingin      <- salinan harga Dingin dari Roadside (0 = sama dengan
//                         hargaJual)
//
// Daftar di halaman ini per VARIAN (menu x suhu): Cappuccino Panas dan
// Cappuccino Dingin tampil sebagai dua baris dengan harga, HPP, margin,
// dan porsi masing-masing. Kategori (dan urutannya) dibaca dari koleksi
// Kategori di Roadside, jadi kategori baru seperti Dessert langsung ikut.
//     resep            <- [{ bahanId, nama, satuan, jumlah }]  jumlah = SATUAN DASAR
//     bahanIds         <- daftar bahanId (untuk cek "bahan dipakai di resep")
//     createdAt, updatedAt, createdBy, updatedBy
//
//   shops/{shopId}/menus/{menuId}/versions/v{n}     <- snapshot, TIDAK bisa diubah
//     versi, resep (+ hargaPerSatuan saat itu), hpp, hargaJual,
//     catatan, createdAt, createdBy
//
// Aturan penting:
// - Versi baru dibuat HANYA kalau bahan/takaran resep berubah. Mengubah
//   nama, kategori, harga jual, atau status tidak menaikkan versi.
// - Menu dan versinya ditulis dalam satu batch (atomik). Karena dokumen
//   versi tidak boleh diubah, dua perubahan bersamaan ke versi yang sama
//   akan ditolak sehingga tidak ada versi yang tertimpa.
// - Owner bisa MENGHAPUS menu + resep (beserta semua versinya) dari
//   SmartStock. Yang terhapus hanya data di project smart-stok; menu di
//   Roadside tidak disentuh. Menu Roadside yang dihapus dicatat di
//   settings/roadsideMenuSync.dikecualikan supaya tidak muncul lagi saat
//   sinkron (bisa dipulihkan lewat tombol \"Pulihkan\"). Catatan pemakaian
//   lama tetap aman karena menyimpan salinan nama, versi, dan bahannya.
// - Hanya owner yang boleh tambah/ubah/hapus (dijaga Firestore Rules).
// ============================================================

import { lindungiHalaman } from "./core/auth-guard.js";
import { renderShell, tampilkanToast } from "./core/layout.js";
import { db, dbRoadside } from "./core/firebase-config.js";
import {
  collection,
  doc,
  getDoc,
  setDoc,
  arrayUnion,
  onSnapshot,
  getDocs,
  query,
  orderBy,
  writeBatch,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { rp, num, qty, tanggalPanjang } from "./core/format.js";
import {
  buatPetaBahan,
  hitungHPP,
  hitungMargin,
  kelasMargin,
  estimasiPorsi,
  resepBerubah,
  menuResepBerubah,
  resepEfektif,
  hitungHPPMenu,
  dinginIkutPanas,
} from "./core/resep.js";

// ============================================================
// KONFIGURASI
// ============================================================

const SATUAN_VALID = ["g", "ml", "pcs"];
const AMBANG_PORSI_TIPIS = 10; // porsi di bawah ini = status "Menipis"
const MAKS_BARIS_RESEP = 30;
const MAKS_JUMLAH = 1000000;

// ============================================================
// STATE
// ============================================================

let bahanSemua = [];
let petaBahan = new Map();
let menuSemua = []; // gabungan: menu Roadside + resep SmartStock
let menuRoadside = []; // LIVE dari Roadside /Menu (dipakai untuk tombol sinkron)
let menuTersinkron = []; // salinan Roadside hasil sinkron terakhir (yang ditampilkan)
let waktuSinkron = null; // Date sinkron terakhir
let resepDocs = []; // dari smart-stok shops/{shopId}/menus
let bahanMuat = false;
let menuMuat = false; // menu Roadside (live) sudah dimuat
let roadsideGalat = false; // menu Roadside live gagal dibaca
let resepMuat = false; // dokumen resep SmartStock sudah dimuat
let sinkronMuat = false; // salinan hasil sinkron sudah dimuat
let sedangSinkron = false;
let autoSinkronSudah = false; // sinkron menu otomatis hanya sekali per pembukaan halaman
let menuDikecualikan = new Set(); // ID menu Roadside yang dihapus dari SmartStock
let sedangHapus = false;
let galatMuat = null;
let kategoriRoadside = []; // LIVE dari Roadside /Kategori: [{ nama, ikon, urutan }]
let kategoriTersimpan = []; // salinan kategori di dokumen sinkron (cadangan)

let uid = null;
let shopId = null;
let adalahOwner = false;
let koleksiMenu = null;

const filter = {
  q: "",
  kategori: "",
  suhu: "", // "" | "Panas" | "Dingin"
  urut: "nama",
  belumResep: false,
};

// State form
let idEdit = null; // null = mode tambah
let menuEdit = null; // salinan menu yang sedang diedit
let barisResep = []; // resep PANAS: [{ k, bahanId, jumlah(string) }]
let barisDingin = []; // resep DINGIN lengkap, bentuk sama
let tabResep = "dasar"; // tab yang sedang dibuka di form: "dasar" (Panas) | "dingin"
let penghitungBaris = 0;
let idDetailTerbuka = null;

// ============================================================
// HELPER
// ============================================================

const $ = (id) => document.getElementById(id);

// Data utama halaman sudah siap ditampilkan. Menu Roadside LIVE sengaja
// tidak ikut dihitung: halaman tetap jalan dari salinan sinkron walau
// Roadside sedang tidak terbaca.
function dataSiap() {
  return bahanMuat && resepMuat && sinkronMuat;
}

function esc(teks) {
  return String(teks)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function bulat(n, desimal) {
  const p = Math.pow(10, desimal);
  return Math.round(n * p) / p;
}

function rpFleksibel(n) {
  return Math.abs(n - Math.round(n)) < 1e-9 ? rp(n) : "Rp " + num(n, 2);
}

// 18 -> "18 g", 0.5 -> "0,5 g"
function teksJumlah(jumlah, satuan) {
  return num(jumlah, Number.isInteger(jumlah) ? 0 : 2) + " " + satuan;
}

function teksPersen(p) {
  return p === null || p === undefined ? "–" : num(p, 1) + "%";
}

function bandingNama(a, b) {
  return a.nama.localeCompare(b.nama, "id", { sensitivity: "base" });
}

function tanggalDariTs(ts) {
  return ts && typeof ts.toDate === "function"
    ? tanggalPanjang(ts.toDate())
    : "–";
}

function bacaAngka(el) {
  if (el.value.trim() === "") return NaN;
  return parseFloat(el.value);
}

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
    currentStock: Number(x.currentStock) || 0,
    hargaPerSatuan: Number(x.hargaPerSatuan) || 0,
    aktif: x.aktif !== false,
  };
}

// Satu dokumen Menu dari Roadside (hanya dibaca)
function bacaMenuRoadside(d) {
  const x = d.data();
  return {
    rid: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    kategori: String(x.kategori || "Lainnya"),
    hargaJual: Number(x.harga) || 0,
    hargaDingin: Number(x.hargaDingin) > 0 ? Number(x.hargaDingin) : 0,
    suhu: String(x.suhu || "Panas"),
    gambar: String(x.gambar || ""),
    urutan: x.urutan != null ? Number(x.urutan) : 0,
    soldOut: x.status === "sold-out",
  };
}

// Satu item di salinan sinkron (shops/{shopId}/settings/roadsideMenuSync)
function bacaItemSinkron(x) {
  return {
    rid: String((x && x.rid) || ""),
    nama: String((x && x.nama) || "(tanpa nama)"),
    kategori: String((x && x.kategori) || "Lainnya"),
    hargaJual: Number(x && x.hargaJual) || 0,
    hargaDingin: Number(x && x.hargaDingin) > 0 ? Number(x.hargaDingin) : 0,
    suhu: String((x && x.suhu) || "Panas"),
    gambar: String((x && x.gambar) || ""),
    urutan: x && x.urutan != null ? Number(x.urutan) || 0 : 0,
    soldOut: !!(x && x.soldOut),
  };
}

// Satu dokumen resep dari SmartStock
function bacaResepDoc(d) {
  const x = d.data();
  return {
    docId: d.id,
    roadsideId: String(x.roadsideId || ""),
    manual: x.manual === true,
    contoh: x.contoh === true,
    nama: String(x.nama || ""),
    kategori: String(x.kategori || ""),
    hargaJual: Number(x.hargaJual) || 0,
    aktif: x.aktif !== false,
    versi: Number(x.versi) || 1,
    hargaDingin: Number(x.hargaDingin) > 0 ? Number(x.hargaDingin) : 0,
    suhu: String(x.suhu || ""),
    resep: bacaItemResep(x.resep),
    resepDingin: bacaItemResep(x.resepDingin),
    resepTerpisah: x.resepTerpisah === true,
  };
}

// Daftar item resep dari Firestore -> bentuk rapi (kosong kalau tidak ada)
function bacaItemResep(daftar) {
  return Array.isArray(daftar)
    ? daftar.map(function (it) {
        return {
          bahanId: String((it && it.bahanId) || ""),
          nama: String((it && it.nama) || ""),
          satuan: SATUAN_VALID.includes(it && it.satuan) ? it.satuan : "g",
          jumlah: Number(it && it.jumlah) || 0,
        };
      })
    : [];
}

function kunciNama(t) {
  return String(t || "")
    .trim()
    .toLowerCase();
}

// Cari dokumen resep untuk satu menu Roadside.
// Urutan pencocokan: roadsideId -> ID dokumen sama -> nama sama.
// Menu manual baru (manual: true) tidak pernah dicocokkan lewat nama,
// supaya tidak "dicaplok" menu Roadside yang kebetulan namanya sama.
function cocokkanDokumen(r, kandidat, terpakai) {
  let dok = kandidat.find(
    (d) => d.roadsideId === r.rid && !terpakai.has(d.docId),
  );
  if (!dok)
    dok = kandidat.find(
      (d) => !d.roadsideId && d.docId === r.rid && !terpakai.has(d.docId),
    );
  if (!dok)
    dok = kandidat.find(
      (d) =>
        !d.roadsideId &&
        !d.manual &&
        kunciNama(d.nama) === kunciNama(r.nama) &&
        !terpakai.has(d.docId),
    );
  return dok || null;
}

// Gabungkan salinan menu Roadside (hasil sinkron) dengan resep SmartStock.
// Dokumen resep yang tidak cocok dengan salinan tetap ditampilkan:
//   - menu manual           -> bisa diedit penuh
//   - menu Roadside yang belum tercatat di salinan sinkron -> tetap bisa
//     diedit resepnya, memakai nama/harga salinan di dokumennya
//   - menu yang sudah dihapus di Roadside / menu contoh -> yatim (hanya lihat)
function gabungkanMenu() {
  const terpakai = new Set();
  // Menu contoh tidak pernah dicocokkan dengan menu Roadside
  const kandidat = resepDocs.filter((d) => !d.contoh);
  const liveSiap = menuMuat && !roadsideGalat;
  const adaDiLive = new Set(menuRoadside.map((r) => r.rid));

  const gabungan = menuTersinkron.map(function (r) {
    const dok = cocokkanDokumen(r, kandidat, terpakai);
    if (dok) terpakai.add(dok.docId);
    return {
      id: r.rid,
      docId: dok ? dok.docId : null,
      roadsideId: r.rid,
      yatim: false,
      manual: false,
      hilangDiRoadside: liveSiap && !adaDiLive.has(r.rid),
      nama: r.nama,
      kategori: r.kategori,
      hargaJual: r.hargaJual,
      hargaDingin: r.hargaDingin,
      suhu: r.suhu,
      gambar: r.gambar,
      urutan: r.urutan,
      soldOut: r.soldOut,
      aktif: true,
      adaResep: !!dok && dok.resep.length > 0,
      versi: dok ? dok.versi : 0,
      resep: dok ? dok.resep : [],
      resepDingin: dok ? dok.resepDingin : [],
      resepTerpisah: dok ? dok.resepTerpisah : false,
    };
  });

  resepDocs.forEach(function (d) {
    if (terpakai.has(d.docId)) return;
    const dariRoadside = !d.contoh && !!d.roadsideId;
    const hilang = dariRoadside && liveSiap && !adaDiLive.has(d.roadsideId);
    gabungan.push({
      id: "x-" + d.docId,
      docId: d.docId,
      roadsideId: d.roadsideId,
      yatim: d.contoh || hilang,
      contoh: d.contoh,
      manual: !d.contoh && !d.roadsideId,
      hilangDiRoadside: hilang,
      nama: d.nama || "(tanpa nama)",
      kategori: d.kategori || "Lainnya",
      hargaJual: d.hargaJual,
      hargaDingin: d.hargaDingin,
      suhu: d.suhu || "Panas",
      gambar: "",
      urutan: 99999,
      soldOut: false,
      aktif: d.aktif,
      adaResep: d.resep.length > 0,
      versi: d.versi,
      resep: d.resep,
      resepDingin: d.resepDingin,
      resepTerpisah: d.resepTerpisah,
    });
  });
  menuSemua = gabungan;
}

// ============================================================
// SINKRONISASI DARI ROADSIDE
// ============================================================

function refSinkron() {
  return doc(db, "shops", shopId, "settings", "roadsideMenuSync");
}

// Menu Roadside live tanpa menu yang sudah dihapus dari SmartStock
function roadsideAktif() {
  return menuRoadside.filter((r) => !menuDikecualikan.has(r.rid));
}

// Hitung selisih antara Roadside (live) dan salinan terakhir.
// Yang dibandingkan hanya nama, kategori, dan harga (panas + dingin): itu yang dipakai
// SmartStock. Status sold out / foto / urutan sering berubah dan tidak
// perlu memunculkan angka di tombol (tetap ikut tersalin saat sinkron).
function hitungSelisihSinkron() {
  const lama = new Map(menuTersinkron.map((x) => [x.rid, x]));
  const baru = new Map(roadsideAktif().map((x) => [x.rid, x]));
  let tambah = 0;
  let ubah = 0;
  let hapus = 0;
  baru.forEach(function (v, k) {
    const l = lama.get(k);
    if (!l) tambah += 1;
    else if (
      l.nama !== v.nama ||
      l.kategori !== v.kategori ||
      l.hargaJual !== v.hargaJual ||
      (l.hargaDingin || 0) !== (v.hargaDingin || 0) ||
      (l.suhu || "Panas") !== (v.suhu || "Panas")
    )
      ubah += 1;
  });
  lama.forEach(function (v, k) {
    if (!baru.has(k)) hapus += 1;
  });
  return {
    tambah: tambah,
    ubah: ubah,
    hapus: hapus,
    total: tambah + ubah + hapus,
  };
}

function teksWaktuSinkron(d) {
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Tombol di kepala halaman + info sinkron terakhir
function renderKepalaAksi() {
  const btn = $("btnSinkron");
  const badge = $("badgeSinkron");
  btn.hidden = !adalahOwner;
  $("btnManual").hidden = !adalahOwner;

  const live = menuMuat && !roadsideGalat;
  btn.disabled = sedangSinkron || !live || !dataSiap();
  btn.title = roadsideGalat
    ? "Menu Roadside belum bisa dibaca. Cek koneksi internet lalu muat ulang halaman."
    : "";

  const selisih = live ? hitungSelisihSinkron() : null;
  const ada = !!selisih && selisih.total > 0;
  // badge tidak ada sementara tombol menampilkan "Menyinkronkan..."
  if (badge) {
    badge.hidden = !ada;
    if (ada) badge.textContent = selisih.total;
  }

  let info = "";
  if (!sinkronMuat) info = "";
  else if (waktuSinkron)
    info = "Terakhir sinkron: " + teksWaktuSinkron(waktuSinkron);
  else if (menuTersinkron.length > 0)
    info = "Sudah pernah sinkron dari Roadside.";
  else info = "Belum pernah sinkron dari Roadside.";
  if (ada)
    info += " · " + selisih.total + " perubahan di Roadside belum disalin";
  if (roadsideGalat) info += " · Roadside tidak terbaca";
  if (menuDikecualikan.size > 0)
    info += " · " + menuDikecualikan.size + " menu Roadside disembunyikan";
  $("infoSinkron").textContent = info;
  $("btnPulihkan").hidden = !adalahOwner || menuDikecualikan.size === 0;
}

async function sinkronkanDariRoadside() {
  if (!adalahOwner || sedangSinkron) return;
  if (!dataSiap()) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!menuMuat || roadsideGalat) {
    tampilkanToast(
      "Menu Roadside belum bisa dibaca. Cek koneksi internet lalu muat ulang halaman.",
    );
    return;
  }
  if (roadsideAktif().length === 0 && menuTersinkron.length === 0) {
    tampilkanToast("Belum ada menu di Roadside untuk disinkronkan.");
    return;
  }

  sedangSinkron = true;
  const btn = $("btnSinkron");
  const teksAsli = btn.innerHTML;
  btn.innerHTML =
    '<i class="fa-solid fa-spinner fa-spin"></i> Menyinkronkan...';
  renderKepalaAksi();

  try {
    const sumber = roadsideAktif();
    const selisih = hitungSelisihSinkron();

    // 1. Menu yang sudah punya resep: perbarui salinan nama/kategori/harga
    //    jual (dan sambungkan roadsideId untuk menu lama yang dicocokkan
    //    lewat nama). Resep & versi TIDAK disentuh.
    const kandidat = resepDocs.filter((d) => !d.contoh);
    const terpakai = new Set();
    const perbarui = [];
    sumber.forEach(function (r) {
      const dok = cocokkanDokumen(r, kandidat, terpakai);
      if (!dok) return;
      terpakai.add(dok.docId);
      const hargaJual = bulat(r.hargaJual, 2);
      const hargaDingin = bulat(r.hargaDingin || 0, 2);
      const beda =
        dok.roadsideId !== r.rid ||
        dok.nama !== r.nama ||
        dok.kategori !== r.kategori ||
        dok.hargaJual !== hargaJual ||
        (dok.hargaDingin || 0) !== hargaDingin ||
        (dok.suhu || "") !== (r.suhu || "Panas");
      if (!beda) return;
      // Batas yang sama dengan aturan Firestore; kalau lewat, lewati saja
      if (r.nama.length < 2 || r.nama.length > 80 || r.kategori.length > 30)
        return;
      perbarui.push({
        docId: dok.docId,
        data: {
          roadsideId: r.rid,
          nama: r.nama,
          kategori: r.kategori,
          hargaJual: hargaJual,
          hargaDingin: hargaDingin,
          suhu: r.suhu || "Panas",
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        },
      });
    });

    for (let i = 0; i < perbarui.length; i += 400) {
      const batch = writeBatch(db);
      perbarui.slice(i, i + 400).forEach(function (u) {
        batch.update(doc(koleksiMenu, u.docId), u.data);
      });
      await batch.commit();
    }

    // 2. Simpan salinan daftar menu Roadside (dilakukan terakhir, jadi
    //    kalau langkah 1 gagal, sinkron bisa diulang dari awal)
    await setDoc(
      refSinkron(),
      {
        items: sumber.map(function (r) {
          return {
            rid: r.rid,
            nama: r.nama,
            kategori: r.kategori,
            hargaJual: r.hargaJual,
            hargaDingin: r.hargaDingin || 0,
            suhu: r.suhu || "Panas",
            gambar: r.gambar,
            urutan: r.urutan,
            soldOut: r.soldOut,
          };
        }),
        jumlah: sumber.length,
        // Kategori Roadside ikut disalin: dipakai kalau Roadside sedang
        // tidak terbaca, supaya filter kategori tetap lengkap.
        kategori: kategoriRoadside.map((k) => ({
          nama: k.nama,
          ikon: k.ikon,
          urutan: k.urutan,
        })),
        syncedAt: serverTimestamp(),
        syncedBy: uid,
      },
      { merge: true },
    ); // merge: daftar "dikecualikan" tidak ikut tertimpa

    const bagian = [];
    if (selisih.tambah) bagian.push(selisih.tambah + " menu baru");
    if (selisih.ubah) bagian.push(selisih.ubah + " diperbarui");
    if (selisih.hapus) bagian.push(selisih.hapus + " dihapus dari daftar");
    tampilkanToast(
      bagian.length
        ? "Sinkronisasi selesai: " + bagian.join(", ") + "."
        : "Sudah sinkron, tidak ada perubahan di Roadside.",
    );
  } catch (err) {
    console.error("Gagal sinkron dari Roadside:", err);
    tampilkanToast(pesanGalatFirebase(err));
  } finally {
    sedangSinkron = false;
    btn.innerHTML = teksAsli;
    renderKepalaAksi();
  }
}

// ============================================================
// SUHU (Panas / Dingin) + VARIAN
// ============================================================

// Suhu yang dijual satu menu. Sama dengan aturan Roadside
// (js/suhu-menu.js): "Dingin" -> Dingin saja; "Panas & Dingin" atau punya
// harga Dingin -> keduanya; selain itu Panas saja.
function suhuTersedia(m) {
  const s = String((m && m.suhu) || "")
    .trim()
    .toLowerCase();
  if (s === "dingin") return ["Dingin"];
  if (s === "panas & dingin" || Number(m && m.hargaDingin) > 0)
    return ["Panas", "Dingin"];
  return ["Panas"];
}

// Harga jual menurut suhu: Dingin memakai harga Dingin kalau ada.
function hargaSuhu(m, suhu) {
  return suhu === "Dingin" && Number(m.hargaDingin) > 0
    ? Number(m.hargaDingin)
    : m.hargaJual;
}

function htmlChipSuhu(suhu) {
  const dingin = suhu === "Dingin";
  return (
    '<span class="chip-suhu ' +
    (dingin ? "dingin" : "panas") +
    '"><i class="fa-solid ' +
    (dingin ? "fa-snowflake" : "fa-fire") +
    '"></i> ' +
    suhu +
    "</span>"
  );
}

// Semua angka satu varian (menu x suhu)
function analisisVarian(m, suhu) {
  const resep = m.docId ? resepEfektif(m, suhu) : [];
  const harga = hargaSuhu(m, suhu);
  const hpp = hitungHPP(resep, petaBahan);
  return {
    suhu: suhu,
    harga: harga,
    resep: resep,
    hpp: hpp,
    margin: hitungMargin(harga, hpp.total),
    porsi: estimasiPorsi(resep, petaBahan),
    adaResep: resep.length > 0,
    // Menu Panas & Dingin yang resep Dinginnya belum diatur sendiri
    ikutPanas:
      suhu === "Dingin" &&
      suhuTersedia(m).length > 1 &&
      resep.length > 0 &&
      dinginIkutPanas(m),
  };
}

// Daftar varian untuk tabel: satu baris per menu per suhu
function semuaVarian() {
  const hasil = [];
  menuSemua.forEach(function (m) {
    suhuTersedia(m).forEach(function (s) {
      hasil.push({
        key: m.id + "|" + s,
        m: m,
        suhu: s,
        a: analisisVarian(m, s),
      });
    });
  });
  return hasil;
}

function statusMenu(m, a) {
  if (m.contoh) return { kelas: "abu", teks: "Contoh data" };
  if (m.yatim) return { kelas: "abu", teks: "Tidak ada di Roadside" };
  if (!a.adaResep) return { kelas: "abu", teks: "Belum ada resep" };
  if (!m.aktif) return { kelas: "abu", teks: "Nonaktif" };
  if (a.porsi.porsi <= 0) return { kelas: "danger", teks: "Tidak bisa dibuat" };
  if (a.ikutPanas) return { kelas: "warn", teks: "Ikut resep Panas" };
  if (a.porsi.porsi < AMBANG_PORSI_TIPIS)
    return { kelas: "warn", teks: "Menipis" };
  return { kelas: "ok", teks: "Aman" };
}

function teksPembatas(p) {
  if (!p.pembatas) return "";
  if (p.alasan === "nonaktif") return p.pembatas + " (nonaktif)";
  if (p.alasan === "hilang") return p.pembatas + " (tidak ditemukan)";
  if (p.alasan === "habis") return p.pembatas + " habis";
  return "dibatasi " + p.pembatas;
}

function pesanGalatFirebase(err) {
  if (err && err.code === "permission-denied") {
    return "Tidak bisa menyimpan. Hanya owner yang boleh mengubah resep, atau resep ini baru saja diubah di tempat lain. Muat ulang halaman lalu coba lagi.";
  }
  if (err && err.code === "unavailable") {
    return "Koneksi bermasalah. Cek internet lalu coba lagi.";
  }
  return "Gagal menyimpan. Coba lagi sebentar lagi.";
}

// ============================================================
// FILTER + URUTAN
// ============================================================

// Kategori: daftar + urutan dari Roadside (koleksi Kategori), lalu
// kategori lain yang dipakai menu (mis. menu manual) di belakangnya.
function sumberKategori() {
  return kategoriRoadside.length ? kategoriRoadside : kategoriTersimpan;
}

function semuaKategori() {
  const hasil = sumberKategori().map((k) => k.nama);
  const ada = new Set(hasil);
  const lain = [];
  menuSemua.forEach(function (m) {
    if (m.kategori && !ada.has(m.kategori)) {
      ada.add(m.kategori);
      lain.push(m.kategori);
    }
  });
  lain.sort((a, b) => a.localeCompare(b, "id"));
  return hasil.concat(lain);
}

function ikonKategori(nama) {
  const k = sumberKategori().find((x) => x.nama === nama);
  return k && /^[a-z0-9-]+$/.test(k.ikon) ? k.ikon : "tag";
}

function urutSuhu(s) {
  return s === "Panas" ? 0 : 1;
}

function bandingVarian(x, y) {
  return bandingNama(x.m, y.m) || urutSuhu(x.suhu) - urutSuhu(y.suhu);
}

function daftarTerfilter(semua) {
  const q = filter.q.trim().toLowerCase();
  const hasil = semua.filter(function (v) {
    const m = v.m;
    if (filter.belumResep && ((v.a.adaResep && !v.a.ikutPanas) || m.yatim))
      return false;
    if (filter.kategori && m.kategori !== filter.kategori) return false;
    if (filter.suhu && v.suhu !== filter.suhu) return false;
    if (
      q &&
      !(
        m.nama.toLowerCase().includes(q) ||
        m.kategori.toLowerCase().includes(q) ||
        v.suhu.toLowerCase().includes(q)
      )
    )
      return false;
    return true;
  });

  if (filter.urut === "margin") {
    const nilai = (v) =>
      !v.a.adaResep || v.a.margin.persen === null
        ? Infinity
        : v.a.margin.persen;
    hasil.sort((x, y) => nilai(x) - nilai(y) || bandingVarian(x, y));
  } else if (filter.urut === "porsi") {
    const nilaiP = (v) => (v.a.adaResep ? v.a.porsi.porsi : Infinity);
    hasil.sort((x, y) => nilaiP(x) - nilaiP(y) || bandingVarian(x, y));
  } else if (filter.urut === "hpp") {
    hasil.sort((x, y) => y.a.hpp.total - x.a.hpp.total || bandingVarian(x, y));
  } else if (filter.urut === "roadside") {
    hasil.sort((x, y) => x.m.urutan - y.m.urutan || bandingVarian(x, y));
  } else {
    hasil.sort(bandingVarian);
  }
  return hasil;
}

// ============================================================
// RENDER DAFTAR
// ============================================================

function renderRingkasan(semua) {
  const dariRoadside = semua.filter((v) => !v.m.yatim);
  const terisi = dariRoadside.filter((v) => v.a.adaResep && !v.a.ikutPanas);
  const berResep = semua.filter((v) => v.a.adaResep);
  const persen = berResep
    .map((v) => ({ v: v, p: v.a.margin.persen }))
    .filter((x) => x.p !== null);
  const rata = persen.length
    ? persen.reduce((s, x) => s + x.p, 0) / persen.length
    : null;
  let terendah = null;
  persen.forEach(function (x) {
    if (!terendah || x.p < terendah.p) terendah = x;
  });
  const tidakBisa = berResep.filter((v) => v.a.porsi.porsi <= 0).length;

  const kartu = [
    {
      ikon: "fa-book-open",
      kelas: "",
      label: "Resep terisi",
      nilai: terisi.length + " dari " + dariRoadside.length + " varian",
    },
    {
      ikon: "fa-percent",
      kelas: "",
      label: "Rata-rata margin",
      nilai: teksPersen(rata),
    },
    {
      ikon: "fa-arrow-trend-down",
      kelas: "warn",
      label: "Margin terendah",
      nilai: terendah
        ? teksPersen(terendah.p) +
          " · " +
          esc(terendah.v.m.nama) +
          " " +
          terendah.v.suhu
        : "–",
    },
    {
      ikon: "fa-circle-exclamation",
      kelas: "danger",
      label: "Tidak bisa dibuat",
      nilai: tidakBisa + " varian",
    },
  ];
  $("ringkasan").innerHTML = kartu
    .map(
      (k) =>
        '<article class="kartu-dash ringkas"><div class="ringkas-ikon ' +
        k.kelas +
        '"><i class="fa-solid ' +
        k.ikon +
        '"></i></div>' +
        '<div><p class="ringkas-label">' +
        k.label +
        '</p><p class="ringkas-nilai">' +
        k.nilai +
        "</p></div></article>",
    )
    .join("");
}

// Chip kategori (dari Roadside) + jumlah menu per kategori
function renderChipKategori() {
  const daftar = semuaKategori();
  if (filter.kategori && !daftar.includes(filter.kategori))
    filter.kategori = "";
  function chip(nilai, label, ikon, jumlah) {
    return (
      '<button type="button" class="chip-kat' +
      (filter.kategori === nilai ? " aktif" : "") +
      '" data-kategori="' +
      esc(nilai) +
      '" aria-pressed="' +
      (filter.kategori === nilai) +
      '"><i class="fa-solid fa-' +
      ikon +
      '"></i> ' +
      esc(label) +
      "<span>" +
      jumlah +
      "</span></button>"
    );
  }
  $("filterKategori").innerHTML =
    chip("", "Semua", "border-all", menuSemua.length) +
    daftar
      .map((k) =>
        chip(
          k,
          k,
          ikonKategori(k),
          menuSemua.filter((m) => m.kategori === k).length,
        ),
      )
      .join("");
}

function renderFilterSuhu() {
  document.querySelectorAll("#filterSuhu [data-suhu]").forEach(function (b) {
    const aktif = b.getAttribute("data-suhu") === filter.suhu;
    b.classList.toggle("aktif", aktif);
    b.setAttribute("aria-pressed", aktif);
  });
}

function htmlAksi(m, suhu, ada) {
  const ds = '" data-suhu="' + suhu;
  let h =
    '<button type="button" class="btn-ikon" data-aksi="lihat" data-id="' +
    m.id +
    ds +
    '" title="Lihat detail" aria-label="Lihat detail ' +
    esc(m.nama + " " + suhu) +
    '"><i class="fa-solid fa-eye"></i></button>';
  if (adalahOwner && !m.yatim) {
    const label = (ada ? "Atur resep " : "Isi resep ") + suhu;
    h +=
      '<button type="button" class="btn-ikon" data-aksi="edit" data-id="' +
      m.id +
      ds +
      '" title="' +
      label +
      '" aria-label="' +
      esc(label + " " + m.nama) +
      '"><i class="fa-solid ' +
      (ada ? "fa-pen" : "fa-plus") +
      '"></i></button>';
  }
  if (adalahOwner) {
    h +=
      '<button type="button" class="btn-ikon bahaya" data-aksi="hapus" data-id="' +
      m.id +
      ds +
      '" title="Hapus dari SmartStock" aria-label="Hapus ' +
      esc(m.nama) +
      ' dari SmartStock"><i class="fa-solid fa-trash-can"></i></button>';
  }
  return '<div class="aksi-baris">' + h + "</div>";
}

function htmlNama(m) {
  const isi = m.gambar
    ? '<img src="' + esc(m.gambar) + '" alt="" loading="lazy" />'
    : '<i class="fa-solid fa-mug-saucer"></i>';
  return (
    '<div class="bahan-nama"><span class="thumb">' +
    isi +
    "</span>" +
    "<div><strong>" +
    esc(m.nama) +
    "</strong><small>" +
    esc(m.kategori) +
    (m.manual ? " · menu manual" : "") +
    (m.soldOut ? " · sold out di Roadside" : "") +
    (m.hilangDiRoadside && !m.yatim
      ? " · sudah dihapus di Roadside (sinkronkan untuk merapikan)"
      : "") +
    "</small></div></div>"
  );
}

function htmlPorsi(a) {
  const p = a.porsi;
  return (
    '<div class="sel-porsi' +
    (p.porsi <= 0 ? " habis" : "") +
    '"><strong>' +
    num(p.porsi, 0) +
    " porsi</strong>" +
    (p.pembatas ? "<small>" + esc(teksPembatas(p)) + "</small>" : "") +
    "</div>"
  );
}

function renderDaftar(semua) {
  const area = $("areaDaftar");

  if (galatMuat) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-plug-circle-xmark"></i></div>' +
      "<h3>Data belum bisa dimuat</h3><p>" +
      esc(galatMuat) +
      "</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  if (!dataSiap()) {
    area.innerHTML =
      '<div class="skeleton"><span></span><span></span><span></span><span></span><span></span></div>';
    $("infoJumlah").textContent = "";
    return;
  }

  if (menuSemua.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-book-open"></i></div>' +
      "<h3>Belum ada menu</h3>" +
      (adalahOwner
        ? "<p>Bawa menu yang sudah dikelola di Roadside Angkringan dengan tombol sinkron, atau tambahkan menu sendiri secara manual. Setelah menu tampil, Anda tinggal mengatur resepnya.</p>" +
          '<div class="kosong-aksi">' +
          '<button type="button" class="btn-utama" data-aksi="sinkron"><i class="fa-solid fa-rotate"></i> Sinkronkan dari Roadside</button>' +
          '<button type="button" class="btn-garis" data-aksi="manual"><i class="fa-solid fa-plus"></i> Tambah Menu Manual</button>' +
          "</div>"
        : "<p>Owner belum menambahkan menu. Menu akan muncul di sini setelah owner menyinkronkan menu dari Roadside atau menambahkannya manual.</p>") +
      "</div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const daftar = daftarTerfilter(semua);
  if (daftar.length === 0) {
    area.innerHTML =
      '<div class="kosong"><div class="ikon"><i class="fa-solid fa-magnifying-glass"></i></div>' +
      "<h3>Tidak ada menu yang cocok</h3><p>Coba ubah kata kunci, kategori, atau suhu di atas.</p></div>";
    $("infoJumlah").textContent = "";
    return;
  }

  const barisTabel = daftar
    .map(function (v) {
      const m = v.m;
      const a = v.a;
      const st = statusMenu(m, a);
      const kl = kelasMargin(a.margin.persen);
      const ada = a.adaResep;
      return (
        '<tr data-id="' +
        m.id +
        '" data-suhu="' +
        v.suhu +
        '" class="' +
        (m.aktif ? "" : "nonaktif") +
        '">' +
        "<td>" +
        htmlNama(m) +
        "</td>" +
        "<td>" +
        htmlChipSuhu(v.suhu) +
        "</td>" +
        '<td class="kanan">' +
        rp(a.harga) +
        "</td>" +
        '<td class="kanan">' +
        (ada ? rpFleksibel(bulat(a.hpp.total, 2)) : "–") +
        "</td>" +
        (ada
          ? '<td class="kanan sel-dua"><span class="badge badge-' +
            kl +
            '">' +
            teksPersen(a.margin.persen) +
            "</span><small>" +
            rpFleksibel(bulat(a.margin.rupiah, 2)) +
            "</small></td>"
          : '<td class="kanan">–</td>') +
        '<td class="kanan">' +
        (ada ? htmlPorsi(a) : "–") +
        "</td>" +
        "<td>" +
        (ada ? '<span class="chip-versi">v' + m.versi + "</span>" : "–") +
        "</td>" +
        '<td><span class="badge badge-' +
        st.kelas +
        '">' +
        st.teks +
        "</span></td>" +
        "<td>" +
        htmlAksi(m, v.suhu, ada && !a.ikutPanas) +
        "</td></tr>"
      );
    })
    .join("");

  const kartuHp = daftar
    .map(function (v) {
      const m = v.m;
      const a = v.a;
      const st = statusMenu(m, a);
      return (
        '<article class="kartu-menu ' +
        (m.aktif ? "" : "nonaktif") +
        '" data-id="' +
        m.id +
        '" data-suhu="' +
        v.suhu +
        '">' +
        '<div class="kartu-menu-atas">' +
        htmlNama(m) +
        '<div class="kartu-menu-label">' +
        htmlChipSuhu(v.suhu) +
        '<span class="badge badge-' +
        st.kelas +
        '">' +
        st.teks +
        "</span></div></div>" +
        '<div class="kartu-menu-grid">' +
        "<div><span>Harga jual</span><strong>" +
        rp(a.harga) +
        "</strong></div>" +
        "<div><span>HPP</span><strong>" +
        (a.adaResep ? rpFleksibel(bulat(a.hpp.total, 2)) : "–") +
        "</strong></div>" +
        "<div><span>Margin</span><strong>" +
        (a.adaResep ? teksPersen(a.margin.persen) : "–") +
        "</strong></div>" +
        "<div><span>Porsi</span><strong>" +
        (a.adaResep ? num(a.porsi.porsi, 0) : "–") +
        "</strong></div>" +
        "<div><span>Versi</span><strong>" +
        (a.adaResep ? "v" + m.versi : "–") +
        "</strong></div></div>" +
        htmlAksi(m, v.suhu, a.adaResep && !a.ikutPanas) +
        "</article>"
      );
    })
    .join("");

  area.innerHTML =
    '<div class="tabel-bungkus tabel-menu-bungkus"><table class="tabel tabel-menu"><thead><tr>' +
    "<th>Menu</th><th>Suhu</th><th class='kanan'>Harga jual</th><th class='kanan'>HPP</th><th class='kanan'>Margin</th><th class='kanan'>Estimasi porsi</th><th>Versi</th><th>Status</th><th class='kanan'>Aksi</th>" +
    "</tr></thead><tbody>" +
    barisTabel +
    "</tbody></table></div>" +
    '<div class="daftar-kartu">' +
    kartuHp +
    "</div>";

  $("infoJumlah").textContent =
    "Menampilkan " +
    daftar.length +
    " dari " +
    semua.length +
    " varian (" +
    menuSemua.length +
    " menu)" +
    (menuSemua.some((m) => m.yatim)
      ? ", termasuk menu contoh / yang sudah dihapus di Roadside"
      : "") +
    ".";
}

// Owner membuka halaman ini dan ada perubahan di Roadside yang belum
// disalin (menu baru / nama / harga) -> sinkron otomatis, sekali per
// pembukaan halaman. Kalau gagal, tidak diulang sendiri (pakai tombol).
function sinkronMenuOtomatis() {
  if (autoSinkronSudah || !adalahOwner || sedangSinkron) return;
  if (!dataSiap() || galatMuat || !menuMuat || roadsideGalat) return;
  if (hitungSelisihSinkron().total === 0) return;
  autoSinkronSudah = true;
  sinkronkanDariRoadside();
}

function renderSemua() {
  const siap = dataSiap() && !galatMuat;
  const semua = siap ? semuaVarian() : [];
  if (siap) {
    renderRingkasan(semua);
    renderChipKategori();
  } else {
    $("ringkasan").innerHTML = "";
  }
  renderFilterSuhu();
  renderKepalaAksi();
  renderDaftar(semua);
  sinkronMenuOtomatis();
}

// ============================================================
// FORM TAMBAH / EDIT
// ============================================================

function setGalat(kunci, pesan) {
  const f = document.querySelector('.field[data-field="' + kunci + '"]');
  if (!f) return;
  const p = f.querySelector(".galat");
  f.classList.toggle("ada-galat", !!pesan);
  if (p) {
    p.hidden = !pesan;
    p.textContent = pesan || "";
  }
}

function setGalatResep(pesan) {
  $("galatResep").hidden = !pesan;
  $("galatResep").textContent = pesan || "";
  document
    .querySelector(".resep-editor")
    .classList.toggle("ada-galat", !!pesan);
}

function bersihkanGalat() {
  ["nama", "kategori", "harga", "hargaDingin"].forEach((k) => setGalat(k, ""));
  setGalatResep("");
  $("galatDingin").hidden = true;
  $("galatDingin").textContent = "";
  document
    .querySelectorAll(".baris-resep.ganda")
    .forEach((el) => el.classList.remove("ganda"));
}

function barisBaru(bahanId, jumlah) {
  penghitungBaris += 1;
  return {
    k: penghitungBaris,
    bahanId: bahanId || "",
    jumlah: jumlah === undefined ? "" : String(jumlah),
  };
}

// Opsi bahan untuk satu baris: semua bahan aktif + bahan yang sudah
// terpilih di baris itu (walau sekarang nonaktif, supaya resep lama
// tetap bisa dibuka).
function htmlOpsiBahan(terpilihId) {
  const daftar = bahanSemua.filter((b) => b.aktif || b.id === terpilihId);
  daftar.sort(bandingNama);
  let html = '<option value="">Pilih bahan...</option>';
  if (terpilihId && !petaBahan.has(terpilihId)) {
    html +=
      '<option value="' +
      esc(terpilihId) +
      '">(bahan tidak ditemukan)</option>';
  }
  html += daftar
    .map(
      (b) =>
        '<option value="' +
        esc(b.id) +
        '">' +
        esc(b.nama) +
        " (" +
        b.satuan +
        ")" +
        (b.aktif ? "" : " — nonaktif") +
        "</option>",
    )
    .join("");
  return html;
}

function htmlBarisResep(r) {
  return (
    '<div class="baris-resep" data-k="' +
    r.k +
    '">' +
    '<select data-f="bahan" aria-label="Bahan">' +
    htmlOpsiBahan(r.bahanId) +
    "</select>" +
    '<div class="input-grup"><input type="number" data-f="jumlah" min="0" step="any" inputmode="decimal" placeholder="0" aria-label="Jumlah" value="' +
    esc(r.jumlah) +
    '" /><span class="akhiran" data-f="akhiran">–</span></div>' +
    '<div class="biaya" data-f="biaya"></div>' +
    '<button type="button" class="btn-ikon bahaya" data-f="hapus" title="Hapus baris" aria-label="Hapus baris"><i class="fa-solid fa-xmark"></i></button>' +
    "</div>"
  );
}

function renderBarisResep() {
  $("barisResep").innerHTML = barisResep.map(htmlBarisResep).join("");
  $("barisDingin").innerHTML = barisDingin.map(htmlBarisResep).join("");
  $("kosongDingin").hidden = barisDingin.length > 0;
  const nP = itemDariBaris(barisResep).length;
  const nD = itemDariBaris(barisDingin).length;
  $("lblTabPanas").textContent = "Resep Panas" + (nP ? " (" + nP + ")" : "");
  $("lblTabDingin").textContent = "Resep Dingin" + (nD ? " (" + nD + ")" : "");

  // Pilihan bahan diisi lewat properti value (aman untuk id apa pun)
  barisResep.concat(barisDingin).forEach(function (r) {
    const el = elBaris(r.k);
    el.querySelector('[data-f="bahan"]').value = r.bahanId;
    perbaruiBaris(r);
  });
  perbaruiPreview();
}

// Pindah tab di form resep: "dasar" (Panas) | "dingin"
function pilihTab(nama) {
  tabResep = nama === "dingin" ? "dingin" : "dasar";
  $("panelDasar").hidden = tabResep !== "dasar";
  $("panelDingin").hidden = tabResep !== "dingin";
  $("tabDasar").classList.toggle("aktif", tabResep === "dasar");
  $("tabDingin").classList.toggle("aktif", tabResep === "dingin");
  $("tabDasar").setAttribute("aria-selected", tabResep === "dasar");
  $("tabDingin").setAttribute("aria-selected", tabResep === "dingin");
}

// Suhu yang dijual menu di form. Menu manual: dari pilihan "Dijual".
function suhuForm() {
  if (!menuEdit) return ["Panas"];
  if (menuEdit.manual) return suhuTersedia({ suhu: $("fSuhu").value });
  return suhuTersedia(menuEdit);
}

// Harga jual di form per suhu (menu manual: dari kolom harga)
function hargaForm(suhu) {
  if (!menuEdit) return 0;
  if (!menuEdit.manual) return hargaSuhu(menuEdit, suhu);
  const panas = Math.max(0, parseFloat($("fHarga").value) || 0);
  const dingin = Math.max(0, parseFloat($("fHargaDingin").value) || 0);
  const jual = suhuForm();
  if (suhu === "Dingin" && jual.length > 1) return dingin > 0 ? dingin : panas;
  return panas;
}

// Tampilkan tab + kolom harga sesuai suhu yang dijual
function aturTabSuhu() {
  const jual = suhuForm();
  const dua = jual.length > 1;
  const hanyaDingin = !jual.includes("Panas");
  $("tabResep").hidden = !dua;
  $("tabDasar").hidden = hanyaDingin;
  $("tabDingin").hidden = !jual.includes("Dingin");
  $("btnSalinPanas").hidden = !dua;
  $("bantuanDingin").textContent = dua
    ? "Takaran khusus Dingin, terpisah dari resep Panas (mis. susu lebih banyak dan es batu). Tekan Salin dari Panas untuk mulai dari resep Panas lalu sesuaikan. Kalau dibiarkan kosong, pesanan Dingin memakai resep Panas."
    : "Menu ini hanya dijual Dingin. Isi bahan dan takaran untuk 1 porsi.";
  $("kosongDingin").textContent = dua
    ? "Belum ada bahan. Tekan Salin dari Panas atau Tambah bahan."
    : "Belum ada bahan. Tekan Tambah bahan.";

  $("lblHarga").textContent =
    (dua ? "Harga Panas" : hanyaDingin ? "Harga jual (Dingin)" : "Harga jual") +
    (menuEdit && !menuEdit.manual ? " (dari Roadside)" : "");
  $("fieldHargaDingin").hidden = !dua;

  $("hargaTabPanas").textContent = rp(hargaForm("Panas"));
  $("hargaTabDingin").textContent = rp(hargaForm("Dingin"));

  if (hanyaDingin) pilihTab("dingin");
  else if (!dua) pilihTab("dasar");
  else pilihTab(tabResep);
}

function elBaris(k) {
  return document.querySelector('.baris-resep[data-k="' + k + '"]');
}

// Perbarui satuan + biaya satu baris tanpa membangun ulang (fokus aman)
function perbaruiBaris(r) {
  const el = elBaris(r.k);
  if (!el) return;
  const bahan = petaBahan.get(r.bahanId);
  const jumlah = parseFloat(r.jumlah);
  el.querySelector('[data-f="akhiran"]').textContent = bahan
    ? bahan.satuan
    : "–";
  const biaya = bahan && jumlah > 0 ? jumlah * bahan.hargaPerSatuan : 0;
  el.querySelector('[data-f="biaya"]').innerHTML =
    rpFleksibel(bulat(biaya, 2)) +
    (bahan
      ? "<small>stok " + esc(qty(bahan.currentStock, bahan.satuan)) + "</small>"
      : "");
}

// Baris yang sudah lengkap (bahan + jumlah valid) -> item resep
function itemDariBaris(daftar) {
  const items = [];
  (daftar || barisResep).forEach(function (r) {
    const bahan = petaBahan.get(r.bahanId);
    const jumlah = parseFloat(r.jumlah);
    if (bahan && jumlah > 0) {
      items.push({
        bahanId: bahan.id,
        nama: bahan.nama,
        satuan: bahan.satuan,
        jumlah: jumlah,
      });
    }
  });
  return items;
}

// Susun resep yang disimpan dari daftar Panas + Dingin di form
function susunResep(panas, dingin, jual) {
  if (!jual.includes("Panas"))
    return { resep: dingin, resepDingin: dingin, resepTerpisah: true };
  if (!jual.includes("Dingin"))
    return { resep: panas, resepDingin: [], resepTerpisah: true };
  return { resep: panas, resepDingin: dingin, resepTerpisah: true };
}

function htmlPreviewSuhu(suhu, items, harga, catatan) {
  const h = hitungHPP(items, petaBahan);
  const m = hitungMargin(harga, h.total);
  const p = estimasiPorsi(items, petaBahan);
  return (
    '<div class="preview-suhu ' +
    (suhu === "Dingin" ? "dingin" : "panas") +
    '"><div class="preview-suhu-judul">' +
    htmlChipSuhu(suhu) +
    "<strong>" +
    rp(harga) +
    "</strong></div>" +
    "<p>HPP <strong>" +
    rpFleksibel(bulat(h.total, 2)) +
    "</strong> · Margin <strong>" +
    rpFleksibel(bulat(m.rupiah, 2)) +
    '</strong> <span class="badge badge-' +
    kelasMargin(m.persen) +
    '">' +
    teksPersen(m.persen) +
    "</span></p>" +
    "<p>Estimasi porsi: <strong>" +
    num(p.porsi, 0) +
    "</strong>" +
    (p.pembatas ? " (" + esc(teksPembatas(p)) + ")" : "") +
    "</p>" +
    (catatan ? '<p class="preview-catatan">' + catatan + "</p>" : "") +
    "</div>"
  );
}

function perbaruiPreview() {
  const jual = suhuForm();
  const panas = itemDariBaris(barisResep);
  const dingin = itemDariBaris(barisDingin);
  const r = susunResep(panas, dingin, jual);

  $("preview").innerHTML =
    '<div class="preview-grid">' +
    jual
      .map(function (s) {
        const ikut = s === "Dingin" && jual.length > 1 && dingin.length === 0;
        return htmlPreviewSuhu(
          s,
          resepEfektif(r, s),
          hargaForm(s),
          ikut
            ? "Resep Dingin belum diisi, sementara memakai resep Panas."
            : "",
        );
      })
      .join("") +
    "</div>";

  // Info versi
  if (menuEdit) {
    if (!menuEdit.docId) {
      $("bantuanVersi").textContent =
        "Ini resep pertama untuk menu ini, disimpan sebagai versi v1.";
    } else {
      const berubah = menuResepBerubah(menuEdit, r);
      $("bantuanVersi").textContent = berubah
        ? "Bahan atau takaran berubah, jadi disimpan sebagai versi v" +
          (menuEdit.versi + 1) +
          ". Versi v" +
          menuEdit.versi +
          " tetap tersimpan di riwayat."
        : "Resep belum berubah, versi tetap v" + menuEdit.versi + ".";
    }
  }
}

// Nama, kategori, suhu, harga: menu Roadside = hanya tampilan (sumbernya
// Roadside); menu manual = boleh diisi / diubah owner.
function aturFieldMenu(manual) {
  ["fNama", "fKategori", "fHarga", "fHargaDingin"].forEach(function (id) {
    const el = $(id);
    el.readOnly = !manual;
    if (manual) el.removeAttribute("tabindex");
    else el.tabIndex = -1;
  });
  $("fSuhu").disabled = !manual;
  $("lblNama").textContent = manual ? "Nama menu" : "Nama menu (dari Roadside)";
  $("lblKategori").textContent = manual
    ? "Kategori"
    : "Kategori (dari Roadside)";
  $("lblSuhu").textContent = manual ? "Dijual" : "Dijual (dari Roadside)";
  $("lblHargaDingin").textContent =
    "Harga Dingin" + (manual ? "" : " (dari Roadside)");

  const kat = new Set(semuaKategori());
  if (kat.size === 0)
    ["Coffee", "Non Coffee", "Tea"].forEach((k) => kat.add(k));
  $("daftarKategori").innerHTML = [...kat]
    .map((k) => '<option value="' + esc(k) + '"></option>')
    .join("");
}

function bukaForm() {
  bersihkanGalat();
  aturTabSuhu();
  renderBarisResep();
  $("dlgMenu").showModal();
}

function bukaFormManualBaru() {
  if (!adalahOwner) return;
  if (!dataSiap()) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!bahanSemua.some((b) => b.aktif)) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }
  idEdit = null;
  menuEdit = {
    id: null,
    docId: null,
    roadsideId: "",
    manual: true,
    nama: "",
    kategori: filter.kategori || "",
    hargaJual: 0,
    hargaDingin: 0,
    suhu: "Panas",
    resep: [],
    resepDingin: [],
    resepTerpisah: true,
    versi: 0,
    adaResep: false,
  };
  $("judulModal").textContent = "Tambah Menu Manual";
  $("formMenu").reset();
  aturFieldMenu(true);
  $("fNama").value = "";
  $("fKategori").value = menuEdit.kategori;
  $("fSuhu").value = "Panas";
  $("fHarga").value = "";
  $("fHargaDingin").value = "";
  $("fCatatan").value = "";
  $("barisCatatan").hidden = true;
  barisResep = [barisBaru()];
  barisDingin = [];
  tabResep = "dasar";
  bukaForm();
  $("fNama").focus();
}

function barisDari(items) {
  return items.map((it) => barisBaru(it.bahanId, it.jumlah));
}

// suhu = tab yang dibuka pertama ("Panas" | "Dingin")
function bukaFormEdit(m, suhu) {
  if (!dataSiap()) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  if (!bahanSemua.some((b) => b.aktif)) {
    tampilkanToast("Tambahkan bahan baku dulu di halaman Bahan Baku.");
    return;
  }
  idEdit = m.id;
  // Menu manual: harga bisa diubah di form, jadi pakai salinan supaya
  // baris di daftar tidak ikut berubah sebelum disimpan.
  menuEdit = m.manual ? Object.assign({}, m) : m;
  const jual = suhuTersedia(m);
  $("judulModal").textContent =
    (m.adaResep ? "Atur Resep: " : "Isi Resep: ") + m.nama;
  $("formMenu").reset();
  aturFieldMenu(!!m.manual);
  $("fNama").value = m.nama;
  $("fKategori").value = m.kategori;
  $("fSuhu").value =
    jual.length > 1
      ? "Panas & Dingin"
      : jual[0] === "Dingin"
        ? "Dingin"
        : "Panas";
  $("fHarga").value = m.hargaJual || "";
  $("fHargaDingin").value = m.hargaDingin || "";
  $("fCatatan").value = "";
  $("barisCatatan").hidden = !m.adaResep;

  if (!jual.includes("Panas")) {
    // Hanya Dingin: resep yang berlaku untuk Dingin
    const d = m.docId ? resepEfektif(m, "Dingin") : [];
    barisResep = [];
    barisDingin = d.length ? barisDari(d) : [barisBaru()];
  } else {
    barisResep = m.resep.length ? barisDari(m.resep) : [barisBaru()];
    // Menu lama (resep dasar + tambahan) diubah jadi resep Dingin lengkap
    barisDingin =
      jual.length > 1 && m.docId && !dinginIkutPanas(m)
        ? barisDari(resepEfektif(m, "Dingin"))
        : [];
  }
  tabResep = suhu === "Dingin" ? "dingin" : "dasar";
  bukaForm();
}

function validasiForm() {
  bersihkanGalat();
  let ok = true;
  const jual = suhuForm();
  const pakaiPanas = jual.includes("Panas");
  const pakaiDingin = jual.includes("Dingin");

  // Menu manual: nama, kategori, suhu, harga diisi owner
  let infoManual = null;
  if (menuEdit && menuEdit.manual) {
    const nama = $("fNama").value.trim().replace(/\s+/g, " ");
    const kategori = $("fKategori").value.trim().replace(/\s+/g, " ");
    const harga = bacaAngka($("fHarga"));
    const hargaDinginMentah = bacaAngka($("fHargaDingin"));
    const hargaDingin =
      jual.length > 1 && !isNaN(hargaDinginMentah) ? hargaDinginMentah : 0;

    if (nama.length < 2 || nama.length > 80) {
      setGalat("nama", "Nama menu 2 sampai 80 karakter.");
      ok = false;
    } else if (
      menuSemua.some(
        (x) => x.id !== menuEdit.id && kunciNama(x.nama) === kunciNama(nama),
      )
    ) {
      setGalat("nama", "Sudah ada menu dengan nama ini.");
      ok = false;
    } else if (
      menuRoadside.some((r) => kunciNama(r.nama) === kunciNama(nama))
    ) {
      setGalat(
        "nama",
        "Menu ini sudah ada di Roadside. Pakai tombol Sinkronkan dari Roadside.",
      );
      ok = false;
    }
    if (kategori.length < 1 || kategori.length > 30) {
      setGalat("kategori", "Kategori wajib diisi (maksimal 30 karakter).");
      ok = false;
    }
    if (isNaN(harga) || harga <= 0) {
      setGalat("harga", "Harga jual harus lebih dari 0.");
      ok = false;
    } else if (harga > 10000000) {
      setGalat("harga", "Harga jual terlalu besar (maksimal 10.000.000).");
      ok = false;
    }
    if (hargaDingin < 0 || hargaDingin > 10000000) {
      setGalat("hargaDingin", "Harga Dingin 0 sampai 10.000.000.");
      ok = false;
    }
    if (ok)
      infoManual = {
        nama: nama,
        kategori: kategori,
        hargaJual: harga,
        hargaDingin: hargaDingin,
        suhu: $("fSuhu").value,
      };
  }

  // Resep: baris kosong total dilewati, baris setengah terisi = salah.
  // Resep untuk suhu yang dijual wajib minimal 1 bahan; resep Dingin
  // boleh kosong kalau menu juga dijual Panas (ikut resep Panas).
  function periksaDaftar(daftar, resepLama, wajib) {
    const items = [];
    const dipakai = new Set();
    const ganda = [];
    let pesan = "";
    daftar.forEach(function (r) {
      const kosong = !r.bahanId && r.jumlah.trim() === "";
      if (kosong) return;
      const bahan = petaBahan.get(r.bahanId);
      const jumlah = parseFloat(r.jumlah);
      if (!bahan) {
        pesan = pesan || "Pilih bahan untuk setiap baris resep.";
        return;
      }
      if (!(jumlah > 0) || jumlah > MAKS_JUMLAH) {
        pesan =
          pesan ||
          "Jumlah untuk " +
            bahan.nama +
            " harus lebih dari 0 (maksimal 1.000.000).";
        return;
      }
      if (dipakai.has(bahan.id)) {
        ganda.push(r.k);
        pesan =
          pesan ||
          bahan.nama + " dipilih lebih dari sekali. Gabungkan jadi satu baris.";
        return;
      }
      if (!bahan.aktif && !resepLama.some((it) => it.bahanId === bahan.id)) {
        pesan = pesan || bahan.nama + " sudah nonaktif.";
        return;
      }
      dipakai.add(bahan.id);
      items.push({
        bahanId: bahan.id,
        nama: bahan.nama,
        satuan: bahan.satuan,
        jumlah: bulat(jumlah, 4),
      });
    });
    if (!pesan && wajib && items.length === 0)
      pesan = "Tambahkan minimal satu bahan ke resep.";
    if (items.length > MAKS_BARIS_RESEP)
      pesan = "Maksimal " + MAKS_BARIS_RESEP + " bahan per resep.";
    return { items: items, pesan: pesan, ganda: ganda };
  }

  const kosong = { items: [], pesan: "", ganda: [] };
  const lama = ((menuEdit && menuEdit.resep) || []).concat(
    (menuEdit && menuEdit.resepDingin) || [],
  );
  const dasar = pakaiPanas ? periksaDaftar(barisResep, lama, true) : kosong;
  const dingin = pakaiDingin
    ? periksaDaftar(barisDingin, lama, !pakaiPanas)
    : kosong;
  if (dasar.pesan) {
    setGalatResep(dasar.pesan);
    dasar.ganda.forEach((k) => elBaris(k) && elBaris(k).classList.add("ganda"));
    ok = false;
  }
  if (dingin.pesan) {
    $("galatDingin").textContent = dingin.pesan;
    $("galatDingin").hidden = false;
    document.querySelector(".resep-editor").classList.add("ada-galat");
    dingin.ganda.forEach(
      (k) => elBaris(k) && elBaris(k).classList.add("ganda"),
    );
    ok = false;
  }
  // Tampilkan tab yang bermasalah (Panas didahulukan)
  if (dasar.pesan) pilihTab("dasar");
  else if (dingin.pesan) pilihTab("dingin");

  const catatan = $("fCatatan").value.trim().slice(0, 200);

  if (!ok) {
    const pertama = document.querySelector(".ada-galat");
    if (pertama) pertama.scrollIntoView({ block: "center" });
    return null;
  }
  return {
    jual: jual,
    items: dasar.items,
    itemsDingin: dingin.items,
    catatan: catatan,
    manual: infoManual,
  };
}

async function simpanForm(e) {
  e.preventDefault();
  const data = validasiForm();
  if (!data) return;

  const btn = $("btnSimpan");
  const teksAsli = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Menyimpan...';

  try {
    const batch = writeBatch(db);
    const r = susunResep(data.items, data.itemsDingin, data.jual);
    const hpp = hitungHPP(r.resep, petaBahan).total;
    const hppDingin = data.jual.includes("Dingin")
      ? hitungHPPMenu(r, "Dingin", petaBahan).total
      : 0;
    // bahanIds = semua bahan resep Panas + Dingin (tanpa duplikat).
    // Dipakai Bahan Baku untuk mencegah hapus bahan yang masih dipakai.
    const bahanIds = [
      ...new Set(r.resep.concat(r.resepDingin).map((it) => it.bahanId)),
    ];
    const m = menuEdit;
    // Menu Roadside: nama, kategori, suhu, harga = salinan dari Roadside.
    // Menu manual: diisi owner di form.
    const info = data.manual || {
      nama: m.nama,
      kategori: m.kategori,
      hargaJual: m.hargaJual,
      hargaDingin: m.hargaDingin || 0,
      suhu: m.suhu || "Panas",
    };
    const hargaJual = bulat(info.hargaJual, 2);
    const hargaDingin = bulat(info.hargaDingin || 0, 2);

    function snapshot(items) {
      return items.map((it) => ({
        bahanId: it.bahanId,
        nama: it.nama,
        satuan: it.satuan,
        jumlah: it.jumlah,
        hargaPerSatuan: petaBahan.get(it.bahanId).hargaPerSatuan,
      }));
    }
    // Snapshot versi: takaran + harga bahan saat disimpan
    function dokVersi(versi, catatan) {
      return {
        versi: versi,
        resep: snapshot(r.resep),
        resepDingin: snapshot(r.resepDingin),
        resepTerpisah: true,
        suhu: info.suhu,
        hpp: bulat(hpp, 4),
        hppDingin: bulat(hppDingin, 4),
        hargaJual: hargaJual,
        hargaDingin: hargaDingin,
        catatan: catatan,
        createdAt: serverTimestamp(),
        createdBy: uid,
      };
    }

    const isiResep = {
      resep: r.resep,
      resepDingin: r.resepDingin,
      resepTerpisah: true,
      bahanIds: bahanIds,
    };

    if (!m.docId) {
      // Resep pertama. Menu Roadside: ID dokumen = ID menu di Roadside.
      // Menu manual: ID dibuat otomatis.
      const ref = m.manual ? doc(koleksiMenu) : doc(koleksiMenu, m.id);
      batch.set(
        ref,
        Object.assign(
          {
            roadsideId: m.manual ? "" : m.id,
            manual: !!m.manual,
            nama: info.nama,
            kategori: info.kategori,
            hargaJual: hargaJual,
            hargaDingin: hargaDingin,
            suhu: info.suhu,
            aktif: true,
            versi: 1,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: uid,
            updatedBy: uid,
          },
          isiResep,
        ),
      );
      batch.set(doc(ref, "versions", "v1"), dokVersi(1, ""));
    } else {
      const ref = doc(koleksiMenu, m.docId);
      const dasar = Object.assign(
        {
          nama: info.nama,
          kategori: info.kategori,
          hargaJual: hargaJual,
          hargaDingin: hargaDingin,
          suhu: info.suhu,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        },
        // Selalu tulis ulang resep: menu lama ikut pindah ke resep
        // terpisah walau takarannya sama (versi tidak naik).
        isiResep,
      );
      // Menu manual tetap tanpa roadsideId
      if (!m.manual && m.roadsideId) dasar.roadsideId = m.roadsideId;
      if (menuResepBerubah(m, r)) {
        const versiBaru = m.versi + 1;
        batch.update(ref, Object.assign({}, dasar, { versi: versiBaru }));
        batch.set(
          doc(ref, "versions", "v" + versiBaru),
          dokVersi(versiBaru, data.catatan),
        );
      } else {
        batch.update(ref, dasar);
      }
    }

    await batch.commit();
    tampilkanToast(
      menuEdit.docId
        ? "Resep diperbarui."
        : menuEdit.manual
          ? "Menu manual ditambahkan."
          : "Resep disimpan.",
    );
    $("dlgMenu").close();
  } catch (err) {
    console.error("Gagal menyimpan menu:", err);
    tampilkanToast(pesanGalatFirebase(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = teksAsli;
  }
}

// ============================================================
// DETAIL MENU + RIWAYAT VERSI
// ============================================================

function htmlRincian(a) {
  const baris = a.hpp.rincian
    .map(function (r) {
      return (
        "<tr><td>" +
        esc(r.nama) +
        (r.hilang
          ? ' <span class="badge badge-danger">tidak ditemukan</span>'
          : r.nonaktif
            ? ' <span class="badge badge-abu">nonaktif</span>'
            : "") +
        '</td><td class="kanan">' +
        esc(teksJumlah(r.jumlah, r.satuan)) +
        '</td><td class="kanan">' +
        rpFleksibel(bulat(r.hargaPerSatuan, 4)) +
        " / " +
        esc(r.satuan) +
        '</td><td class="kanan"><strong>' +
        rpFleksibel(bulat(r.biaya, 2)) +
        '</strong></td><td class="kanan">' +
        esc(qty(r.stok, r.satuan)) +
        "</td></tr>"
      );
    })
    .join("");
  return (
    '<div class="tabel-bungkus"><table class="tabel"><thead><tr>' +
    "<th>Bahan</th><th class='kanan'>Takaran</th><th class='kanan'>Harga</th><th class='kanan'>Biaya</th><th class='kanan'>Stok sekarang</th>" +
    "</tr></thead><tbody>" +
    baris +
    '</tbody><tfoot><tr><td colspan="3"><strong>Total HPP per porsi</strong></td><td class="kanan"><strong>' +
    rpFleksibel(bulat(a.hpp.total, 2)) +
    "</strong></td><td></td></tr></tfoot></table></div>"
  );
}

function htmlButirResep(items) {
  return (
    "<ul>" +
    items
      .map(
        (it) =>
          "<li>" +
          esc(it.nama) +
          ": " +
          esc(teksJumlah(it.jumlah, it.satuan)) +
          "</li>",
      )
      .join("") +
    "</ul>"
  );
}

function htmlRiwayat(daftar, versiAktif) {
  if (daftar.length === 0)
    return '<p class="bantuan">Belum ada riwayat versi.</p>';
  return (
    '<div class="riwayat-versi">' +
    daftar
      .map(function (v) {
        let isi;
        if (v.resepDingin.length && v.resepTerpisah) {
          isi =
            '<p class="riwayat-suhu">' +
            htmlChipSuhu("Panas") +
            "</p>" +
            htmlButirResep(v.resep) +
            '<p class="riwayat-suhu">' +
            htmlChipSuhu("Dingin") +
            "</p>" +
            htmlButirResep(v.resepDingin);
        } else if (v.resepDingin.length) {
          isi =
            htmlButirResep(v.resep) +
            '<p class="riwayat-suhu">Tambahan Dingin (cara lama)</p>' +
            htmlButirResep(v.resepDingin);
        } else {
          isi = htmlButirResep(v.resep);
        }
        return (
          "<details" +
          (v.versi === versiAktif ? " open" : "") +
          "><summary>" +
          '<span class="chip-versi">v' +
          v.versi +
          "</span>" +
          "<span>" +
          esc(v.tanggal) +
          "</span>" +
          "<span>HPP " +
          rpFleksibel(bulat(v.hpp, 2)) +
          (v.hppDingin > 0
            ? " / Dingin " + rpFleksibel(bulat(v.hppDingin, 2))
            : "") +
          " · harga jual " +
          rp(v.hargaJual) +
          (v.hargaDingin > 0 && v.hargaDingin !== v.hargaJual
            ? " / " + rp(v.hargaDingin)
            : "") +
          "</span>" +
          (v.versi === versiAktif
            ? '<span class="badge badge-ok">berlaku</span>'
            : "") +
          "</summary>" +
          (v.catatan
            ? '<p class="catatan">Catatan: ' + esc(v.catatan) + "</p>"
            : v.versi === 1
              ? '<p class="catatan">Versi awal.</p>'
              : "") +
          isi +
          "</details>"
        );
      })
      .join("") +
    "</div>"
  );
}

function bacaItemVersi(daftar) {
  return Array.isArray(daftar)
    ? daftar.map((it) => ({
        nama: String((it && it.nama) || ""),
        satuan: SATUAN_VALID.includes(it && it.satuan) ? it.satuan : "g",
        jumlah: Number(it && it.jumlah) || 0,
      }))
    : [];
}

// Satu blok angka + rincian resep untuk satu suhu
function htmlBlokSuhu(m, a) {
  const kl = kelasMargin(a.margin.persen);
  let isi;
  if (!a.adaResep) {
    isi =
      '<p class="bantuan">Resep ' +
      a.suhu +
      " belum diisi." +
      (adalahOwner && !m.yatim ? " Tekan Atur resep untuk mengisinya." : "") +
      "</p>";
  } else {
    isi =
      (a.ikutPanas
        ? '<div class="peringatan"><i class="fa-solid fa-circle-info"></i> Resep Dingin belum diatur sendiri, jadi sementara memakai resep Panas. Atur resep Dingin supaya takaran dan HPP-nya tepat.</div>'
        : "") +
      (a.hpp.adaBahanBermasalah
        ? '<div class="peringatan"><i class="fa-solid fa-triangle-exclamation"></i> Ada bahan di resep ini yang nonaktif atau tidak ditemukan, jadi HPP dan estimasi porsi mungkin tidak akurat.</div>'
        : "") +
      '<div class="detail-angka">' +
      "<div><span>Harga jual</span><strong>" +
      rp(a.harga) +
      "</strong></div>" +
      "<div><span>HPP per porsi</span><strong>" +
      rpFleksibel(bulat(a.hpp.total, 2)) +
      "</strong></div>" +
      "<div><span>Margin</span><strong>" +
      rpFleksibel(bulat(a.margin.rupiah, 2)) +
      ' <span class="badge badge-' +
      kl +
      '">' +
      teksPersen(a.margin.persen) +
      "</span></strong></div>" +
      "<div><span>Estimasi porsi</span><strong>" +
      num(a.porsi.porsi, 0) +
      "</strong>" +
      (a.porsi.pembatas
        ? '<span style="font-size:11px">' +
          esc(teksPembatas(a.porsi)) +
          "</span>"
        : "") +
      "</div></div>" +
      htmlRincian(a);
  }
  return (
    '<section class="detail-suhu ' +
    (a.suhu === "Dingin" ? "dingin" : "panas") +
    '"><div class="detail-suhu-kepala">' +
    htmlChipSuhu(a.suhu) +
    "<h3>Resep " +
    a.suhu +
    " (1 porsi)</h3>" +
    (adalahOwner && !m.yatim
      ? '<button type="button" class="btn-garis kecil" data-aksi-detail="edit" data-suhu="' +
        a.suhu +
        '"><i class="fa-solid fa-pen"></i> Atur resep</button>'
      : "") +
    "</div>" +
    isi +
    "</section>"
  );
}

async function bukaDetail(m, suhuFokus) {
  idDetailTerbuka = m.id;
  $("judulDetail").textContent = m.nama;
  const urutan = suhuTersedia(m).slice();
  if (suhuFokus === "Dingin" && urutan.length > 1) urutan.reverse();

  $("isiDetail").innerHTML =
    '<p class="bantuan">' +
    esc(m.kategori) +
    (m.adaResep ? " · versi resep berlaku: v" + m.versi : "") +
    (m.contoh
      ? " · data contoh"
      : m.yatim
        ? " · tidak ditemukan di Roadside"
        : m.manual
          ? " · menu manual"
          : " · dari Roadside") +
    (m.aktif ? "" : " · nonaktif") +
    "</p>" +
    urutan.map((s) => htmlBlokSuhu(m, analisisVarian(m, s))).join("") +
    (m.docId
      ? '<h3 class="detail-sub">Riwayat versi resep</h3>' +
        '<div id="areaRiwayat"><div class="skeleton"><span></span><span></span></div></div>'
      : "");

  $("dlgDetail").showModal();
  if (!m.docId) return;

  try {
    const snap = await getDocs(
      query(
        collection(db, "shops", shopId, "menus", m.docId, "versions"),
        orderBy("versi", "desc"),
      ),
    );
    if (idDetailTerbuka !== m.id) return; // sudah ditutup / ganti menu
    const daftar = snap.docs.map(function (d) {
      const x = d.data();
      return {
        versi: Number(x.versi) || 0,
        hpp: Number(x.hpp) || 0,
        hppDingin: Number(x.hppDingin) || 0,
        hargaJual: Number(x.hargaJual) || 0,
        hargaDingin: Number(x.hargaDingin) || 0,
        catatan: String(x.catatan || ""),
        tanggal: tanggalDariTs(x.createdAt),
        resep: bacaItemVersi(x.resep),
        resepDingin: bacaItemVersi(x.resepDingin),
        resepTerpisah: x.resepTerpisah === true,
      };
    });
    $("areaRiwayat").innerHTML = htmlRiwayat(daftar, m.versi);
  } catch (err) {
    console.error("Gagal memuat riwayat versi:", err);
    if (idDetailTerbuka === m.id)
      $("areaRiwayat").innerHTML =
        '<p class="bantuan">Riwayat versi belum bisa dimuat. Coba buka ulang.</p>';
  }
}

// ============================================================
// HAPUS MENU + RESEP (hanya di SmartStock, Roadside tidak disentuh)
// ============================================================

function konfirmasi({ judul, pesan, tombol, bahaya }) {
  return new Promise(function (selesai) {
    const dlg = $("dlgKonfirmasi");
    $("judulKonfirmasi").textContent = judul;
    $("pesanKonfirmasi").textContent = pesan;
    const ya = $("btnKonfirmasiYa");
    ya.textContent = tombol;
    ya.className = bahaya ? "btn-bahaya" : "btn-utama";

    function tutup(hasil) {
      ya.removeEventListener("click", onYa);
      $("btnKonfirmasiBatal").removeEventListener("click", onBatal);
      dlg.removeEventListener("close", onTutup);
      if (dlg.open) dlg.close();
      selesai(hasil);
    }
    function onYa() {
      tutup(true);
    }
    function onBatal() {
      tutup(false);
    }
    function onTutup() {
      tutup(false);
    }

    ya.addEventListener("click", onYa);
    $("btnKonfirmasiBatal").addEventListener("click", onBatal);
    dlg.addEventListener("close", onTutup);
    dlg.showModal();
  });
}

async function hapusMenu(m) {
  if (!adalahOwner || sedangHapus) return;
  if (!dataSiap() || galatMuat) {
    tampilkanToast("Data masih dimuat, coba lagi sebentar.");
    return;
  }
  const dariRoadside = !!m.roadsideId && !m.contoh;
  const adaDokumen = !!m.docId;

  let pesan = 'Menu "' + m.nama + '"';
  if (adaDokumen) pesan += " beserta resep dan semua riwayat versinya";
  pesan += " akan dihapus dari SmartStock.";
  if (dariRoadside)
    pesan +=
      " Menu di Roadside Angkringan TIDAK ikut terhapus, dan tidak akan muncul lagi di sini saat sinkron (bisa dipulihkan lewat tombol Pulihkan).";
  pesan +=
    " Catatan pemakaian stok yang lama tetap tersimpan. Tindakan ini tidak bisa dibatalkan.";

  const ya = await konfirmasi({
    judul: "Hapus menu dari SmartStock?",
    pesan: pesan,
    tombol: "Ya, hapus",
    bahaya: true,
  });
  if (!ya) return;

  sedangHapus = true;
  try {
    // 1. Hapus resep: semua dokumen versi dulu, dokumen menu di batch terakhir
    if (adaDokumen) {
      const refMenu = doc(koleksiMenu, m.docId);
      const snapVersi = await getDocs(collection(refMenu, "versions"));
      const refVersi = snapVersi.docs.map((d) => d.ref);
      for (let i = 0; i < refVersi.length; i += 400) {
        const batch = writeBatch(db);
        refVersi.slice(i, i + 400).forEach((r) => batch.delete(r));
        await batch.commit();
      }
      const batchAkhir = writeBatch(db);
      batchAkhir.delete(refMenu);
      await batchAkhir.commit();
    }

    // 2. Menu dari Roadside: catat supaya tidak muncul lagi saat sinkron
    if (dariRoadside) {
      await setDoc(
        refSinkron(),
        { dikecualikan: arrayUnion(m.roadsideId) },
        { merge: true },
      );
    }

    if (idDetailTerbuka === m.id && $("dlgDetail").open) $("dlgDetail").close();
    tampilkanToast('Menu "' + m.nama + '" dihapus dari SmartStock.');
  } catch (err) {
    console.error("Gagal menghapus menu:", err);
    tampilkanToast(pesanGalatFirebase(err));
  } finally {
    sedangHapus = false;
  }
}

async function pulihkanMenuDisembunyikan() {
  if (!adalahOwner || menuDikecualikan.size === 0) return;
  const ya = await konfirmasi({
    judul: "Pulihkan menu yang disembunyikan?",
    pesan:
      menuDikecualikan.size +
      " menu Roadside yang pernah dihapus dari SmartStock akan muncul lagi saat kamu menekan Sinkronkan dari Roadside. Resep yang sudah dihapus tidak kembali.",
    tombol: "Ya, pulihkan",
    bahaya: false,
  });
  if (!ya) return;
  try {
    await setDoc(refSinkron(), { dikecualikan: [] }, { merge: true });
    tampilkanToast(
      "Selesai. Tekan Sinkronkan dari Roadside untuk memunculkannya lagi.",
    );
  } catch (err) {
    console.error("Gagal memulihkan menu:", err);
    tampilkanToast(pesanGalatFirebase(err));
  }
}

// ============================================================
// START
// ============================================================

lindungiHalaman(function ({ user, profil }) {
  renderShell({ aktif: "resep-menu", user: user, profil: profil });

  uid = user.uid;
  shopId = profil.shopId;
  adalahOwner = profil.role === "owner";
  koleksiMenu = collection(db, "shops", shopId, "menus");

  $("chipMode").hidden = adalahOwner;
  $("btnSinkron").addEventListener("click", sinkronkanDariRoadside);
  $("btnManual").addEventListener("click", bukaFormManualBaru);
  $("btnPulihkan").addEventListener("click", pulihkanMenuDisembunyikan);

  renderSemua();

  function galatSnapshot(err) {
    console.error("Gagal memuat data:", err);
    bahanMuat = true;
    menuMuat = true;
    resepMuat = true;
    sinkronMuat = true;
    galatMuat =
      err && err.code === "permission-denied"
        ? "Akunmu belum punya akses ke data toko ini. Hubungi developer."
        : "Terjadi kesalahan saat memuat data. Muat ulang halaman atau cek koneksi internet.";
    renderSemua();
  }

  // Bahan baku (realtime) -> untuk pilihan resep, HPP, dan estimasi porsi
  onSnapshot(
    collection(db, "shops", shopId, "ingredients"),
    function (snap) {
      bahanSemua = snap.docs.map(bacaBahan);
      petaBahan = buatPetaBahan(bahanSemua);
      bahanMuat = true;
      renderSemua();
    },
    galatSnapshot,
  );

  // Resep milik SmartStock (realtime)
  onSnapshot(
    koleksiMenu,
    function (snap) {
      resepDocs = snap.docs.map(bacaResepDoc);
      resepMuat = true;
      gabungkanMenu();
      renderSemua();
    },
    galatSnapshot,
  );

  // Salinan menu Roadside hasil sinkron terakhir (realtime) -> inilah
  // yang ditampilkan sebagai daftar menu Roadside di halaman ini
  onSnapshot(
    refSinkron(),
    function (snap) {
      const x = snap.exists() ? snap.data() : null;
      menuDikecualikan = new Set(
        x && Array.isArray(x.dikecualikan) ? x.dikecualikan.map(String) : [],
      );
      menuTersinkron = (
        x && Array.isArray(x.items) ? x.items.map(bacaItemSinkron) : []
      ).filter((r) => !menuDikecualikan.has(r.rid));
      kategoriTersimpan = (x && Array.isArray(x.kategori) ? x.kategori : [])
        .map((k) => ({
          nama: String((k && k.nama) || "").trim(),
          ikon: String((k && k.ikon) || ""),
          urutan: Number(k && k.urutan) || 0,
        }))
        .filter((k) => k.nama)
        .sort((a, b) => a.urutan - b.urutan);
      waktuSinkron =
        x && x.syncedAt && typeof x.syncedAt.toDate === "function"
          ? x.syncedAt.toDate()
          : null;
      sinkronMuat = true;
      gabungkanMenu();
      renderSemua();
    },
    galatSnapshot,
  );

  // Kategori LIVE dari Roadside /Kategori (publik, hanya dibaca). Dipakai
  // untuk chip filter + urutannya, termasuk kategori yang belum punya menu.
  onSnapshot(
    collection(dbRoadside, "Kategori"),
    function (snap) {
      kategoriRoadside = snap.docs
        .map(function (d) {
          const x = d.data();
          return {
            nama: String(x.nama || "").trim(),
            ikon: String(x.ikon || ""),
            urutan: Number(x.urutan) || 0,
          };
        })
        .filter((k) => k.nama)
        .sort(
          (a, b) => a.urutan - b.urutan || a.nama.localeCompare(b.nama, "id"),
        );
      renderSemua();
    },
    function (err) {
      console.error("Gagal memuat kategori Roadside:", err);
    },
  );

  // Daftar menu LIVE dari Roadside /Menu (realtime, hanya dibaca). Hanya
  // dipakai untuk tombol sinkron (hitung perubahan + bahan salinan). Kalau
  // gagal dibaca, halaman tetap jalan dari salinan sinkron.
  onSnapshot(
    collection(dbRoadside, "Menu"),
    function (snap) {
      menuRoadside = snap.docs.map(bacaMenuRoadside);
      menuMuat = true;
      roadsideGalat = false;
      gabungkanMenu();
      renderSemua();
    },
    function (err) {
      console.error("Gagal memuat menu Roadside:", err);
      menuMuat = true;
      roadsideGalat = true;
      gabungkanMenu();
      renderSemua();
    },
  );

  // ---------- Toolbar ----------
  $("inputCari").addEventListener("input", function () {
    filter.q = this.value;
    renderSemua();
  });
  $("filterKategori").addEventListener("click", function (e) {
    const b = e.target.closest("[data-kategori]");
    if (!b) return;
    filter.kategori = b.getAttribute("data-kategori");
    renderSemua();
  });
  $("filterSuhu").addEventListener("click", function (e) {
    const b = e.target.closest("[data-suhu]");
    if (!b) return;
    filter.suhu = b.getAttribute("data-suhu");
    renderSemua();
  });
  $("urutan").addEventListener("change", function () {
    filter.urut = this.value;
    renderSemua();
  });
  $("cekBelumResep").addEventListener("change", function () {
    filter.belumResep = this.checked;
    renderSemua();
  });

  // ---------- Klik di daftar (delegasi) ----------
  $("areaDaftar").addEventListener("click", function (e) {
    const tombol = e.target.closest("[data-aksi]");
    if (tombol) {
      const aksi = tombol.getAttribute("data-aksi");
      if (aksi === "sinkron") return sinkronkanDariRoadside();
      if (aksi === "manual") return bukaFormManualBaru();
      const m = menuSemua.find((x) => x.id === tombol.getAttribute("data-id"));
      if (!m) return;
      const suhu = tombol.getAttribute("data-suhu") || "Panas";
      if (aksi === "lihat") return bukaDetail(m, suhu);
      if (aksi === "hapus") return hapusMenu(m);
      if (!adalahOwner || m.yatim) return;
      if (aksi === "edit") return bukaFormEdit(m, suhu);
      return;
    }
    // klik di baris / kartu (bukan tombol) -> buka detail
    const baris = e.target.closest("[data-id]");
    if (baris) {
      const m = menuSemua.find((x) => x.id === baris.getAttribute("data-id"));
      if (m) bukaDetail(m, baris.getAttribute("data-suhu"));
    }
  });

  // ---------- Form ----------
  $("formMenu").addEventListener("submit", simpanForm);
  $("btnBatal").addEventListener("click", () => $("dlgMenu").close());
  $("btnTutupModal").addEventListener("click", () => $("dlgMenu").close());

  // Menu manual: harga & suhu ikut menghitung margin di preview
  ["fHarga", "fHargaDingin"].forEach(function (id) {
    $(id).addEventListener("input", function () {
      if (!menuEdit || !menuEdit.manual) return;
      aturTabSuhu();
      perbaruiPreview();
    });
  });
  $("fSuhu").addEventListener("change", function () {
    if (!menuEdit || !menuEdit.manual) return;
    // Pindah ke "Dingin" saja: resep Panas yang sudah diisi dibawa
    if (this.value === "Dingin" && itemDariBaris(barisDingin).length === 0)
      barisDingin = barisResep.map((r) => barisBaru(r.bahanId, r.jumlah));
    // Pindah dari "Dingin" saja: resep Dingin dibawa ke Panas
    if (this.value !== "Dingin" && itemDariBaris(barisResep).length === 0)
      barisResep = barisDingin.length
        ? barisDingin.map((r) => barisBaru(r.bahanId, r.jumlah))
        : [barisBaru()];
    aturTabSuhu();
    renderBarisResep();
  });

  // Salin resep Panas ke Dingin (lalu owner tinggal ubah takarannya)
  $("btnSalinPanas").addEventListener("click", function () {
    const isi = barisResep.filter((r) => r.bahanId || r.jumlah.trim());
    if (isi.length === 0) {
      tampilkanToast("Resep Panas masih kosong.");
      return;
    }
    if (
      itemDariBaris(barisDingin).length > 0 &&
      !window.confirm("Ganti resep Dingin dengan salinan resep Panas?")
    )
      return;
    barisDingin = isi.map((r) => barisBaru(r.bahanId, r.jumlah));
    renderBarisResep();
    tampilkanToast("Resep Panas disalin. Sesuaikan takaran Dingin-nya.");
  });

  // Dua daftar baris: resep dasar dan tambahan Dingin
  function pasangDaftarBaris(idTombolTambah, idArea, ambil, ganti, wajibAda) {
    $(idTombolTambah).addEventListener("click", function () {
      if (ambil().length >= MAKS_BARIS_RESEP) {
        tampilkanToast("Maksimal " + MAKS_BARIS_RESEP + " bahan per resep.");
        return;
      }
      ganti(ambil().concat([barisBaru()]));
      renderBarisResep();
      const pilih = $(idArea).querySelectorAll('[data-f="bahan"]');
      pilih[pilih.length - 1].focus();
    });

    const area = $(idArea);
    function barisDari(el) {
      const wadah = el.closest(".baris-resep");
      if (!wadah) return null;
      const k = Number(wadah.getAttribute("data-k"));
      return ambil().find((r) => r.k === k) || null;
    }
    area.addEventListener("input", function (e) {
      if (e.target.getAttribute("data-f") !== "jumlah") return;
      const r = barisDari(e.target);
      if (!r) return;
      r.jumlah = e.target.value;
      perbaruiBaris(r);
      perbaruiPreview();
    });
    area.addEventListener("change", function (e) {
      if (e.target.getAttribute("data-f") !== "bahan") return;
      const r = barisDari(e.target);
      if (!r) return;
      r.bahanId = e.target.value;
      perbaruiBaris(r);
      perbaruiPreview();
    });
    area.addEventListener("click", function (e) {
      const tombol = e.target.closest('[data-f="hapus"]');
      if (!tombol) return;
      const r = barisDari(tombol);
      if (!r) return;
      const sisa = ambil().filter((x) => x.k !== r.k);
      if (sisa.length === 0 && wajibAda) sisa.push(barisBaru());
      ganti(sisa);
      renderBarisResep();
    });
  }
  pasangDaftarBaris(
    "btnTambahBaris",
    "barisResep",
    () => barisResep,
    (d) => (barisResep = d),
    true,
  );
  pasangDaftarBaris(
    "btnTambahDingin",
    "barisDingin",
    () => barisDingin,
    (d) => (barisDingin = d),
    false,
  );
  $("tabDasar").addEventListener("click", () => pilihTab("dasar"));
  $("tabDingin").addEventListener("click", () => pilihTab("dingin"));

  // ---------- Detail ----------
  $("btnTutupDetail").addEventListener("click", () => $("dlgDetail").close());
  $("isiDetail").addEventListener("click", function (e) {
    const b = e.target.closest('[data-aksi-detail="edit"]');
    if (!b || !adalahOwner) return;
    const m = menuSemua.find((x) => x.id === idDetailTerbuka);
    if (!m || m.yatim) return;
    const suhu = b.getAttribute("data-suhu");
    $("dlgDetail").close();
    bukaFormEdit(m, suhu);
  });
  $("dlgDetail").addEventListener("close", function () {
    idDetailTerbuka = null;
  });
});
