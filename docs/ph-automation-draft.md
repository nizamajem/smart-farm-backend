# Persiapan otomatis pH Up / Down

Di aplikasi, buka Campur Nutrisi → **Otomatis pH Up / Down**. Bagian ini dapat dibuka untuk mengisi target pH, durasi dosis Up dan Down (masing-masing 1–60 detik), serta waktu pengadukan (1–3600 detik). Nilai awal kosong agar tidak dianggap sebagai takaran yang sudah ditentukan.

`GET/PUT /api/devices/:id/nutrients/ph/automatic` membaca/menyimpan pengaturan persiapan per greenhouse. Endpoint memeriksa login dan kepemilikan perangkat. Penyimpanan memakai kolom `phAutomationDraft` dengan migration `AddPhAutomationDraft1797206400000`.

Respons selalu menyatakan `configured: false`, `enabled: false`, `status: "not_configured"`. Tidak ada panggilan Home Assistant, perintah relay, atau jadwal dosing dari pengaturan ini. Pengaturan AB mix dan kalibrasi pH manual tidak diubah.

Setelah entity dan otomatisasi HA dibuat, diperlukan penghubung berikut: saklar otomatis pH, target pH, durasi dosis Up, durasi dosis Down, dan waktu pengadukan pH. ID entity belum diasumsikan atau dibuat oleh tahap persiapan ini. Sambungan dua arah dan aktivasi otomatis pH belum tersedia sampai penghubung tersebut diimplementasikan.
