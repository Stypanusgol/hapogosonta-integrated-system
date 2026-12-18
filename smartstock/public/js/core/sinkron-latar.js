// sinkron-latar.js
// ============================================================
// Sinkronisasi stok di LATAR BELAKANG: pesanan Roadside yang sudah masuk
// tahap produksi otomatis mengurangi stok bahan baku, dari halaman
// SmartStock MANA PUN yang sedang terbuka (bukan hanya Stock Usage).
// Dipasang dari core/layout.js (renderShell), jadi berjalan di semua
// halaman setelah login.
//
// Aturan yang sama dengan halaman Stock Usage:
// - Hanya pesanan Roadside yang statusnya "produksi" (diproses / selesai
//   belum bayar / selesai) dan tidak batal.
// - Bahan dikurangi menurut resep menu + SUHU pesanan (Panas = resep
//   dasar, Dingin = resep dasar + tambahan Dingin), lihat core/penggunaan.js.
// - IDEMPOTEN: catatan memakai ID tetap "order_{idPesanan}" dan dicek ulang
//   di dalam transaksi, jadi dua tab / dua perangkat / halaman Stock Usage
//   yang berjalan bersamaan tidak pernah memotong stok dua kali.
// - Pesanan yang menunya belum punya resep ditunda, lalu diproses otomatis
//   begitu resepnya diisi.
//
// TITIK MULAI: kalau owner belum pernah mengaturnya, saat ini juga
// ditetapkan = SEKARANG (pesanan lama tidak dipotong). Owner bisa
// mengubahnya di halaman Stock Usage. Staff tidak bisa menetapkannya.
//
// Syarat: ada sesi admin Roadside di browser ini (login email + kata sandi
// yang sama di SmartStock menyambungkannya otomatis). Tanpa itu modul diam
// saja. Tetap hanya berjalan selama ada halaman SmartStock yang terbuka;
// untuk 24 jam tanpa halaman terbuka perlu Cloud Function.
//
// Halaman Stock Usage menjalankan sinkronisasinya sendiri (dengan tampilan
// pesanan tertunda), jadi di halaman itu modul ini hanya menetapkan titik
// mulai.
// ============================================================

