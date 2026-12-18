// keuangan-hitung.js
// ============================================================
// Semua rumus keuangan di SATU tempat. Dipakai Dashboard dan halaman
// Keuangan supaya angkanya selalu sama. Semua fungsi MURNI (tidak
// menyentuh Firestore/DOM), sama seperti core/penggunaan.js.
//
// Bentuk data masukan:
//
//   pesanan (dari roadside-pesanan.js, langkah berikutnya):
//     { id, waktu: Date|null, selesai: boolean, total: number,
//       metodeBayar: "cash" | "qris" | "", sumber: "Kasir" | "Online" }
//     Hanya pesanan dengan selesai === true yang dihitung sebagai
//     pendapatan.
//
//   stockIn (halaman Pembelian):
//     { id, tanggal: Date|null, totalHarga: number|null, batal: boolean }
//
//   stockUsage (halaman Stock Usage):
//     { orderId, jenis, batal, dilewati,
//       rincian: [{ bahanId, jumlah, hargaPerSatuan? }] }
//     hargaPerSatuan di rincian HANYA ada di catatan baru (diisi oleh
//     perubahan stock-usage.js). Catatan lama memakai harga bahan
//     sekarang -> ditandai "perkiraan".
//
//   waste:
//     { tanggal: Date|null, kerugian: number, batal: boolean }
//
//   petaBahan: Map(bahanId -> { hargaPerSatuan })
//
// Aturan (sesuai rencana):
//   Pendapatan  = total pesanan berstatus selesai
//   Pengeluaran = jumlah totalHarga pembelian yang tidak dibatalkan
//   Keuntungan  = Pendapatan - Pengeluaran
//   Laba kotor  = Pendapatan - HPP, hanya untuk pesanan yang punya
//                 catatan Penggunaan (dicocokkan per orderId)
//   Waste       = info tambahan saja, TIDAK dikurangkan lagi
//                 (bahan yang terbuang sudah ikut di pembelian)
// ============================================================

// Pembulatan aman untuk uang (hindari 0.1 + 0.2 = 0.30000000000000004)
export function bulat(n, desimal) {
  const p = Math.pow(10, desimal);
  return Math.round(n * p) / p;
}

function angka(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

// ------------------------------------------------------------
// Periode
// ------------------------------------------------------------

// Rentang [dari, sampai) untuk satu bulan. bulan: 0-11.
export function rentangBulan(tahun, bulan) {
  return {
    dari: new Date(tahun, bulan, 1, 0, 0, 0, 0),
    sampai: new Date(tahun, bulan + 1, 1, 0, 0, 0, 0),
  };
}

// Rentang dari dua teks tanggal "YYYY-MM-DD" (nilai <input type=date>),
// keduanya ikut dihitung (sampai = awal hari BERIKUTNYA).
export function rentangDariTeks(teksDari, teksSampai) {
  const a = teksDari.split("-").map(Number);
  const b = teksSampai.split("-").map(Number);
  return {
    dari: new Date(a[0], a[1] - 1, a[2], 0, 0, 0, 0),
    sampai: new Date(b[0], b[1] - 1, b[2] + 1, 0, 0, 0, 0),
  };
}

// Rentang dengan panjang yang sama tepat sebelum rentang ini
// (untuk perbandingan "vs periode lalu").
export function rentangSebelumnya(rentang) {
  const panjang = rentang.sampai.getTime() - rentang.dari.getTime();
  return {
    dari: new Date(rentang.dari.getTime() - panjang),
    sampai: new Date(rentang.dari.getTime()),
  };
}

function dalamRentang(tgl, rentang) {
  return !!tgl && tgl >= rentang.dari && tgl < rentang.sampai;
}

// Kunci hari lokal "YYYY-MM-DD" (bukan UTC, supaya pesanan jam 23:00 WIB
// tidak lompat ke hari berikutnya)
export function kunciHari(d) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const h = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + m + "-" + h;
}

// ------------------------------------------------------------
// Pendapatan
// ------------------------------------------------------------

export function hitungPendapatan(daftarPesanan, rentang) {
  const hasil = {
    total: 0,
    jumlahPesanan: 0,
    kasir: 0,
    online: 0,
    cash: 0,
    qris: 0,
    lainnya: 0, // metode bayar kosong / tidak dikenal
    pesananSelesai: [], // dipakai untuk HPP
  };

  daftarPesanan.forEach(function (p) {
    if (!p.selesai || !dalamRentang(p.waktu, rentang)) return;
    const t = angka(p.total);
    hasil.total += t;
    hasil.jumlahPesanan += 1;
    hasil.pesananSelesai.push(p);

    if (p.sumber === "Kasir") hasil.kasir += t;
    else hasil.online += t;

    if (p.metodeBayar === "cash") hasil.cash += t;
    else if (p.metodeBayar === "qris") hasil.qris += t;
    else hasil.lainnya += t;
  });

  hasil.total = bulat(hasil.total, 2);
  return hasil;
}

