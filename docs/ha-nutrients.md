# Otomatis AB mix melalui Home Assistant

Home Assistant menjadi sumber parameter dan menjalankan otomatisasi. Backend hanya membaca helper HA dan mengirim perubahan dari aplikasi. Backend tidak menjalankan siklus dosing lokal untuk perangkat yang memiliki pemetaan `haNutrients`.

## Entity GH1 dan GH2

| Parameter aplikasi | GH1 | GH2 |
| --- | --- | --- |
| Mode otomatis | `input_boolean.gh1_ab_mix_otomatis` | `input_boolean.gh2_ab_mix_otomatis` |
| Min Target TDS di aplikasi / Target TDS di HA | `input_number.gh1_target_tds` | `input_number.gh2_target_tds` |
| Durasi dosis A+B | `input_number.gh1_durasi_dosis_ab` | `input_number.gh2_durasi_dosis_ab` |
| Waktu pengadukan | `input_number.gh1_waktu_pengadukan_ab` | `input_number.gh2_waktu_pengadukan_ab` |

Entity di atas diberikan pemilik greenhouse. Keempat entity AB Mix di atas tidak mencakup pH; aplikasi menyembunyikan pengaturan target pH. Pemetaan opsional target pH atau min–maks tersedia untuk otomatisasi HA yang sudah mendukungnya.

Kolom **Min Target TDS** di aplikasi memakai nilai tunggal helper HA secara langsung (`targetPpm` pada API). Contoh: nilai HA 500 tampil 500; saat pengguna menyimpan 520, `input_number.gh1_target_tds` ditulis 520. Nilai ini tidak dihitung rata-rata dengan Max Target TDS. Untuk pemetaan empat entity GH1/GH2 di atas, kolom Max Target TDS tidak ditampilkan karena tidak memiliki helper HA.

## Mengaktifkan integrasi

1. Konfigurasikan `HA_BASE_URL` dan `HA_TOKEN` pada backend serta aktifkan integrasi HA. Token tetap di server.
2. Deploy backend dan frontend, serta perbarui aplikasi mobile. Migration `AddHaNutrients1797120000000` dijalankan saat backend mulai (atau lewat migration runner deployment).
3. Matikan otomatis backend lama dan hentikan pompa. Di web admin, buka Pengaturan perangkat → **Otomatis AB Mix melalui Home Assistant**.
4. Pada greenhouse yang benar, pilih **Isi entity GH1** atau **Isi entity GH2**, periksa ID, lalu **Simpan pemetaan otomatis**. Backend memeriksa entity langsung di HA dan mencegah pemakaian helper yang sama oleh panel lain. Menyimpan pemetaan tidak mengubah helper HA.
5. Di aplikasi → Campur Nutrisi, periksa target TDS, durasi dosis, dan waktu pengadukan. Simpan perubahan dan cocokkan nilainya di dashboard HA. Mode otomatis memakai helper boolean yang sama.

API admin: `PUT /api/home-assistant/devices/:id/nutrients` (JWT admin):

```json
{
  "enabled": "input_boolean.gh1_ab_mix_otomatis",
  "targetPpm": "input_number.gh1_target_tds",
  "abRunSeconds": "input_number.gh1_durasi_dosis_ab",
  "settleSeconds": "input_number.gh1_waktu_pengadukan_ab"
}
```

Status dan perubahan parameter memakai `GET/PUT /api/devices/:id/nutrients/automatic`, dengan pemeriksaan kepemilikan perangkat. Status HA mengembalikan `source: "home_assistant"`, `config`, `parameters`, dan `limits`. Klien mengirim hanya parameter yang diedit agar perubahan HA pada parameter lain tidak tertimpa. Pengaturan lokal backend tidak ditimpa dengan salinan parameter HA.

Saklar otomatis memakai `GET/PUT /api/devices/:id/nutrients/automatic/mode`. PUT cukup mengirim `{"enabled": true}` atau `{"enabled": false}`. Endpoint ini hanya membaca/menulis boolean yang dipetakan dan memverifikasi nilainya, tanpa memeriksa pompa, sensor, target, jeda, atau saklar integrasi. Endpoint tetap memeriksa login dan kepemilikan greenhouse.

## Perilaku

