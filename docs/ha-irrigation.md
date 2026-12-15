# Penyiraman GH3 melalui Home Assistant

Greenhouse media tanah menampilkan menu **Penyiraman Otomatis** sebagai pengganti Campur Nutrisi. Menu ini memuat satu durasi dalam menit, Jam Penyiraman 1, Jam Penyiraman 2, dan sakelar otomatis. Kedua jadwal memakai durasi yang sama.

Di web admin, pilih media tanah, lalu **Penyiraman Otomatis melalui Home Assistant**. Petakan ID entity sebenarnya dari HA:

| Parameter | Jenis helper |
| --- | --- |
| Penyiraman Otomatis | `input_boolean` |
| Durasi Penyiraman | `input_number`, 1–120 menit |
| Jam Penyiraman 1 | `input_datetime`, waktu saja, detik 00 |
| Jam Penyiraman 2 | `input_datetime`, waktu saja, detik 00 |

Pemetaan disimpan di `devices.haIrrigation` melalui `PUT /api/home-assistant/devices/:id/irrigation` (admin). Body memakai `enabled`, `durationMinutes`, `start1`, dan `start2`, berisi ID entity. Nama entity tidak diasumsikan dari nama tampilannya. Migration `AddHaIrrigation1797292800000` menambahkan kolom tersebut.

`GET/PUT /api/devices/:id/irrigation` membaca/menulis parameter HA dengan bentuk config yang sama dengan endpoint jadwal lama. Respons menyertakan `source: "home_assistant"`. Menyimpan angka/jam tidak mengubah sakelar otomatis. `GET/PUT /api/devices/:id/irrigation/mode` mengakses boolean saja; PUT menerima `{"enabled": true}` atau `{"enabled": false}`. Mode tetap bisa dimatikan saat helper angka/jam tidak tersedia.

Penjadwal backend melewati perangkat yang memakai pemetaan HA. Otomatisasi HA yang sudah ada harus memakai keempat helper itu dan mengendalikan pompa/valve sesuai jadwal. Integrasi tidak membuat atau mengganti otomatisasi HA. Pilihan zona waktu mengikuti konfigurasi HA; aplikasi tidak mengubah zona waktu HA.

Kontrol GH3 terpisah:

- `accessories.plugs[0]`: Pompa Penyiraman.
- `accessories.irrigationValve`: Smart Valve Penyiraman / Valve Output.
- `accessories.valve`: Smart Valve Isi Air / Katup Air Tandon.

Pemetaan valve penyiraman tersedia di pengaturan perlengkapan web dan menggunakan entity `switch`. Semua kontrol memakai entity berbeda. Kontrol manual pompa atau valve penyiraman menonaktifkan boolean otomatis HA sebelum ON; OFF tetap dicoba jika penonaktifan mode gagal. Kontrol valve isi air tidak mengubah valve penyiraman. Menyimpan pemetaan tidak mengirim ON/OFF.

Perangkat tanpa pemetaan HA tetap memakai penjadwal backend lama. Halaman Penyiraman Otomatis pada aplikasi meminta pemetaan HA terlebih dahulu, sesuai konfigurasi GH3.

Validasi lokal menggunakan SQLite di memori dan HA tiruan, tanpa mengendalikan perangkat asli:

```powershell
npm run build
node --test scripts/test-ha-irrigation.js scripts/test-irrigation.js scripts/test-panel-accessories.js
```