// ------------------------------------------------------------
// Pengeluaran (pembelian bahan)
// ------------------------------------------------------------

export function hitungPengeluaran(daftarStockIn, rentang) {
  const hasil = {
    total: 0,
    jumlahBaris: 0,
    // Pembelian yang totalHarga-nya kosong -> pengeluaran mungkin kurang
    tanpaHarga: 0,
  };

  daftarStockIn.forEach(function (s) {
    if (s.batal || !dalamRentang(s.tanggal, rentang)) return;
    hasil.jumlahBaris += 1;
    if (s.totalHarga === null || s.totalHarga === undefined) {
      hasil.tanpaHarga += 1;
      return;
    }
    hasil.total += angka(s.totalHarga);
  });

  hasil.total = bulat(hasil.total, 2);
  return hasil;
}

// ------------------------------------------------------------
// Waste (info tambahan, tidak dikurangkan dari keuntungan)
// ------------------------------------------------------------

export function hitungWaste(daftarWaste, rentang) {
  const hasil = { total: 0, jumlahKejadian: 0 };
  daftarWaste.forEach(function (w) {
    if (w.batal || !dalamRentang(w.tanggal, rentang)) return;
    hasil.total += angka(w.kerugian);
    hasil.jumlahKejadian += 1;
  });
  hasil.total = bulat(hasil.total, 2);
  return hasil;
}

// ------------------------------------------------------------
// HPP dan laba kotor
// ------------------------------------------------------------

// HPP satu catatan Penggunaan.
// Harga per bahan: pakai hargaPerSatuan yang tersimpan di catatan
// (akurat). Kalau tidak ada (catatan lama), pakai harga bahan SEKARANG
// dan tandai perkiraan. Bahan yang sudah dihapus dan tidak punya
// harga sama sekali dilaporkan di bahanTanpaHarga.
export function hppCatatan(usage, petaBahan) {
  let hpp = 0;
  let perkiraan = false;
  let bahanTanpaHarga = 0;

  (usage.rincian || []).forEach(function (r) {
    const jumlah = angka(r.jumlah);
    if (jumlah <= 0) return;

    let harga = null;
    if (r.hargaPerSatuan !== null && r.hargaPerSatuan !== undefined) {
      harga = angka(r.hargaPerSatuan);
    } else {
      const b = petaBahan.get(r.bahanId);
      if (b && b.hargaPerSatuan !== null && b.hargaPerSatuan !== undefined) {
        harga = angka(b.hargaPerSatuan);
        perkiraan = true;
      }
    }

    if (harga === null) {
      bahanTanpaHarga += 1;
      perkiraan = true;
      return;
    }
    hpp += jumlah * harga;
  });

  return {
    hpp: bulat(hpp, 2),
    perkiraan: perkiraan,
    bahanTanpaHarga: bahanTanpaHarga,
  };
}

// Laba kotor = Pendapatan - HPP, dicocokkan PER PESANAN yang sama:
// hanya pesanan selesai yang punya catatan Penggunaan ikut dihitung,
// supaya pendapatan dan HPP berasal dari himpunan pesanan yang sama.
// Pesanan tanpa catatan dilaporkan di tanpaCatatan (tidak punya HPP).
export function hitungLabaKotor(pesananSelesai, daftarUsage, petaBahan) {
  // orderId -> catatan. Catatan batal / dilewati tidak dihitung.
  const peta = new Map();
  daftarUsage.forEach(function (u) {
    if (u.jenis === "manual" || u.batal || u.dilewati || !u.orderId) return;
    peta.set(u.orderId, u);
  });

  const hasil = {
    pendapatanTercocok: 0, // pendapatan khusus pesanan yang punya HPP
    hpp: 0,
    labaKotor: 0,
    pesananTercocok: 0,
    tanpaCatatan: 0, // pesanan selesai tanpa catatan Penggunaan
    pendapatanTanpaCatatan: 0,
    adaPerkiraan: false, // true kalau ada catatan lama / harga bahan pengganti
    jumlahPerkiraan: 0,
  };

  pesananSelesai.forEach(function (p) {
    const u = peta.get(p.id);
    if (!u) {
      hasil.tanpaCatatan += 1;
      hasil.pendapatanTanpaCatatan += angka(p.total);
      return;
    }
    const h = hppCatatan(u, petaBahan);
    hasil.pesananTercocok += 1;
    hasil.pendapatanTercocok += angka(p.total);
    hasil.hpp += h.hpp;
    if (h.perkiraan) {
      hasil.adaPerkiraan = true;
      hasil.jumlahPerkiraan += 1;
    }
  });

  hasil.pendapatanTercocok = bulat(hasil.pendapatanTercocok, 2);
  hasil.pendapatanTanpaCatatan = bulat(hasil.pendapatanTanpaCatatan, 2);
  hasil.hpp = bulat(hasil.hpp, 2);
  hasil.labaKotor = bulat(hasil.pendapatanTercocok - hasil.hpp, 2);
  return hasil;
}

