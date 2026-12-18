// preferensi.js
// ============================================================
// Preferensi tampilan yang disimpan di PERANGKAT ini (localStorage):
//   tema            -> "terang" | "gelap" | "sistem"
//   kurangiAnimasi  -> true | false
//
// File ini dipanggil dari layout.js, jadi otomatis berlaku di semua
// halaman setelah login. Preferensi diterapkan begitu file ini
// dimuat (sebelum login selesai dicek) supaya layar tidak berkedip.
// ============================================================

const KUNCI = "smartstock:preferensi";
const BAWAAN = { tema: "terang", kurangiAnimasi: false };
const TEMA_VALID = ["terang", "gelap", "sistem"];

export function bacaPreferensi() {
  try {
    const data = JSON.parse(localStorage.getItem(KUNCI) || "{}");
    return {
      tema: TEMA_VALID.includes(data.tema) ? data.tema : BAWAAN.tema,
      kurangiAnimasi: data.kurangiAnimasi === true,
    };
  } catch (err) {
    return { ...BAWAAN };
  }
}

export function simpanPreferensi(perubahan) {
  const baru = { ...bacaPreferensi(), ...perubahan };
  try {
    localStorage.setItem(KUNCI, JSON.stringify(baru));
  } catch (err) {
    console.warn("Preferensi tidak bisa disimpan di perangkat ini:", err);
  }
  terapkanPreferensi(baru);
  return baru;
}

export function resetPreferensi() {
  try {
    localStorage.removeItem(KUNCI);
  } catch (err) {
    /* abaikan */
  }
  terapkanPreferensi({ ...BAWAAN });
  return { ...BAWAAN };
}

function temaEfektif(tema) {
  if (tema === "sistem") {
    return window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "gelap"
      : "terang";
  }
  return tema;
}

// Stylesheet tema gelap dimuat sekali, hanya saat dibutuhkan.
// Alamatnya dihitung dari lokasi file ini, jadi tetap benar dari halaman mana pun.
function pastikanCssGelap() {
  if (document.getElementById("cssTemaGelap")) return;
  const link = document.createElement("link");
  link.id = "cssTemaGelap";
  link.rel = "stylesheet";
  link.href = new URL("../../css/tema-gelap.css", import.meta.url).href;
  document.head.appendChild(link);
}

let gayaAnimasi = null;

export function terapkanPreferensi(pref) {
  const p = pref || bacaPreferensi();
  const efektif = temaEfektif(p.tema);
  const root = document.documentElement;

  if (efektif === "gelap") {
    pastikanCssGelap();
    root.setAttribute("data-tema", "gelap");
  } else {
    root.removeAttribute("data-tema");
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta)
    meta.setAttribute("content", efektif === "gelap" ? "#0f1a15" : "#1b4332");

  if (p.kurangiAnimasi) {
    if (!gayaAnimasi) {
      gayaAnimasi = document.createElement("style");
      gayaAnimasi.textContent =
        "*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}";
      document.head.appendChild(gayaAnimasi);
    }
  } else if (gayaAnimasi) {
    gayaAnimasi.remove();
    gayaAnimasi = null;
  }
}

// Kalau memilih "Ikuti perangkat", tema ikut berubah saat pengaturan sistem berubah
if (window.matchMedia) {
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", function () {
      if (bacaPreferensi().tema === "sistem") terapkanPreferensi();
    });
}

terapkanPreferensi();

// Sidebar kecil (hanya ikon): pasang kelasnya sedini mungkin supaya
// tata letak tidak "melompat" saat halaman baru dibuka.
try {
  if (localStorage.getItem("smartstock_sidebar_kecil") === "1") {
    document.documentElement.classList.add("sb-kecil");
  }
} catch (err) {}
