# Persiapan otomatis pH Up / Down

Di aplikasi, buka Campur Nutrisi → Pengaturan Campur Nutrisi. Kolom kiri berisi target TDS, durasi A+B, waktu pengadukan AB, dan toggle Otomatis AB. Kolom kanan berisi target pH, lama pH sekali jalan, waktu pengadukan pH, dan toggle Otomatis pH.

Durasi pH sekali jalan (1–60 detik) berlaku sama untuk pH Up dan Down; API menyimpan keduanya dengan nilai yang sama pada `upSeconds` dan `downSeconds`. Waktu pengadukan pH menerima 1–3600 detik. Nilai awal kosong agar tidak dianggap sebagai takaran yang sudah ditentukan. Nilai lama dengan durasi Up/Down berbeda perlu diisi ulang melalui kolom durasi tunggal. Kedua toggle berada di bawah semua parameter dengan satu tombol **Simpan Pengaturan** tepat di bawahnya untuk AB dan pH. Isian pH yang belum disentuh tidak ikut disimpan dan tidak menghalangi penyimpanan AB. Isian pH yang diedit divalidasi sebelum penyimpanan. Kedua permintaan simpan tetap terpisah di backend; jika penyimpanan pH gagal setelah AB berhasil, aplikasi menampilkan kesalahan pH. Toggle pH tampil OFF dan tidak dapat diaktifkan sebelum integrasi HA tersedia.

`GET/PUT /api/devices/:id/nutrients/ph/automatic` membaca/menyimpan pengaturan persiapan per greenhouse. Endpoint memeriksa login dan kepemilikan perangkat. Penyimpanan memakai kolom `phAutomationDraft` dengan migration `AddPhAutomationDraft1797206400000`.

Respons selalu menyatakan `configured: false`, `enabled: false`, `status: "not_configured"`. Tidak ada panggilan Home Assistant, perintah relay, atau jadwal dosing dari pengaturan ini. Pengaturan AB mix dan kalibrasi pH manual tidak diubah.

Setelah entity dan otomatisasi HA dibuat, diperlukan penghubung berikut: saklar otomatis pH, target pH, durasi dosis Up, durasi dosis Down, dan waktu pengadukan pH. ID entity belum diasumsikan atau dibuat oleh tahap persiapan ini. Sambungan dua arah dan aktivasi otomatis pH belum tersedia sampai penghubung tersebut diimplementasikan.
