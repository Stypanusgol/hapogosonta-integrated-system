import { db } from "./firebase-config.js";
import {
  collection,
  getDoc,
  doc,
  serverTimestamp,
  writeBatch,
  arrayUnion,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  buatKodeBaru,
  kodeUntukDipakaiUlang,
  simpanKodeLokal,
} from "./kode-pelanggan.js";

// ============================================================
// struk.js — dua mode dalam satu halaman:
//
// 1) MODE CHECKOUT (tanpa ?id=)
//    Menampilkan rincian pesanan dari sessionStorage. Begitu pembeli
//    memilih metode bayar (Cash / QRIS), pesanan langsung dibuat di
//    koleksi "Pesanan" dengan status "diproses" + dibayarPada, artinya
//    SUDAH BAYAR: langsung masuk dashboard admin, notifikasi pesanan
//    masuk, dan terhitung ke pendapatan hari ini.
//
// 2) MODE STRUK (?id=<id pesanan>)
//    Struk pesanan, dibaca dari "Pesanan". Dibuka dari halaman
//    order.html lewat tombol "Lihat Struk".
// ============================================================

const KUNCI_STRUK = "roadside_struk_data";
const KUNCI_TRACKING = "roadside_tracking_pesanan";

document.addEventListener("DOMContentLoaded", function () {
  const idStruk = new URLSearchParams(window.location.search).get("id");

  // ------------------------------------------------------------
  // Elemen
  // ------------------------------------------------------------
  const btnBack = document.getElementById("btnBack");
  const topbarJudul = document.getElementById("topbarJudul");
  const strukNomor = document.getElementById("strukNomor");
  const strukTanggal = document.getElementById("strukTanggal");
  const strukJam = document.getElementById("strukJam");
  const strukMeja = document.getElementById("strukMeja");
  const strukNama = document.getElementById("strukNama");
  const strukItemList = document.getElementById("strukItemList");
  const strukTotal = document.getElementById("strukTotal");
  const strukArea = document.getElementById("strukArea");

  const btnCetak = document.getElementById("btnCetak");
  const btnDownload = document.getElementById("btnDownload");
  const btnBayarPesanan = document.getElementById("btnBayarPesanan");

  const modalBayar = document.getElementById("modalBayar");
  const modalBayarClose = document.getElementById("modalBayarClose");
  const modalBayarTotal = document.getElementById("modalBayarTotal");
  const btnMetodeCash = document.getElementById("btnMetodeCash");
  const btnMetodeQr = document.getElementById("btnMetodeQr");
  const infoCash = document.getElementById("infoCash");
  const btnOkeCash = document.getElementById("btnOkeCash");

  // ------------------------------------------------------------
  // Helper
  // ------------------------------------------------------------
  function formatRupiah(angka) {
    return "Rp " + Number(angka || 0).toLocaleString("id-ID");
  }

  function escapeHtml(teks) {
    const d = document.createElement("div");
    d.textContent = teks == null ? "" : String(teks);
    return d.innerHTML;
  }

  function tampilkanToastError(pesan) {
    const toast = document.createElement("div");
    toast.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);" +
      "background:#2a1412;color:#f6efe7;border:1px solid rgba(225,92,79,.5);" +
      "padding:11px 18px;border-radius:16px;font:600 13px Inter,sans-serif;" +
      "z-index:9999;max-width:90vw;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.35)";
    toast.textContent = pesan;
    document.body.appendChild(toast);
    setTimeout(function () {
      toast.remove();
    }, 5000);
  }

  // ------------------------------------------------------------
  // Render struk (dipakai kedua mode)
  // ------------------------------------------------------------
  function renderStruk(data) {
    strukNomor.textContent = data.nomorPesanan || "-";
    strukTanggal.textContent = data.waktu.toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
    strukJam.textContent =
      data.waktu.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      }) + " WIB";
    strukMeja.textContent = data.meja || "-";
    strukNama.textContent = data.namaPembeli || "-";

    strukItemList.innerHTML = "";
    (data.items || []).forEach(function (item) {
      const subtotal = item.harga * item.qty;
      const baris = document.createElement("div");
      baris.className = "struk-item";
      baris.innerHTML =
        '<div class="struk-item-nama-row"><span>' +
        escapeHtml(item.nama) +
        "</span><span>" +
        formatRupiah(subtotal) +
        '</span></div><div class="struk-item-detail-row"><span>' +
        item.qty +
        " x " +
        formatRupiah(item.harga) +
        "</span></div>";
      strukItemList.appendChild(baris);
    });

    strukTotal.textContent = formatRupiah(data.total);
    if (modalBayarTotal) modalBayarTotal.textContent = formatRupiah(data.total);
  }

  function sembunyikanAksiBayar() {
    btnBayarPesanan.style.display = "none";
  }

  // ============================================================
  // MODE 2 — STRUK PESANAN YANG SUDAH DIBAYAR
  // ============================================================
  if (idStruk) {
    topbarJudul.textContent = "Struk Pesanan";
    sembunyikanAksiBayar();
    btnBack.addEventListener("click", function () {
      window.location.href = "order.html";
    });

    getDoc(doc(db, "Pesanan", idStruk))
      .then(function (snap) {
        if (!snap.exists()) {
          window.location.replace("order.html");
          return;
        }
        const d = snap.data();
        renderStruk({
          nomorPesanan: d.nomorPesanan,
          namaPembeli: d.namaPembeli,
          meja: d.meja,
          items: d.items,
          total: d.total,
          waktu: d.dibayarPada
            ? d.dibayarPada.toDate()
            : d.waktu
              ? d.waktu.toDate()
              : new Date(),
        });

        // Baris "Pembayaran: Lunas (Cash/QRIS)" di bawah Atas Nama
        const labelMetode = d.metodeBayar === "qris" ? "QRIS" : "Cash";
        const baris = document.createElement("div");
        baris.className = "struk-info-row";
        baris.innerHTML =
          "<span>Pembayaran</span><span>LUNAS (" + labelMetode + ")</span>";
        strukNama.parentElement.insertAdjacentElement("afterend", baris);

        // Baris "Kode Pelanggan" (buat buka lagi pesanan dari halaman awal)
        if (d.kodePelanggan) {
          const barisKode = document.createElement("div");
          barisKode.className = "struk-info-row";
          barisKode.innerHTML =
            "<span>Kode Pelanggan</span><span>" + d.kodePelanggan + "</span>";
          baris.insertAdjacentElement("afterend", barisKode);
        }
      })
      .catch(function (err) {
        console.error("struk: gagal memuat struk:", err);
        tampilkanToastError("Gagal memuat struk. Cek koneksi lalu coba lagi.");
      });

    pasangCetakDanDownload(idStruk);
    return;
  }

  // ============================================================
  // MODE 1 — CHECKOUT
  // ============================================================
  const rawData = sessionStorage.getItem(KUNCI_STRUK);
  if (!rawData) {
    window.location.replace("menu.html");
    return;
  }

  let dataPesanan;
  try {
    dataPesanan = JSON.parse(rawData);
  } catch (err) {
    window.location.replace("menu.html");
    return;
  }

  topbarJudul.textContent = "Rincian Pesanan";

  function simpanSesi() {
    sessionStorage.setItem(KUNCI_STRUK, JSON.stringify(dataPesanan));
  }

  function buatNomorPesanan() {
    if (dataPesanan.nomorPesanan) return dataPesanan.nomorPesanan;
    const basis = dataPesanan.userId || "RS";
    const acak = Math.floor(100 + Math.random() * 900);
    dataPesanan.nomorPesanan = basis + "-" + acak;
    simpanSesi();
    return dataPesanan.nomorPesanan;
  }

  renderStruk({
    nomorPesanan: buatNomorPesanan(),
    namaPembeli: dataPesanan.namaPembeli,
    meja: dataPesanan.meja,
    items: dataPesanan.items,
    total: dataPesanan.total,
    waktu: dataPesanan.waktu ? new Date(dataPesanan.waktu) : new Date(),
  });

  // Pesanan ini sudah dibuat sebagai QRIS (mis. pembeli
  // menekan tombol back dari qrcode.html) -> lanjutkan, jangan buat ulang.
  if (dataPesanan.firestoreId && dataPesanan.metodeBayar === "qris") {
    btnBayarPesanan.innerHTML =
      '<i class="fa-solid fa-qrcode"></i> Lanjutkan Pembayaran QRIS';
  }

  btnBack.addEventListener("click", function () {
    window.location.href = "menu.html";
  });

  pasangCetakDanDownload(dataPesanan.userId || "roadside");

  // ------------------------------------------------------------
  // Popup pilih metode bayar
  // ------------------------------------------------------------
  function bukaModalBayar() {
    infoCash.classList.remove("show");
    modalBayar.classList.add("show");
  }
  function tutupModalBayar() {
    modalBayar.classList.remove("show");
  }

  btnBayarPesanan.addEventListener("click", function () {
    if (dataPesanan.firestoreId && dataPesanan.metodeBayar === "qris") {
      window.location.href = "qrcode.html";
      return;
    }
    bukaModalBayar();
  });
  modalBayarClose.addEventListener("click", tutupModalBayar);
  modalBayar.addEventListener("click", function (e) {
    if (e.target === modalBayar) tutupModalBayar();
  });

  btnMetodeCash.addEventListener("click", function () {
    infoCash.classList.add("show");
  });

  // ------------------------------------------------------------
  // Buat pesanan "Sudah Bayar (Diproses)" begitu metode dipilih.
  // ------------------------------------------------------------
  let sedangMembuat = false;

  // Kode pelanggan: pakai yang lama kalau orangnya sama (pesan lagi),
  // kalau belum punya -> buat baru & pastikan belum dipakai orang lain.
  async function siapkanKode(paksaBaru) {
    const nama = dataPesanan.namaPembeli || "";
    const lama = paksaBaru
      ? null
      : kodeUntukDipakaiUlang(nama, dataPesanan.meja);
    if (lama) return { kode: lama, baru: false };

    for (let i = 0; i < 5; i++) {
      const kode = buatKodeBaru(nama, dataPesanan.meja);
      const snap = await getDoc(doc(db, "KodePelanggan", kode));
      if (!snap.exists()) return { kode: kode, baru: true };
    }
    throw new Error("Gagal membuat kode pelanggan unik");
  }

  // Pesanan + kode pelanggan ditulis dalam SATU batch (atomik):
  // kalau salah satu gagal, dua-duanya batal.
  async function simpanPesananDenganKode(pesananRef, isiPesanan, infoKode) {
    const batch = writeBatch(db);
    batch.set(pesananRef, { ...isiPesanan, kodePelanggan: infoKode.kode });

    const kodeRef = doc(db, "KodePelanggan", infoKode.kode);
    if (infoKode.baru) {
      batch.set(kodeRef, {
        nama: dataPesanan.namaPembeli || "-",
        meja: String(dataPesanan.meja || "-"),
        userId: dataPesanan.userId || "-",
        pesanan: [pesananRef.id],
        dibuatPada: serverTimestamp(),
        diubahPada: serverTimestamp(),
      });
    } else {
      batch.update(kodeRef, {
        pesanan: arrayUnion(pesananRef.id),
        diubahPada: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  async function buatPesananDibayar(metode) {
    // Pesanan ini sudah pernah dibuat (mis. balik dari qrcode.html)
    if (dataPesanan.firestoreId) return dataPesanan.firestoreId;
    if (sedangMembuat) return null;
    sedangMembuat = true;
    try {
      const pesananRef = doc(collection(db, "Pesanan"));
      const isiPesanan = {
        nomorPesanan: buatNomorPesanan(),
        namaPembeli: dataPesanan.namaPembeli || "-",
        meja: dataPesanan.meja || "-",
        userId: dataPesanan.userId || "-",
        items: dataPesanan.items || [],
        total: dataPesanan.total || 0,
        status: "diproses",
        metodeBayar: metode,
        waktuLokal: dataPesanan.waktu || new Date().toISOString(),
        waktu: serverTimestamp(),
        dibayarPada: serverTimestamp(),
      };

      let infoKode = await siapkanKode(false);
      try {
        await simpanPesananDenganKode(pesananRef, isiPesanan, infoKode);
      } catch (errKode) {
        // Kode lama ditolak (mis. sudah dihapus admin / riwayat penuh)
        // -> coba sekali lagi dengan kode baru biar pembayaran nggak macet.
        if (infoKode.baru) throw errKode;
        console.warn("struk: kode lama ditolak, buat kode baru:", errKode);
        infoKode = await siapkanKode(true);
        await simpanPesananDenganKode(pesananRef, isiPesanan, infoKode);
      }

      if (infoKode.baru) {
        simpanKodeLokal(
          infoKode.kode,
          dataPesanan.namaPembeli || "",
          dataPesanan.meja || "",
        );
      }

      dataPesanan.firestoreId = pesananRef.id;
      dataPesanan.metodeBayar = metode;
      dataPesanan.kodePelanggan = infoKode.kode;
      // Menyembunyikan FAB "Pesanan Saya" di menu.html
      dataPesanan.sudahDibayar = true;
      simpanSesi();

      localStorage.setItem(
        KUNCI_TRACKING,
        JSON.stringify({
          firestoreId: pesananRef.id,
          nomorPesanan: dataPesanan.nomorPesanan,
          metode: metode,
        }),
      );
      return pesananRef.id;
    } catch (err) {
      console.error("struk: gagal membuat pesanan:", err);
      tampilkanToastError(
        "Gagal memproses pesanan (cek koneksi internet), coba lagi ya.",
      );
      return null;
    } finally {
      sedangMembuat = false;
    }
  }

  btnOkeCash.addEventListener("click", async function () {
    btnOkeCash.disabled = true;
    const id = await buatPesananDibayar("cash");
    btnOkeCash.disabled = false;
    if (!id) return;
    // Data struk sesi ini tidak dipakai lagi (cash tidak butuh QR)
    sessionStorage.removeItem(KUNCI_STRUK);
    window.location.href = "order.html";
  });

  btnMetodeQr.addEventListener("click", async function () {
    btnMetodeQr.disabled = true;
    const id = await buatPesananDibayar("qris");
    btnMetodeQr.disabled = false;
    if (!id) return;
    window.location.href = "qrcode.html";
  });

  // ------------------------------------------------------------
  // Cetak & download (dipakai kedua mode)
  // ------------------------------------------------------------
  function pasangCetakDanDownload(namaFile) {
    btnCetak.addEventListener("click", function () {
      window.print();
    });

    btnDownload.addEventListener("click", async function () {
      btnDownload.disabled = true;
      const teksAsli = btnDownload.innerHTML;
      btnDownload.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> Menyiapkan...';
      try {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        const canvas = await html2canvas(strukArea, {
          backgroundColor: "#ffffff",
          scale: 3,
          useCORS: true,
          scrollX: -window.scrollX,
          scrollY: -window.scrollY,
          windowWidth: document.documentElement.scrollWidth,
          windowHeight: document.documentElement.scrollHeight,
        });
        const link = document.createElement("a");
        link.href = canvas.toDataURL("image/png");
        link.download = "struk-" + namaFile + ".png";
        document.body.appendChild(link);
        link.click();
        link.remove();
      } catch (err) {
        console.error("Gagal membuat PNG struk:", err);
        alert("Waduh, gagal menyiapkan file struk. Coba lagi ya.");
      } finally {
        btnDownload.disabled = false;
        btnDownload.innerHTML = teksAsli;
      }
    });
  }
});