- Perubahan langsung di HA dibaca aplikasi setiap 2 detik selama halaman aktif. Isian yang sedang diedit tetap dipertahankan hingga disimpan; parameter lain mengikuti HA.
- Mengubah parameter hanya menulis helper angka tersebut dengan `input_number.set_value`, lalu membaca balik nilainya. Posisi saklar otomatis tidak diubah saat menyimpan angka.
- Bila sebagian penulisan angka gagal, nilai yang sudah tersimpan tetap ada dan saklar otomatis mempertahankan posisinya. Aplikasi membaca ulang keadaan nyata; pengguna dapat memperbaiki lalu menyimpan ulang.
- Bila parameter angka tidak tersedia, simpan angka dinonaktifkan. Saklar otomatis tetap dapat diubah selama helper boolean dapat dijangkau. Isian angka yang belum valid dan pompa yang sedang ON tidak menghalangi saklar otomatis.
- Mode yang ditampilkan mengikuti helper boolean HA. Logika dosing sepenuhnya milik otomatisasi HA. Jika helper boolean tidak dapat dijangkau, aplikasi menampilkan status belum terkonfirmasi dan tidak berpura-pura berhasil. Tidak ada fallback dosing otomatis ke backend.
- Kontrol manual A/B mematikan boolean otomatis HA sebelum mengambil alih. Kontrol manual pH Up/Down meminta otomatis AB Mix dan pH dimatikan terlebih dahulu; jika masih aktif, perintah ditolak tanpa mengubah mode atau pompa. Tombol Hentikan mematikan mode HA serta mengirim OFF ke relay. ON dosing terkalibrasi dari endpoint lama ditolak untuk panel yang sudah memakai HA.
- Otomatisasi yang berjalan di HA harus menggunakan keempat helper ini dan menghentikan proses/pompa ketika boolean otomatis menjadi OFF. Integrasi ini tidak membuat atau mengganti YAML otomatisasi HA. Pengaturan pengadukan adalah jeda otomatisasi HA, bukan saklar motor pengaduk baru.
- Durasi dosis aplikasi tetap 1–60 detik, waktu pengadukan 1–3600 detik, target TDS 1–10000 ppm, dengan validasi tambahan min/max/step milik helper HA. Durasi menggunakan detik. Mode backend lama mempertahankan jeda minimum 60 detik.

Pemeriksaan lokal memakai HA tiruan dan SQLite di memori; tidak mengendalikan pompa asli:

```powershell
cd backend
npm run build
node --test scripts/test-ha-nutrients.js scripts/test-automatic-nutrients.js scripts/test-mobile-panel.js scripts/test-manual-takeover.js
```

Referensi aksi HA: [Input number](https://www.home-assistant.io/integrations/input_number/), [Input boolean](https://www.home-assistant.io/integrations/input_boolean/).


## Kontrol pH terpisah

Di Pengaturan perangkat, bagian **Kontrol pH** selalu menampilkan:

- **pH Otomatis (nyala / mati)**: pilih entity `input_boolean` milik sakelar pH di HA.
- **pH Minimum** dan **pH Maksimum**: pilih dua helper `input_number` yang digunakan otomatisasi pH. Tidak memakai satu target pH.
- **Durasi dosis pH** dan **Waktu pengadukan pH**: opsional, memakai helper detik khusus pH. Tanpa pemetaan, kedua durasi tidak dapat diedit dari aplikasi.

Gunakan ID entity sebenarnya dari HA; nama tampilan pada dashboard tidak memastikan ID entity. Tombol Isi entity GH1/GH2 mengisi parameter AB Mix dan mempertahankan pilihan pH. Matikan kedua mode otomatis sebelum mengganti atau melepas pemetaan.

API pemetaan tetap `PUT /api/home-assistant/devices/:id/nutrients`, dengan tambahan `phEnabled`, `phMin`, `phMax`, `phRunSeconds`, dan `phSettleSeconds`. Kolom `enabled` tetap khusus AB Mix. Setiap helper harus berbeda, termasuk antara AB Mix dan pH.

Aplikasi membaca/menyimpan rentang melalui `GET/PUT /api/devices/:id/nutrients/ph/automatic`. Sakelar pH memakai `GET/PUT /api/devices/:id/nutrients/ph/automatic/mode`; PUT mengirim `{"enabled": true}` atau `{"enabled": false}`. Sakelar hanya mengakses boolean pH sehingga tetap bekerja saat helper angka tidak tersedia. Menyimpan angka pH tidak mengubah posisi sakelar AB Mix ataupun pH. Kontrol manual pH Up/Down memerlukan kedua mode otomatis OFF terlebih dahulu. Beranda menampilkan popup bila mode masih aktif, dan tidak menampilkan ikon pause pH. Kontrol manual A/B dan Hentikan tetap menonaktifkan kedua otomatisasi sebelum mengambil alih.

Otomatisasi HA yang sudah ada tetap menjalankan pompa: pH di bawah minimum memicu pH Up, di atas maksimum memicu pH Down, dan di dalam rentang tidak memerlukan koreksi. Integrasi ini memetakan helper yang sudah dipakai otomatisasi tersebut; tidak membuat otomatisasi HA. Pengaturan lama tanpa pemetaan pH tetap berupa draf yang tidak menjalankan pompa.
