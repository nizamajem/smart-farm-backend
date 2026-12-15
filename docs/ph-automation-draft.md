# Otomatis pH Up / Down

Di aplikasi, buka Campur Nutrisi. Pengaturan pH memakai **pH Minimum** dan **pH Maksimum**, durasi pH sekali jalan, waktu pengadukan pH, dan sakelar Otomatis pH. Tidak memakai satu target pH. Durasi sekali jalan berlaku sama untuk Up dan Down.

Petakan helper di web admin, Pengaturan perangkat, **Kontrol pH**. Pilih boolean pH Otomatis serta dua helper angka Minimum/Maksimum dari Home Assistant. Durasi dosis dan pengadukan bersifat opsional; isian aplikasi dinonaktifkan jika helper durasinya tidak dipetakan. Lihat [pemetaan Home Assistant](ha-nutrients.md#kontrol-ph-terpisah).

Setelah dipetakan, aplikasi membaca dan menulis helper pH secara langsung. Sakelar pH terpisah dari AB Mix dan dapat dimatikan meskipun helper angka tidak tersedia. Menyimpan angka tidak mengubah sakelar. Otomatisasi HA yang sudah menggunakan helper tersebut tetap menjalankan pompa saat aplikasi ditutup.

`GET/PUT /api/devices/:id/nutrients/ph/automatic` membaca/menyimpan angka pH. `GET/PUT /api/devices/:id/nutrients/ph/automatic/mode` membaca/menulis boolean pH; PUT menerima `{"enabled": true}` atau `{"enabled": false}`. Endpoint memeriksa login dan kepemilikan greenhouse.

Sebelum pemetaan tersedia, pengaturan tetap tersimpan sebagai draf di `phAutomationDraft` dan sakelar dinonaktifkan. Draf lama dengan `targetPh` masih bisa dibaca API, tetapi aplikasi meminta pengguna mengisi dua batas baru. Menyimpan draf tidak menjalankan pompa atau membuat otomatisasi HA.
