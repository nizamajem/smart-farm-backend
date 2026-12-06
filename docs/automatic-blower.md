# Mode blower manual dan otomatis

Di aplikasi, buka tombol **Atur blower / Manual - atur mode** di bawah kontrol
Kipas GH. Aktifkan Mode Otomatis, isi suhu menyala dan suhu mati, lalu simpan.
Contoh bawaan: ON ketika suhu udara **lebih dari 30°C**, OFF ketika suhu
**28°C atau lebih rendah**. Pengguna dapat mengganti kedua batas; suhu mati
harus lebih rendah daripada suhu menyala. Di antaranya kondisi terakhir bertahan.

Backend memeriksa setiap 10 detik melalui Smart MCB blower yang sudah dipetakan.
Di website, buka **Blower / Kipas GH > Atur otomatis blower**. Selain batas
suhu, tersedia **Batasi rentang jam setiap hari** dengan jam mulai, jam selesai,
dan zona waktu WIB, WITA, atau WIT (bawaan WITA). Contoh 10:00–14:00:
blower mulai menyala ketika suhu >30°C selama jadwal, berhenti pada suhu
≤28°C, dan mati saat jam 14:00 meskipun suhu masih tinggi. Awal jadwal
termasuk, akhir jadwal tidak termasuk; perubahan diterapkan pada pemeriksaan
berikutnya. Jadwal 22:00–02:00 melewati tengah malam. Jam mulai dan selesai
harus berbeda. Tanpa batas jam, aturan suhu berlaku sepanjang hari.

Pengaturan jadwal hanya tersedia di website; aplikasi tetap mengatur suhu.
Mengubah suhu dari aplikasi mempertahankan jadwal website yang tersimpan.
Kontrol manual tetap menonaktifkan otomatis. Di luar jadwal, perintah OFF
tidak memerlukan pembacaan suhu baru; status MCB tetap harus tersedia.

Pengaturan dapat disimpan dan otomatis dapat diaktifkan tanpa menunggu sensor,
MCB, atau koneksi Home Assistant tersedia. Tidak ada batas umur bacaan dua menit.
Sensor memakai rata-rata suhu udara HA yang valid dengan satuan Celsius. Suhu air tidak dipakai. Tanpa mapping suhu HA,
pembacaan suhu langsung HTTP/MQTT terakhir dapat dipakai. Data HA tersimpan
tidak menggantikan mapping sensor HA yang belum tersedia.

Mode/suhu disimpan per panel dan tetap berlaku saat aplikasi ditutup. Backend
yang dimulai kembali memeriksa aturan tersimpan. Jika sensor, jaringan, atau
konfirmasi MCB belum tersedia, otomatis tetap aktif dan mencoba lagi pada
pemeriksaan berikutnya. Pesan status disimpan. Mode manual tidak mengubah ON/OFF secara otomatis.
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
Field opsional `schedule: {start: "10:00", end: "14:00", timeZone: "Asia/Makassar"}`
menyimpan jadwal dalam kolom JSON yang sudah tersedia, tanpa migrasi tambahan.
`schedule: null` menghapus batas jam; field yang tidak dikirim mempertahankan
jadwal tersimpan agar kompatibel dengan aplikasi. Zona waktu yang didukung:
`Asia/Jakarta`, `Asia/Makassar`, `Asia/Jayapura`. Deploy backend dan website
untuk fitur jadwal ini; perubahan APK tidak diperlukan.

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
