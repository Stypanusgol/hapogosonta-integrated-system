// laporan-pdf.js
// ============================================================
// Membuat file PDF dari model laporan (core/laporan-hitung.js).
// Memakai jsPDF + jsPDF-AutoTable yang dimuat lewat <script> di
// halaman (window.jspdf). Pratinjau dan PDF memakai model yang
// sama, jadi angkanya selalu cocok.
//
// Catatan huruf: font bawaan PDF hanya mendukung karakter Latin,
// jadi simbol khusus (mis. tanda minus panjang) diganti dulu.
// ============================================================

const HIJAU_TUA = [27, 67, 50];
const HIJAU = [45, 106, 79];
const TINT = [233, 245, 238];
const GARIS = [220, 226, 221];
const ABU = [95, 112, 104];
const BELANG = [247, 249, 246];
const MERAH = [192, 57, 43];
const KUNING = [190, 120, 20];

const HAL = {
  lebar: 210,
  tinggi: 297,
  kiri: 14,
  kanan: 14,
  atas: 22,
  bawah: 18,
};
const LEBAR_ISI = HAL.lebar - HAL.kiri - HAL.kanan;

// Ganti karakter di luar jangkauan font bawaan PDF
export function bersih(teks) {
  return String(teks === null || teks === undefined ? "" : teks)
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2248/g, "~")
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u00A0|\u202F/g, " ")
    .replace(/[^\x00-\xFF]/g, "?");
}

export function slug(teks) {
  return bersih(teks)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function dua(n) {
  return String(n).padStart(2, "0");
}

export function namaFilePDF(judul, hari) {
  const h = hari || new Date();
  return (
    "SmartStock-" +
    slug(judul) +
    "-" +
    h.getFullYear() +
    "-" +
    dua(h.getMonth() + 1) +
    "-" +
    dua(h.getDate()) +
    ".pdf"
  );
}

function warnaStatus(teks) {
  const t = String(teks);
  if (
    t === "Habis" ||
    t === "Kritis" ||
    t === "Rendah" ||
    t === "Terlalu tinggi" ||
    t === "Sangat fluktuatif"
  )
    return MERAH;
  if (
    t === "Menipis" ||
    t === "Segera beli" ||
    t === "Cukup" ||
    t === "Cukup fluktuatif" ||
    t === "Terlalu rendah" ||
    t === "Belum ada resep"
  )
    return KUNING;
  if (t === "Aman" || t === "Sehat" || t === "Stabil" || t === "Selesai")
    return HIJAU;
  return null;
}

function pastikanRuang(doc, y, butuh) {
  if (y + butuh > HAL.tinggi - HAL.bawah) {
    doc.addPage();
    return HAL.atas;
  }
  return y;
}

function gambarJudul(doc, m, y) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(17);
  doc.setTextColor(...HIJAU_TUA);
  doc.text(bersih(m.judul), HAL.kiri, y);
  y += 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...ABU);
  const baris = doc.splitTextToSize(
    bersih("Periode: " + m.periodeTeks),
    LEBAR_ISI,
  );
  doc.text(baris, HAL.kiri, y);
  y += baris.length * 4.6 + 1;
  doc.setDrawColor(...GARIS);
  doc.setLineWidth(0.4);
  doc.line(HAL.kiri, y, HAL.lebar - HAL.kanan, y);
  return y + 5;
}

function gambarRingkasan(doc, daftar, y) {
  if (!daftar.length) return y;
  const perBaris = 4;
  const jarak = 3;
  const lebar = (LEBAR_ISI - jarak * (perBaris - 1)) / perBaris;
  for (let i = 0; i < daftar.length; i += perBaris) {
    const grup = daftar.slice(i, i + perBaris);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    const garis = grup.map((k) =>
      doc.splitTextToSize(bersih(k.nilai), lebar - 6).slice(0, 2),
    );
    const maks = Math.max(...garis.map((g) => g.length));
    const tinggi = 10 + maks * 4.8;
    y = pastikanRuang(doc, y, tinggi + 4);
    grup.forEach(function (k, j) {
      const x = HAL.kiri + j * (lebar + jarak);
      doc.setFillColor(...TINT);
      doc.setDrawColor(...GARIS);
      doc.roundedRect(x, y, lebar, tinggi, 2, 2, "FD");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(...ABU);
      doc.text(
        doc.splitTextToSize(bersih(k.label), lebar - 6).slice(0, 1),
        x + 3,
        y + 4.6,
      );
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.5);
      doc.setTextColor(...HIJAU_TUA);
      doc.text(garis[j], x + 3, y + 10);
    });
    y += tinggi + 3;
  }
  return y + 5;
}

function sel(isi, rata, tebal, mulaiBaris) {
  const s = { halign: rata };
  if (tebal) {
    s.fontStyle = "bold";
    s.fillColor = TINT;
  }
  const w = !tebal ? warnaStatus(isi) : null;
  if (w) {
    s.textColor = w;
    s.fontStyle = "bold";
  }
  return { content: bersih(isi), styles: s };
}

