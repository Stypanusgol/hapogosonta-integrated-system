// ============================================================
// qrcode.js — halaman Scan QR (QRIS).
// Pesanan sudah dibuat (status "Sudah Bayar (Diproses)") saat
// pembeli memilih QRIS di struk.html; halaman ini hanya menampilkan
// QR & tombol kirim bukti ke WhatsApp. Setelah itu pembeli diarahkan
// ke order.html untuk memantau pesanannya.
// ============================================================

document.addEventListener("DOMContentLoaded", function () {
  const rawData = sessionStorage.getItem("roadside_struk_data");
  if (!rawData) {
    window.location.replace("order.html");
    return;
  }

  let dataPesanan;
  try {
    dataPesanan = JSON.parse(rawData);
  } catch (err) {
    window.location.replace("menu.html");
    return;
  }

  // Belum memilih metode bayar -> balik ke rincian pesanan
  if (!dataPesanan.firestoreId) {
    window.location.replace("struk.html");
    return;
  }

  const btnBack = document.getElementById("btnBack");
  const btnKembaliStruk = document.getElementById("btnKembaliStruk");
  const btnKirimBukti = document.getElementById("btnKirimBukti");
  const qrTotal = document.getElementById("qrTotal");
  const qrNomor = document.getElementById("qrNomor");
  const qrNama = document.getElementById("qrNama");

  const NOMOR_WA_TOKO = "6283867005939";

  function formatRupiah(angka) {
    return "Rp " + Number(angka).toLocaleString("id-ID");
  }

  const nomorPesanan = dataPesanan.nomorPesanan || "-";
  const namaPembeli = dataPesanan.namaPembeli || "-";
  const total = dataPesanan.total || 0;

  qrTotal.textContent = formatRupiah(total);
  qrNomor.textContent = nomorPesanan;
  qrNama.textContent = namaPembeli;

  const pesanWa =
    "Halo Roadside! Saya sudah transfer pembayaran untuk pesanan *" +
    nomorPesanan +
    "* a.n. " +
    namaPembeli +
    " dengan total *" +
    formatRupiah(total) +
    "*. Berikut saya kirimkan bukti pembayarannya 🙏";

  btnKirimBukti.href =
    "https://wa.me/" + NOMOR_WA_TOKO + "?text=" + encodeURIComponent(pesanWa);

  function keOrder() {
    window.location.href = "order.html";
  }

  btnBack.addEventListener("click", keOrder);
  btnKembaliStruk.addEventListener("click", keOrder);
  btnKembaliStruk.innerHTML =
    '<i class="fa-solid fa-route"></i> Lihat Status Pesanan';

  function tampilkanToast(teks) {
    const existing = document.querySelector(".toast-kirim-bukti");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.className = "toast-kirim-bukti";
    toast.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);" +
      "background:#12281a;color:#f6efe7;border:1px solid rgba(63,174,88,.5);" +
      "padding:11px 18px;border-radius:999px;font:600 13px Inter,sans-serif;" +
      "z-index:9999;max-width:90vw;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.35)";
    toast.textContent = teks;
    document.body.appendChild(toast);
    setTimeout(function () {
      toast.remove();
    }, 4000);
  }

  // Link WhatsApp terbuka di tab baru; halaman ini tetap di tempat.
  btnKirimBukti.addEventListener("click", function () {
    tampilkanToast("✅ Terima kasih! Pantau pesananmu lewat Status Pesanan.");
  });
});
