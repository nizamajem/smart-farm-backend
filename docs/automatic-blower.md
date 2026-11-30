# Mode blower manual dan otomatis

Di aplikasi, buka tombol **Atur blower / Manual - atur mode** di bawah kontrol
Kipas GH. Aktifkan Mode Otomatis, isi suhu menyala dan suhu mati, lalu simpan.
Contoh bawaan: ON ketika suhu udara **lebih dari 30°C**, OFF ketika suhu
**28°C atau lebih rendah**. Pengguna dapat mengganti kedua batas; suhu mati
harus lebih rendah daripada suhu menyala. Di antaranya kondisi terakhir bertahan.

Backend memeriksa setiap 10 detik melalui Smart MCB blower yang sudah dipetakan.
Sensor memakai rata-rata suhu udara HA yang valid dan melapor dalam dua menit
terakhir, dengan satuan Celsius. Suhu air tidak dipakai. Tanpa mapping suhu HA,
pembacaan suhu langsung HTTP/MQTT terbaru dapat dipakai. Data HA tersimpan yang
baru dimasukkan tidak menggantikan timestamp laporan sensor aslinya.

Mode/suhu disimpan per panel dan tetap berlaku saat aplikasi ditutup. Backend
yang dimulai kembali memeriksa aturan tersimpan dengan sensor terbaru. Jika
sensor, jaringan, atau konfirmasi MCB bermasalah, otomatis dinonaktifkan dan
pesan status disimpan. Mode manual tidak mengubah ON/OFF secara otomatis.
Perintah manual ON/OFF blower menonaktifkan aturan otomatis, termasuk dari
klien lama. Mengubah mapping MCB juga menonaktifkan aturan agar pengguna dapat
memeriksa alat sebelum mengaktifkannya kembali.

Kegagalan sensor tidak secara membabi buta mematikan ventilasi: status terakhir
alat perlu diperiksa. Otomasi bergantung pada backend dan Home Assistant;
interval pemeriksaan bukan interlock perangkat keras. Integrasi HA perlu aktif
untuk perintah ON.

API pemilik/admin: `GET /api/devices/:id/blower` dan
`PUT /api/devices/:id/blower` dengan
`{enabled, onTemperature, offTemperature}`. Field state memuat pesan, suhu
evaluasi terakhir, status MCB terkonfirmasi, dan waktu evaluasi.

Deploy backend terlebih dahulu untuk migration
`AddBlowerAutomation1796018400000`, lalu APK baru. Migration hanya menambah
kolom nullable, sehingga default panel tetap manual. Tidak ada blower yang
diaktifkan oleh migration. Cadangkan database sebelum migrasi produksi.

Validasi tanpa hardware:

```text
npm run build
node --test scripts/test-automatic-blower.js scripts/test-smart-mcb.js scripts/test-circulation-interlock.js
flutter test test/blower_settings_test.dart test/farm_overview_test.dart
```