function gambarBagian(doc, b, y) {
  y = pastikanRuang(doc, y, 24);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...HIJAU_TUA);
  doc.text(bersih(b.judul), HAL.kiri, y);
  y += 2.5;

  if (b.baris.length) {
    const rata = b.kolom.map((k) =>
      k.rata === "kanan" ? "right" : k.rata === "tengah" ? "center" : "left",
    );
    const body = b.baris.map(function (r) {
      const isiSel = Array.isArray(r) ? r : r.sel;
      const tebal = !Array.isArray(r) && r.tebal === true;
      return isiSel.map((v, i) => sel(v, rata[i], tebal));
    });
    doc.autoTable({
      startY: y,
      head: [
        b.kolom.map((k, i) => ({
          content: bersih(k.judul),
          styles: { halign: rata[i] },
        })),
      ],
      body: body,
      theme: "grid",
      margin: {
        top: HAL.atas,
        bottom: HAL.bawah,
        left: HAL.kiri,
        right: HAL.kanan,
      },
      styles: {
        font: "helvetica",
        fontSize: b.kolom.length >= 7 ? 7.5 : 8.5,
        cellPadding: 1.9,
        textColor: [30, 45, 38],
        lineColor: GARIS,
        lineWidth: 0.2,
        overflow: "linebreak",
        valign: "middle",
      },
      headStyles: {
        fillColor: HIJAU,
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },
      alternateRowStyles: { fillColor: BELANG },
      showHead: "everyPage",
      rowPageBreak: "avoid",
    });
    y = doc.lastAutoTable.finalY + 3;
  } else {
    y += 2;
  }
  if (b.catatan) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8.5);
    doc.setTextColor(...ABU);
    const g = doc.splitTextToSize(bersih(b.catatan), LEBAR_ISI);
    y = pastikanRuang(doc, y, g.length * 4 + 2);
    doc.text(g, HAL.kiri, y + 2);
    y += g.length * 4 + 2;
  }
  return y + 5;
}

function gambarCatatan(doc, catatan, y) {
  if (!catatan.length) return y;
  y = pastikanRuang(doc, y, 16);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...HIJAU_TUA);
  doc.text("Catatan", HAL.kiri, y);
  y += 4.5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...ABU);
  catatan.forEach(function (c) {
    const g = doc.splitTextToSize("- " + bersih(c), LEBAR_ISI);
    y = pastikanRuang(doc, y, g.length * 4 + 1);
    doc.text(g, HAL.kiri, y);
    y += g.length * 4 + 1;
  });
  return y;
}

function gambarKosong(doc, m, y) {
  y = pastikanRuang(doc, y, 30);
  doc.setFillColor(...BELANG);
  doc.setDrawColor(...GARIS);
  doc.roundedRect(HAL.kiri, y, LEBAR_ISI, 22, 2, 2, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...HIJAU_TUA);
  doc.text("Tidak ada data untuk laporan ini", HAL.kiri + 5, y + 8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...ABU);
  const g = doc.splitTextToSize(bersih(m.catatan.join(" ")), LEBAR_ISI - 10);
  doc.text(g.slice(0, 2), HAL.kiri + 5, y + 14);
  return y + 28;
}

// Header dan footer dipasang di semua halaman setelah isi selesai,
// supaya "Halaman x dari y" benar.
function pasangKepalaKaki(doc, info) {
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...HIJAU);
    doc.text(bersih(info.namaToko), HAL.kiri, 11);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...ABU);
    doc.text("SmartStock - Laporan", HAL.lebar - HAL.kanan, 11, {
      align: "right",
    });
    doc.setDrawColor(...GARIS);
    doc.setLineWidth(0.3);
    doc.line(HAL.kiri, 13.5, HAL.lebar - HAL.kanan, 13.5);

    doc.line(HAL.kiri, HAL.tinggi - 13, HAL.lebar - HAL.kanan, HAL.tinggi - 13);
    doc.setFontSize(7.5);
    doc.setTextColor(...ABU);
    doc.text(
      bersih(
        "Dicetak " +
          info.waktuCetak +
          (info.pembuat ? " oleh " + info.pembuat : ""),
      ),
      HAL.kiri,
      HAL.tinggi - 8.5,
    );
    doc.text(
      "Halaman " + i + " dari " + total,
      HAL.lebar - HAL.kanan,
      HAL.tinggi - 8.5,
      { align: "right" },
    );
  }
}

// daftar: array model laporan. Mengembalikan objek jsPDF.
export function buatPDF(daftar, info) {
  const lib = typeof window !== "undefined" ? window.jspdf : null;
  if (!lib || !lib.jsPDF) throw new Error("Pustaka PDF belum termuat");
  const doc = new lib.jsPDF({
    unit: "mm",
    format: "a4",
    orientation: "portrait",
  });
  if (typeof doc.autoTable !== "function")
    throw new Error("Pustaka tabel PDF belum termuat");

  daftar.forEach(function (m, i) {
    if (i > 0) doc.addPage();
    let y = HAL.atas + 2;
    y = gambarJudul(doc, m, y);
    if (m.kosong) {
      y = gambarKosong(doc, m, y);
      return;
    }
    y = gambarRingkasan(doc, m.ringkasan, y);
    m.bagian.forEach(function (b) {
      y = gambarBagian(doc, b, y);
    });
    gambarCatatan(doc, m.catatan, y);
  });

  doc.setProperties({
    title: daftar.length === 1 ? daftar[0].judul : "Laporan Lengkap SmartStock",
    subject: "Laporan SmartStock",
    creator: "SmartStock",
  });
  pasangKepalaKaki(doc, info);
  return doc;
}
