# Penyiraman otomatis media tanah

Petani membuka **Atur Penyiraman Otomatis** di greenhouse tanah, menyalakan
toggle, lalu menyimpan. Default setiap hari dalam WITA:

| Jam mulai | Durasi | Jam selesai |
| --- | --- | --- |
| 07:00 | 15 menit | 07:15 |
| 16:50 | 15 menit | 17:05 |

Jam, durasi, dan zona waktu bisa diedit. Mendukung 1-8 sesi, durasi 1-120 menit,
serta WIB/WITA/WIT. Sesi bertumpuk ditolak; sesi melewati tengah malam didukung.
Pengaturan awal nonaktif sampai petani mengaktifkan dan menyimpannya.

Hanya Smart Plug 1 / pompa utama penyiraman yang dijalankan. Smart valve
pengisian tandon dan blower tetap terpisah. Tidak ada syarat HST, resep,
kalibrasi dosis, atau pompa sirkulasi.

Backend memeriksa setiap 5 detik. Awal sesi termasuk, akhir sesi tidak termasuk.
ON/OFF dikirim hanya jika berbeda dari status pompa dan harus dikonfirmasi HA.
Setelah restart, backend melanjutkan sisa waktu sesi yang masih berlaku atau
mematikan pompa jika sudah di luar jadwal. Sesi terlewat tidak diputar ulang.
Gangguan HA mempertahankan jadwal dan dicoba lagi. Ini memerlukan backend dan
Home Assistant menyala; jika keduanya tidak tersedia, jam berhenti tidak dapat
dijamin oleh aplikasi. Tidak ada timer mandiri yang dipasang pada smart plug.

Kontrol manual ON/OFF pompa utama menonaktifkan jadwal. Menonaktifkan jadwal
saat otomatis sebelumnya aktif meminta OFF; konfirmasi OFF yang gagal dicoba
lagi meskipun toggle sudah nonaktif. Mengubah media ke hidroponik juga
menonaktifkan jadwal dan meminta OFF. Mengubah jam tidak menyalakan pompa pada
proses simpan; pemeriksaan berikutnya menerapkan pengaturan baru.

API pemilik/admin: `GET /api/devices/:id/irrigation` dan
`PUT /api/devices/:id/irrigation`, body:

```json
{"enabled":true,"timeZone":"Asia/Makassar","sessions":[{"start":"07:00","durationMinutes":15},{"start":"16:50","durationMinutes":15}]}
```

Deployment membutuhkan migration `AddIrrigationAutomation1796601600000`, backend,
web, dan APK baru. Jadwal tidak diaktifkan otomatis pada data operasional.

Verifikasi: `node --test scripts/test-irrigation.js` dan
`flutter test test/irrigation_settings_test.dart test/soil_greenhouse_test.dart`.