// ------------------------------------------------------------
// Ringkasan satu periode (dipakai Dashboard dan halaman Keuangan)
// ------------------------------------------------------------

export function ringkasKeuangan(data, rentang) {
  const pendapatan = hitungPendapatan(data.pesanan || [], rentang);
  const pengeluaran = hitungPengeluaran(data.stockIn || [], rentang);
  const waste = hitungWaste(data.waste || [], rentang);
  const laba = hitungLabaKotor(
    pendapatan.pesananSelesai,
    data.stockUsage || [],
    data.petaBahan || new Map(),
  );

  // Estimasi selisih pendapatan dan pembelian. Ini BUKAN laba bersih:
  // pembelian bulan ini belum tentu terpakai bulan ini (stok bisa
  // menumpuk). Dashboard memakai ini dengan label "Estimasi".
  const keuntungan = bulat(pendapatan.total - pengeluaran.total, 2);

  return {
    rentang: rentang,
    pendapatan: pendapatan,
    pengeluaran: pengeluaran,
    waste: waste,
    keuntungan: keuntungan,
    laba: laba,
    peringatan: {
      pembelianTanpaHarga: pengeluaran.tanpaHarga,
      pesananTanpaCatatan: laba.tanpaCatatan,
      labaPerkiraan: laba.adaPerkiraan,
    },
  };
}

// Persentase perubahan dibanding periode lalu.
// Mengembalikan null kalau pembanding 0 (tidak bisa dihitung),
// supaya tampilan bisa menulis "–" dan bukan "Infinity%".
export function persenPerubahan(sekarang, sebelumnya) {
  if (!isFinite(sebelumnya) || sebelumnya === 0) return null;
  return bulat(((sekarang - sebelumnya) / Math.abs(sebelumnya)) * 100, 1);
}

// ------------------------------------------------------------
// Deret harian untuk grafik / tabel
// Satu entri per hari dalam rentang (hari kosong tetap ada = 0),
// jadi grafik tidak melompat.
// ------------------------------------------------------------

export function deretHarian(data, rentang) {
  const peta = new Map();
  const kursor = new Date(rentang.dari);
  let pengaman = 0;
  while (kursor < rentang.sampai && pengaman < 800) {
    peta.set(kunciHari(kursor), {
      hari: kunciHari(kursor),
      tanggal: new Date(kursor),
      pendapatan: 0,
      pengeluaran: 0,
      jumlahPesanan: 0,
    });
    kursor.setDate(kursor.getDate() + 1);
    pengaman++;
  }

  (data.pesanan || []).forEach(function (p) {
    if (!p.selesai || !dalamRentang(p.waktu, rentang)) return;
    const e = peta.get(kunciHari(p.waktu));
    if (!e) return;
    e.pendapatan += angka(p.total);
    e.jumlahPesanan += 1;
  });

  (data.stockIn || []).forEach(function (s) {
    if (s.batal || s.totalHarga === null || s.totalHarga === undefined) return;
    if (!dalamRentang(s.tanggal, rentang)) return;
    const e = peta.get(kunciHari(s.tanggal));
    if (e) e.pengeluaran += angka(s.totalHarga);
  });

  return [...peta.values()].map(function (e) {
    e.pendapatan = bulat(e.pendapatan, 2);
    e.pengeluaran = bulat(e.pengeluaran, 2);
    e.selisih = bulat(e.pendapatan - e.pengeluaran, 2);
    return e;
  });
}

// ------------------------------------------------------------
// Rincian tabel untuk halaman Keuangan dan Export
// ------------------------------------------------------------

// Pembelian dalam rentang, terbaru di atas
export function daftarPembelian(daftarStockIn, rentang) {
  return daftarStockIn
    .filter((s) => !s.batal && dalamRentang(s.tanggal, rentang))
    .sort((a, b) => b.tanggal - a.tanggal);
}

// Pesanan selesai dalam rentang, terbaru di atas, lengkap dengan HPP
// dan laba kotor per pesanan (null kalau belum punya catatan Penggunaan).
export function daftarPesananDenganHpp(pesananSelesai, daftarUsage, petaBahan) {
  const peta = new Map();
  daftarUsage.forEach(function (u) {
    if (u.jenis === "manual" || u.batal || u.dilewati || !u.orderId) return;
    peta.set(u.orderId, u);
  });

  return pesananSelesai
    .map(function (p) {
      const u = peta.get(p.id);
      if (!u) return Object.assign({}, p, { hpp: null, labaKotor: null });
      const h = hppCatatan(u, petaBahan);
      return Object.assign({}, p, {
        hpp: h.hpp,
        labaKotor: bulat(angka(p.total) - h.hpp, 2),
        perkiraan: h.perkiraan,
      });
    })
    .sort((a, b) => b.waktu - a.waktu);
}
