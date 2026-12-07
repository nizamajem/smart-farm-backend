# Campur Nutrisi sederhana

Halaman aplikasi menampilkan bacaan air, min-maks TDS dalam ppm, min-maks pH,
toggle Mode Otomatis, dan Simpan Pengaturan. HST, jenis tanaman, riwayat
pengaturan, dan pengaturan lanjutan tidak muncul pada alur ini. Batas target
bisa diedit dan disimpan saat otomatis masih aktif. Toggle langsung menyimpan
mode tanpa dialog tambahan.

Pada halaman yang sama, bagian **Proses Pencampuran** menampilkan status relay
Pompa A, Pompa B, pH Up, dan pH Down. Status dibaca dari perangkat setiap
2 detik; koneksi gagal mengosongkan status menjadi belum terkonfirmasi.
Tidak ada persentase proses atau volume hasil yang diasumsikan.

Dalam mode manual, **Mulai A+B** menggunakan sakelar A+B bersama
tanpa resep atau kalibrasi. Pompa tetap ON sampai **Hentikan**
ditekan. Menyimpan target saja tidak menjalankan pompa. Hentikan mencoba
mematikan kedua kelompok (A/B dan pH) dan menonaktifkan otomatis, termasuk
saat status perangkat belum tersedia. Kegagalan konfirmasi OFF ditampilkan
sebagai kesalahan, bukan keberhasilan. Untuk mengaktifkan otomatis setelah
manual, hentikan pompa manual terlebih dahulu. Fitur ini tidak ditampilkan
pada greenhouse media tanah.

Mulai manual tidak memvalidasi atau menyimpan formulir target pH/PPM.
Penolakan perintah manual 400/409/422 ditampilkan di bagian proses dengan alasan
kontrol yang sesuai (relay belum terhubung, status belum terkonfirmasi, atau
kontrol sedang dipakai). Pesan ini tidak memunculkan popup generik Periksa isian.
Validasi pengaturan target tetap berlaku saat Simpan Pengaturan/otomatis.

Kontrol pH Up/Down dan A+B di Perangkat Kontrol mengambil alih proses otomatis.
Backend membatalkan dosis yang sedang berjalan, menunggu OFF akhir dari job
lama, lalu mengaktifkan kelompok manual yang dipilih. Kelompok lainnya dimatikan
sebelum ON, sehingga pH Up/Down tidak menyala bersamaan. Kontrol ini tidak
memerlukan target, sensor, resep, atau kalibrasi; pemetaan relay dan komunikasi
perangkat tetap diperlukan. Sakelar manual bisa dicoba saat status cache belum
tersedia. Tombol Matikan selalu tersedia, termasuk saat ON masih diproses.
Perintah OFF dikirim segera dan diulangi setelah permintaan lama selesai,
agar hasil ON lama tidak menyalakan pompa kembali. Kesalahan ditampilkan inline.

Tes pengambilalihan: `node --test scripts/test-manual-takeover.js
scripts/test-mobile-panel.js` dan `flutter test test/farm_overview_test.dart`.

Otomatis tidak membutuhkan resep atau kalibrasi. Setiap koreksi menjalankan
A dan B bersama dengan durasi yang sama (bawaan 1 detik, bisa diatur
1-60 detik lewat Lama A+B sekali jalan), atau satu pompa pH selama 1 detik. Backend
kemudian menunggu 60 detik dan bacaan baru sebelum menambahkan lagi. Volume
ml/liter tidak diasumsikan dan tidak dicatat sebagai hasil pengukuran.
Durasi A+B tersimpan sebagai `abRunSeconds`; klien lama yang tidak mengirim
field ini mempertahankan durasi yang sudah disimpan. Tidak diperlukan migration
karena field berada dalam JSON otomatis. Lama pompa adalah waktu penambahan
larutan, bukan target liter air tandon. Tanpa debit terukur, tidak ada konversi
atau klaim jumlah ml/liter per siklus.

Data HST lama, tanggal tanam, serta tahap HST diabaikan oleh kontrol otomatis.
Kalibrasi dan resep manual lama tetap kompatibel dengan endpoint dosis manual.

