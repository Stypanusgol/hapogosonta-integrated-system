# HAPOGOSANTA Integrated UMKM Management System

## Tentang Proyek

**Hapogosanta Integrated UMKM Management System** merupakan solusi berbasis web yang dirancang untuk membantu pengelolaan operasional bisnis UMKM kuliner secara digital.

Sistem ini terdiri dari dua aplikasi yang saling melengkapi, yaitu **Roadside Angkringan** dan **SmartStock**.

Roadside Angkringan berfokus pada pengelolaan pemesanan dan transaksi penjualan, sedangkan SmartStock berfokus pada pengelolaan persediaan bahan baku, penggunaan bahan, pencatatan limbah, serta analisis operasional usaha.

Melalui kedua aplikasi ini, pelaku UMKM kuliner dapat mengelola kegiatan usaha secara lebih praktis, terstruktur, dan efisien.

## Demo Aplikasi

### 1. Roadside Angkringan

Aplikasi pemesanan online dan Point of Sale (POS) untuk membantu proses pemesanan, transaksi, pengelolaan penjualan, menu, serta aktivitas kasir.

**Link Aplikasi:** [https://roadside-angkringan.web.app/](https://roadside-angkringan.web.app/)

### 2. SmartStock

Aplikasi manajemen persediaan dan operasional bahan baku yang membantu pelaku usaha memantau stok, mencatat aktivitas persediaan, mengelola penggunaan bahan, serta menganalisis kondisi operasional usaha.

**Link Aplikasi:** [https://smart-stok.web.app/](https://smart-stok.web.app/)

## Fitur Utama

### Roadside Angkringan

- **Pemesanan Online:** Memudahkan pelanggan melakukan pemesanan secara digital.
- **Pemesanan Praktis untuk Pelanggan:** Pelanggan cukup mengisi **nama** dan **nomor tempat duduk** untuk memesan, tanpa perlu membuat akun atau mendaftar.
- **Pengelolaan Transaksi:** Membantu pencatatan dan pengelolaan transaksi penjualan.
- **Sistem Kasir (POS):** Mendukung aktivitas transaksi dan pelayanan pelanggan dengan mendatangi ke meja pelanggan yang mau mesan.
- **Pengelolaan Menu:** Membantu pengelolaan daftar menu yang tersedia.

### SmartStock

- **Dashboard:** Menampilkan ringkasan informasi dan kondisi persediaan usaha.
- **Keuangan:** Menyediakan informasi keuangan untuk membantu pemantauan kondisi usaha.
- **Bahan Baku:** Mengelola data bahan baku yang digunakan dalam operasional usaha.
- **Resep & Menu:** Mengelola resep dan kebutuhan bahan baku untuk setiap menu.
- **Pembelian (Stock In):** Mencatat pembelian dan penambahan stok bahan baku.
- **Penggunaan (Stock Usage):** Mencatat penggunaan bahan baku dalam kegiatan operasional.
- **Waste Management:** Mencatat dan mengelola bahan baku yang terbuang atau mengalami kerusakan.
- **Stock Opname:** Membantu pemeriksaan dan pencocokan stok fisik dengan catatan persediaan.
- **Analisis Statistik:** Menampilkan informasi statistik untuk membantu analisis persediaan dan operasional.
- **Laporan:** Menyediakan laporan terkait aktivitas dan pengelolaan persediaan.
- **Pengaturan:** Mengelola konfigurasi dan pengaturan aplikasi sera sinkronisasi data dari roadside angkrignan.

## Cara Pemesanan untuk Pelanggan (Roadside Angkringan)

Pelanggan yang ingin membeli di Roadside Angkringan **tidak perlu membuat akun atau login**. Cukup ikuti langkah berikut:

1. Buka aplikasi Roadside Angkringan.
2. Isi **Nama** pelanggan.
3. Isi **Nomor Tempat Duduk**.
4. Pilih menu yang diinginkan, lalu selesaikan pembayaran baik cash atau qris lalu lakukan pesanan diproses.
5. Pesanan akan diterima oleh kasir/penjual dan diantar ke tempat duduk sesuai nomor yang diisi.

> Hanya dua data yang dibutuhkan dari pelanggan: **nama** dan **nomor tempat duduk**.

## Sistem Identitas Perusahaan (Shop ID)

Aplikasi menggunakan **Shop ID (kode unik perusahaan)** sebagai identitas masing-masing usaha.

Setiap perusahaan memiliki Shop ID tersendiri untuk mengidentifikasi dan mengelompokkan data operasionalnya.

Sistem ini dirancang agar data setiap perusahaan terpisah sehingga satu usaha tidak dapat mengakses data milik usaha lainnya.

Contoh format Shop ID:

| Perusahaan   | Contoh Shop ID |
| ------------ | -------------- |
| Angkringan A | SHOP-ANG001    |
| Kedai B      | SHOP-KED002    |
| Warung C     | SHOP-WRG003    |

_Contoh di atas hanya ilustrasi format kode._

## Akun Demo untuk Pengujian

Akun demo disediakan untuk membantu juri TECHCOMFEST 2027 mencoba dan mengevaluasi aplikasi.

### SmartStock

- **Email:** demo.smartstock@gmail.com
- **Password:** SmartStockDemo#2027
- **Shop ID:** BNW-NSN-86X7-KQ4P

### Roadside Angkringan

- **Email:** demo.order@gmail.com
- **Password:** OrderDemo#2027
- **Shop ID:** BNW-NSN-86X7-KQ4P

**Catatan:**

- Gunakan Shop ID yang sesuai dengan akun demo.
- Akun ini disediakan khusus untuk demonstrasi dan evaluasi aplikasi.
- Jangan mengubah atau menghapus data penting yang digunakan untuk demonstrasi.
- Akun di atas digunakan oleh sisi pengelola (kasir/admin). Pelanggan tidak memerlukan akun untuk memesan.

## Teknologi yang Digunakan

- HTML
- CSS
- JavaScript
- Firebase


## Struktur Proyek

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

## Cara Menjalankan Proyek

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

## Tim Pengembang

**Hapogosanta Team**

- Nico Stypanus Nainggolan
- Fiona R. Pardede
- Eros Indah Manurung
