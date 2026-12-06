# Campur Nutrisi sederhana

Halaman aplikasi menampilkan bacaan air, min?maks TDS dalam ppm, min?maks pH,
toggle Mode Otomatis, dan Simpan Pengaturan. HST, jenis tanaman, riwayat
pengaturan, dan pengaturan lanjutan tidak muncul pada alur ini. Batas target
bisa diedit dan disimpan saat otomatis masih aktif. Toggle langsung menyimpan
mode tanpa dialog tambahan.

Otomatis tidak membutuhkan resep atau kalibrasi. Setiap koreksi menjalankan
A dan B bersama selama 1 detik, atau satu pompa pH selama 1 detik. Backend
kemudian menunggu 60 detik dan bacaan baru sebelum menambahkan lagi. Volume
ml/liter tidak diasumsikan dan tidak dicatat sebagai hasil pengukuran.
Data HST lama, tanggal tanam, serta tahap HST diabaikan oleh kontrol otomatis.
Kalibrasi dan resep manual lama tetap kompatibel dengan endpoint dosis manual.

Pengaturan dapat disimpan tanpa menunggu alat tersedia. Saat menjalankan dosis,
pemetaan relay, konfirmasi relay, sirkulasi ON, sensor valid/baru, pencegahan
dosis ganda, serta batas siklus tetap diperiksa. Default aplikasi memakai
maksimum 100 siklus. Restart backend menghentikan otomatis seperti sebelumnya.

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

Pompa tidak dinyalakan otomatis. Setelah sirkulasi kembali ON, pengguna perlu
mengaktifkan otomatis kembali. Perubahan ini berlaku untuk koreksi otomatis;
kontrol manual tetap menggunakan alurnya sendiri. Deteksi pompa yang dimatikan
di luar aplikasi mengikuti interval evaluasi dan waktu respons Home Assistant,
bukan interlock perangkat keras seketika.

Tes: `node --test scripts/test-circulation-interlock.js
scripts/test-automatic-nutrients.js scripts/test-nutrient-http-and-settings.js`.