Pengaturan dapat disimpan tanpa menunggu alat tersedia. Saat menjalankan dosis,
pemetaan relay, konfirmasi relay, sirkulasi ON, sensor valid/baru, pencegahan
dosis ganda, serta batas siklus tetap diperiksa. Default aplikasi memakai
maksimum 100 siklus. Pilihan otomatis tetap tersimpan saat koneksi terganggu
atau backend dimulai ulang. Dosis yang terputus tidak diulang tanpa pemeriksaan.

# Kalibrasi manual terdahulu, 30 November 2026

Data A dan B berlaku untuk masing-masing larutan: 15 detik menghasilkan 90 ml,
10 detik 50 ml, dan 5 detik 25 ml. Debit gabungan = total volume / total waktu
= 165 / 30 = 5,5 ml/detik. Simpan sebagai `seconds: 30, ml: 165` pada A dan B.

Data pH Up dan Down: 70 detik menghasilkan 100 ml, 40 detik 50 ml, dan
**7,3 detik 10 ml** (koreksi pengguna atas angka 73 detik).
Debit gabungan = 160 / 117,3 = sekitar 1,364024 ml/detik.
Simpan sebagai `seconds: 117.3, ml: 160` pada kedua kanal pH.
Durasi dosis = volume yang diminta / debit. Ini estimasi rata-rata tiga uji,
bukan jaminan bahwa setiap percobaan akan menghasilkan volume yang sama.

Penerapan pada panel tertentu, dari direktori backend dengan server dihentikan:

```powershell
npm run build
node scripts/apply-measured-pumps.js 1
```

Gunakan ID panel dan DB_PATH yang sesuai. Cadangkan database terlebih dahulu.
Script menjalankan migration yang belum diterapkan, menolak panel yang masih
otomatis/menjalankan dosis, dan hanya memperbarui empat kalibrasi panel pilihan.
Script tidak mengaktifkan relay atau otomatis. Deploy backend terbaru dan
perbarui web/APK untuk memakai logika dan penjelasan baru pada perangkat lain.

Kontrol otomatis menargetkan `(min + maks) / 2`, termasuk saat bacaan sudah
masuk rentang namun belum mencapai titik tengah. A dan B ditambahkan bersama
sampai PPM mencapai/melewati titik tengah. PPM tinggi tidak diturunkan otomatis.
pH Up/Down dipilih relatif terhadap titik tengah, dengan pita berhenti sebesar
plus/minus nilai terkecil dari 0,05 pH atau 10% lebar rentang agar pembulatan
sensor tidak terus menukar kedua pompa. Setiap dosis otomatis memakai pulsa waktu singkat,
kemudian menunggu jeda pencampuran dan pembacaan baru. Kenaikan PPM atau perubahan
pH per ml tidak diasumsikan. Batas siklus, usia sensor, durasi pompa, dan jeda
pencampuran tetap berlaku; saat batas siklus tercapai, otomatis dijeda.

## Syarat sirkulasi untuk otomatis

Pompa Sirkulasi harus dipetakan pada Smart Plug 2 (`accessories.plugs[1].entity`)
dan status Home Assistant harus ON sebelum dosis dijalankan. Backend memeriksa
sebelum setiap dosis dan pada evaluasi otomatis setiap 10 detik, termasuk
saat dosing, jeda pencampuran, dan ketika bacaan sensor belum berubah. Jika
pemetaan kosong, pompa OFF/unavailable, atau permintaan status gagal, otomatis
dijeda; pekerjaan dosis yang masih berjalan dihentikan. Pemeriksaan ini
menggunakan status sakelar, bukan bukti aliran fisik dari sensor flow.

Pompa sirkulasi tidak dinyalakan otomatis. Jika belum ada dosis yang terputus,
kontrol melanjutkan setelah sirkulasi ON dan tersedia bacaan baru. Jika dosis
terputus atau batas siklus tercapai, toggle tetap aktif tetapi proses berhenti
dengan alasan dan tombol Lanjutkan Otomatis. Perubahan ini berlaku untuk koreksi otomatis;
kontrol manual tetap menggunakan alurnya sendiri. Deteksi pompa yang dimatikan
di luar aplikasi mengikuti interval evaluasi dan waktu respons Home Assistant,
bukan interlock perangkat keras seketika.

Tes: `node --test scripts/test-circulation-interlock.js
scripts/test-automatic-nutrients.js scripts/test-nutrient-http-and-settings.js`.
