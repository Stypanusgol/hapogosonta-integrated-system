# 🍢 HAPOGOSANTA Integrated UMKM Management System

> Solusi digital terpadu untuk pemesanan, kasir, dan manajemen persediaan UMKM kuliner.

**Dikembangkan untuk TECHCOMFEST 2027 oleh Hapogosanta Team**

| Aplikasi | Fungsi | Demo |
| --- | --- | --- |
| 🛒 **Roadside Angkringan** | Pemesanan online, POS/kasir, dan pengelolaan penjualan | [roadside-angkringan.web.app](https://roadside-angkringan.web.app/) |
| 📦 **SmartStock** | Manajemen persediaan, penggunaan bahan, waste, dan analisis operasional | [smart-stok.web.app](https://smart-stok.web.app/) |

---

## 📖 Daftar Isi

1. [Tentang Proyek](#-tentang-proyek)
2. [Latar Belakang dan Tujuan](#-latar-belakang-dan-tujuan)
3. [Alur Sistem](#-alur-sistem)
4. [Roadside Angkringan](#-roadside-angkringan)
5. [SmartStock](#-smartstock)
6. [Sistem Identitas Perusahaan (Shop ID)](#-sistem-identitas-perusahaan-shop-id)
7. [Panduan Pengujian untuk Juri](#-panduan-pengujian-untuk-juri)
8. [Teknologi yang Digunakan](#-teknologi-yang-digunakan)
9. [Struktur Proyek](#-struktur-proyek)
10. [Cara Menjalankan Proyek](#-cara-menjalankan-proyek)
11. [Tim Pengembang](#-tim-pengembang)
12. [Lisensi](#-lisensi)

---

## 📌 Tentang Proyek

**Hapogosanta Integrated UMKM Management System** adalah solusi berbasis web untuk membantu pengelolaan operasional bisnis UMKM kuliner secara digital.

Sistem terdiri dari dua aplikasi yang saling melengkapi:

- **Roadside Angkringan** berfokus pada pemesanan dan transaksi penjualan.
- **SmartStock** berfokus pada persediaan bahan baku, penggunaan bahan, pencatatan limbah, dan analisis operasional usaha.

Dengan keduanya, pelaku UMKM kuliner dapat mengelola usaha secara lebih praktis, terstruktur, dan efisien.

## 🎯 Latar Belakang dan Tujuan

Banyak UMKM kuliner masih mencatat pesanan, penjualan, dan stok bahan secara manual. Cara ini rentan terhadap pesanan yang terlewat, selisih stok, bahan terbuang tanpa tercatat, dan laporan keuangan yang sulit dipantau.

Hapogosanta hadir untuk:

- Mempermudah pelanggan memesan tanpa proses pendaftaran yang rumit.
- Membantu penjual mengelola pesanan, menu, dan transaksi dalam satu dashboard.
- Menjaga ketersediaan stok melalui pencatatan pembelian, penggunaan, waste, dan stock opname.
- Menyajikan data penjualan dan operasional untuk pengambilan keputusan usaha.

## 🔄 Alur Sistem

```text
Pelanggan                     Roadside Angkringan                   SmartStock
─────────                     ───────────────────                   ──────────
Isi nama + nomor meja  ──►    Pesanan masuk ke admin/kasir
Pilih menu & bayar     ──►    Transaksi tercatat           ──►     Data tersinkronisasi
(cash / QRIS)                 Pesanan diproses & diantar           (penjualan & penggunaan bahan)
Terima kode unik pesanan                                           Stok, waste, opname, laporan
```

---

## 🛒 Roadside Angkringan

Aplikasi pemesanan online dan Point of Sale (POS) dengan dua sisi: **pelanggan** dan **admin**.

### 👤 Sisi Pelanggan

Pelanggan **tidak perlu membuat akun atau login**. Cukup:

1. Buka aplikasi Roadside Angkringan.
2. Isi **Nama**.
3. Isi **Nomor Meja / Tempat Duduk**.
4. Pilih menu yang diinginkan.
5. Selesaikan pembayaran, baik **tunai (cash)** maupun **QRIS**, lalu pesanan diproses.
6. Setelah memesan, pelanggan mendapatkan **kode unik pesanan** agar pesanan tidak hilang dan dapat dilacak kembali.
7. Pesanan diterima kasir/penjual dan diantar ke meja sesuai nomor yang diisi.

> Data yang dibutuhkan dari pelanggan hanya **nama**, **nomor meja**, dan **kode unik** yang diberikan sistem setelah memesan.

### 🛠️ Sisi Admin (Roadside Admin)

Sisi admin digunakan oleh pemilik, kasir, atau pengelola usaha setelah login. Berikut menu dan fitur yang tersedia:

| Menu | Penjelasan |
| --- | --- |
| **📊 Dashboard** | Ringkasan kondisi penjualan secara langsung (real-time). Menampilkan **Pendapatan Hari Ini** (dengan filter periode dan tombol sembunyikan/tampilkan nominal), **Pesanan Terbaru**, jumlah **Transaksi**, jumlah **Cup Terjual**, dan **Total Pengunjung**. Tersedia juga grafik **Tren Pendapatan 7 Hari Terakhir** beserta informasi hari paling ramai pelanggan. |
| **🍽️ Kelola Menu** | Menambah, mengubah, dan mengelola daftar menu yang ditampilkan kepada pelanggan. |
| **🧾 Pesanan Masuk** | Memantau pesanan yang baru dikirim pelanggan agar dapat segera diproses dan diantar ke meja. |
| **🕘 Riwayat Transaksi** | Melihat catatan transaksi yang telah selesai sebagai arsip dan bahan evaluasi penjualan. |
| **👥 Data Pengunjung** | Melihat data pelanggan yang telah melakukan pemesanan. |
| **👤 Akun Saya** | Mengelola informasi akun pengguna admin. |

**Fitur pendukung pada antarmuka admin:**

- **Tombol Kasir:** akses cepat ke mode POS. Kasir dapat mendatangi meja pelanggan dan membuat pesanan langsung.
- **Notifikasi:** penanda jumlah pesanan baru yang masuk.
- **Indikator Live:** menandakan dashboard terhubung dan data diperbarui secara langsung.
- **Tampilan (Tema):** pilihan mode **Gelap**, **Terang**, atau **Auto** mengikuti perangkat.
- **Logout:** keluar dari akun dengan aman.

---

## 📦 SmartStock

Aplikasi manajemen persediaan dan operasional bahan baku yang membantu pelaku usaha memantau stok, mencatat aktivitas persediaan, mengelola penggunaan bahan, dan menganalisis kondisi operasional.

| Fitur | Penjelasan |
| --- | --- |
| **Dashboard** | Ringkasan informasi dan kondisi persediaan usaha. |
| **Keuangan** | Informasi keuangan untuk memantau kondisi usaha. |
| **Bahan Baku** | Pengelolaan data bahan baku yang digunakan dalam operasional. |
| **Resep & Menu** | Pengelolaan resep dan kebutuhan bahan baku untuk setiap menu. |
| **Pembelian (Stock In)** | Pencatatan pembelian dan penambahan stok bahan baku. |
| **Penggunaan (Stock Usage)** | Pencatatan penggunaan bahan baku dalam kegiatan operasional. |
| **Waste Management** | Pencatatan bahan baku yang terbuang atau rusak. |
| **Stock Opname** | Pemeriksaan dan pencocokan stok fisik dengan catatan persediaan. |
| **Analisis Statistik** | Informasi statistik untuk analisis persediaan dan operasional. |
| **Laporan** | Laporan aktivitas dan pengelolaan persediaan. |
| **Pengaturan** | Konfigurasi aplikasi serta sinkronisasi data dari Roadside Angkringan. |

---

## 🏷️ Sistem Identitas Perusahaan (Shop ID)

Aplikasi menggunakan **Shop ID** (kode unik perusahaan) sebagai identitas masing-masing usaha. Setiap perusahaan memiliki Shop ID tersendiri untuk mengidentifikasi dan mengelompokkan data operasionalnya.

Sistem dirancang agar data setiap perusahaan **terpisah**, sehingga satu usaha tidak dapat mengakses data usaha lainnya.

Contoh format Shop ID:

| Perusahaan | Contoh Shop ID |
| --- | --- |
| Angkringan A | SHOP-ANG001 |
| Kedai B | SHOP-KED002 |
| Warung C | SHOP-WRG003 |

*Contoh di atas hanya ilustrasi format kode.*

---

## 🧪 Panduan Pengujian untuk Juri

Akun demo disediakan untuk membantu juri **TECHCOMFEST 2027** mencoba dan mengevaluasi aplikasi.

### Akun Demo

| Aplikasi | Email | Password | Shop ID |
| --- | --- | --- | --- |
| **SmartStock** | demo.smartstock@gmail.com | `SmartStockDemo#2027` | `BNW-NSN-86X7-KQ4P` |
| **Roadside Angkringan (Admin)** | demo.order@gmail.com | `OrderDemo#2027` | `BNW-NSN-86X7-KQ4P` |

### Skenario Uji yang Disarankan

1. **Sebagai pelanggan:** buka [Roadside Angkringan](https://roadside-angkringan.web.app/), isi nama dan nomor meja, pilih menu, lalu lakukan pemesanan. Catat kode unik yang diberikan.
2. **Sebagai admin:** login ke sisi admin Roadside Angkringan, lalu periksa **Pesanan Masuk**, **Dashboard**, dan **Riwayat Transaksi**.
3. **Sebagai pengelola stok:** login ke [SmartStock](https://smart-stok.web.app/), lalu jelajahi **Bahan Baku**, **Resep & Menu**, **Stock In/Usage**, **Waste**, **Stock Opname**, dan **Laporan**.

### Catatan

- Gunakan Shop ID yang sesuai dengan akun demo.
- Akun disediakan khusus untuk demonstrasi dan evaluasi aplikasi.
- Mohon tidak mengubah atau menghapus data penting yang digunakan untuk demonstrasi.
- Akun di atas digunakan oleh sisi pengelola (kasir/admin). Pelanggan tidak memerlukan akun untuk memesan.

---

## 🧰 Teknologi yang Digunakan

- HTML
- CSS
- JavaScript
- Firebase (database dan hosting)

## 🗂️ Struktur Proyek

Repository ini menggabungkan source code dari dua aplikasi dalam satu repository.

```text
hapogosonta-integrated-system/
│
├── roadside-angkringan/
│   └── Source code Roadside Angkringan
│
├── smartstock/
│   └── Source code SmartStock
│
└── README.md
```

## ▶️ Cara Menjalankan Proyek

1. Clone repository:

   ```bash
   git clone https://github.com/Stypanusgol/hapogosonta-integrated-system.git
   ```

2. Masuk ke folder repository:

   ```bash
   cd hapogosonta-integrated-system
   ```

3. Pilih folder aplikasi yang ingin dijalankan:
   - `roadside-angkringan`
   - `smartstock`

4. Sesuaikan konfigurasi Firebase dengan proyek Firebase masing-masing aplikasi.

5. Jalankan aplikasi menggunakan lingkungan pengembangan yang sesuai dengan konfigurasi proyek.

## 👥 Tim Pengembang

**Hapogosanta Team**

- Nico Stypanus Nainggolan
- Fiona R. Pardede
- Eros Indah Manurung

## 📄 Lisensi

Proyek ini dikembangkan untuk keperluan kompetisi dan demonstrasi. Ketentuan penggunaan dan distribusi source code mengikuti kebijakan tim pengembang.