import { db, authRoadside } from "./firebase-config.js";
import { siapRoadside } from "./roadside-auth.js";
import { langgananPesanan } from "./roadside-pesanan.js";
import { bulat, rencanaPesanan } from "./penggunaan.js";
import {
  collection,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SATUAN_VALID = ["g", "ml", "pcs"];
const BATAS_RIWAYAT = 500;

let sudahJalan = false;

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

function bacaMenu(d) {
  const x = d.data();
  return {
    docId: d.id,
    roadsideId: String(x.roadsideId || ""),
    contoh: x.contoh === true,
    nama: String(x.nama || "(tanpa nama)"),
    aktif: x.aktif !== false,
    versi: Number(x.versi) || 1,
    hargaJual: Number(x.hargaJual) || 0,
    resep: bacaItemResep(x.resep),
    resepDingin: bacaItemResep(x.resepDingin),
    // true = resepDingin adalah resep LENGKAP Dingin (bukan tambahan)
    resepTerpisah: x.resepTerpisah === true,
  };
}

function bacaBahan(d) {
  const x = d.data();
  return {
    id: d.id,
    nama: String(x.nama || "(tanpa nama)"),
    satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
  };
}

// Harga modal per satuan dasar; kosong/tidak valid -> null (bukan 0)
function hargaModalBahan(dataBahan) {
  const h = dataBahan ? dataBahan.hargaPerSatuan : null;
  if (h === null || h === undefined || h === "") return null;
  const n = Number(h);
  return isFinite(n) && n >= 0 ? n : null;
}

// Owner: tetapkan titik mulai kalau belum ada (hanya sekali, tidak menimpa)
async function pastikanTitikMulai(refPengaturan) {
  const snap = await getDoc(refPengaturan);
  if (snap.exists() && snap.data().mulaiSinkron) return;
  await setDoc(
    refPengaturan,
    { mulaiSinkron: Timestamp.now() },
    { merge: true },
  );
}

export function mulaiSinkronLatar({ user, profil, aktif }) {
  if (sudahJalan) return;
  if (!user || !profil || !profil.shopId || profil.status === "pending") return;
  sudahJalan = true;

  const shopId = profil.shopId;
  const uid = user.uid;
  const adalahOwner = profil.role === "owner";
  const namaPengguna =
    ((profil.namaDepan || "") + " " + (profil.namaBelakang || "")).trim() ||
    user.email ||
    "";

  const refPengaturan = doc(db, "shops", shopId, "settings", "roadsideSync");
  const koleksiBahan = collection(db, "shops", shopId, "ingredients");
  const koleksiMenu = collection(db, "shops", shopId, "menus");
  const koleksiUsage = collection(db, "shops", shopId, "stockUsage");

  // 1. Titik mulai (owner saja)
  const siapMulai = adalahOwner
    ? pastikanTitikMulai(refPengaturan).catch((err) =>
        console.warn("Sinkron latar: titik mulai gagal ditetapkan:", err.code),
      )
    : Promise.resolve();

  // Di Stock Usage, sinkronisasinya dijalankan halaman itu sendiri
  if (aktif === "stock-usage") return;

  // 2. State
  let mulai = null;
  const sudahDiproses = new Set();
  const gagal = new Set();
  let menuSemua = [];
  let petaBahan = new Map();
  let pesanan = [];
  const siap = {
    pengaturan: false,
    menu: false,
    bahan: false,
    riwayat: false,
    pesanan: false,
  };
  let sedang = false;
  let ulang = false;

  function semuaSiap() {
    return (
      siap.pengaturan &&
      siap.menu &&
      siap.bahan &&
      siap.riwayat &&
      siap.pesanan &&
      !!mulai
    );
  }

  async function simpan(o, rc) {
    const refUsage = doc(koleksiUsage, "order_" + o.id);
    const idBahan = [...rc.total.keys()];
    return runTransaction(db, async function (tx) {
      const sUsage = await tx.get(refUsage);
      if (sUsage.exists()) return "sudah";

      const refs = idBahan.map((id) => doc(koleksiBahan, id));
      const snaps = [];
      for (let i = 0; i < refs.length; i++) snaps.push(await tx.get(refs[i]));

      const rincian = [];
      const tulis = [];
      const hilang = [];
      snaps.forEach(function (snap, i) {
        const id = idBahan[i];
        const jumlah = rc.total.get(id);
        const cadangan = petaBahan.get(id);
        if (!snap.exists()) {
          hilang.push(cadangan ? cadangan.nama : id);
          return;
        }
        const x = snap.data();
        const sebelum = Number(x.currentStock) || 0;
        const sesudah = Math.max(0, bulat(sebelum - jumlah, 6));
        rincian.push({
          bahanId: id,
          bahanNama: String(x.nama || (cadangan && cadangan.nama) || id),
          satuan: SATUAN_VALID.includes(x.satuan) ? x.satuan : "g",
          jumlah: jumlah,
          stokSebelum: sebelum,
          stokSesudah: sesudah,
          kurang: Math.max(0, bulat(jumlah - sebelum, 6)),
          hargaPerSatuan: hargaModalBahan(x),
        });
        tulis.push({ ref: refs[i], sesudah: sesudah });
      });

      if (!rincian.length)
        throw new Error("Semua bahan di resep pesanan ini sudah dihapus.");

      tulis.forEach((t) =>
        tx.update(t.ref, {
          currentStock: t.sesudah,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        }),
      );
      tx.set(refUsage, {
        jenis: "otomatis",
        orderId: o.id,
        sumberPesanan: o.sumber,
        labelPesanan: o.label,
        tanggal: Timestamp.fromDate(o.waktu),
        items: rc.items,
        rincian: rincian,
        hilang: hilang,
        dilewati: false,
        adaKurang: rincian.some((r) => r.kurang > 0),
        batal: false,
        createdAt: serverTimestamp(),
        createdBy: uid,
        createdByNama: namaPengguna,
      });
      return "baru";
    });
  }

  async function jalankan() {
    if (!semuaSiap()) return;
    if (sedang) {
      ulang = true;
      return;
    }
    sedang = true;
    let berhasil = 0;
    try {
      const kandidat = pesanan
        .filter(
          (o) =>
            o.produksi &&
            !o.batal &&
            o.waktu &&
            o.waktu >= mulai &&
            !sudahDiproses.has(o.id) &&
            !gagal.has(o.id),
        )
        .sort((a, b) => a.waktu - b.waktu);

      for (let i = 0; i < kandidat.length; i++) {
        const o = kandidat[i];
        const rc = rencanaPesanan(o, menuSemua, petaBahan);
        if (!rc.ok) continue; // menu belum punya resep: tunggu resepnya diisi
        try {
          const hasil = await simpan(o, rc);
          sudahDiproses.add(o.id);
          if (hasil === "baru") berhasil += 1;
        } catch (err) {
          console.warn("Sinkron latar: gagal memproses pesanan", o.id, err);
          gagal.add(o.id);
          if (err && err.code === "permission-denied") break;
        }
      }
    } finally {
      sedang = false;
      if (berhasil) {
        window.dispatchEvent(
          new CustomEvent("smartstock:sinkron-stok", {
            detail: { jumlah: berhasil },
          }),
        );
      }
      if (ulang) {
        ulang = false;
        setTimeout(jalankan, 0);
      }
    }
  }

  function galat(nama) {
    return function (err) {
      console.warn(
        "Sinkron latar: gagal membaca " + nama + ":",
        err && err.code,
      );
    };
  }

  // 3. Langganan data (semuanya realtime; tiap perubahan memicu jalankan())
  siapMulai.then(function () {
    onSnapshot(
      refPengaturan,
      function (snap) {
        const t = snap.exists() ? snap.data().mulaiSinkron : null;
        mulai = t && typeof t.toDate === "function" ? t.toDate() : null;
        const dihapus = snap.exists() ? snap.data().orderDihapus : null;
        if (Array.isArray(dihapus))
          dihapus.forEach((id) => sudahDiproses.add(String(id)));
        siap.pengaturan = true;
        jalankan();
      },
      galat("pengaturan"),
    );
    onSnapshot(
      koleksiMenu,
      function (snap) {
        menuSemua = snap.docs.map(bacaMenu);
        siap.menu = true;
        jalankan();
      },
      galat("menu"),
    );
    onSnapshot(
      koleksiBahan,
      function (snap) {
        petaBahan = new Map(snap.docs.map(bacaBahan).map((b) => [b.id, b]));
        siap.bahan = true;
        jalankan();
      },
      galat("bahan"),
    );
    onSnapshot(
      query(koleksiUsage, orderBy("tanggal", "desc"), limit(BATAS_RIWAYAT)),
      function (snap) {
        snap.docs.forEach(function (d) {
          const x = d.data();
          if (x.jenis !== "manual" && x.orderId)
            sudahDiproses.add(String(x.orderId));
        });
        siap.riwayat = true;
        jalankan();
      },
      galat("riwayat"),
    );

    // Pesanan Roadside: butuh sesi admin Roadside; tanpa itu diam saja
    siapRoadside.then(function () {
      if (!authRoadside.currentUser) return;
      langgananPesanan(function (daftar) {
        pesanan = daftar;
        siap.pesanan = true;
        jalankan();
      }, galat("pesanan Roadside"));
    });
  });
}
