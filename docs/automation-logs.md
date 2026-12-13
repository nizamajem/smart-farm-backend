# Log blower dan penyiraman

Website admin → **Logs → Home Assistant** menampilkan event `Otomatis Blower`, `Otomatis Penyiraman`, `Perintah Blower`, dan `Perintah Perlengkapan`. Buka detail event untuk melihat ID/nama greenhouse, entity, perintah ON/OFF, otomatis/manual, hasil konfirmasi, konfigurasi jadwal/suhu, serta alasan kegagalan. Kegagalan evaluasi yang sama dicatat saat berubah lalu maksimal setiap lima menit; percobaan otomatis tetap berjalan sesuai intervalnya. Perintah berhasil, gagal, dan pemulihan sambungan dicatat terpisah.

Event ini diarsipkan ke `automation-logs.json` di direktori database (`DB_PATH`). Pada Docker produksi, lokasinya `/app/data/automation-logs.json`, ikut volume data backend. Arsip menyimpan maksimal `LOG_BUFFER_SIZE` event terakhir (default 2000), dimuat saat restart. Path dapat diganti melalui `AUTOMATION_LOG_PATH`. Tombol Hapus pada kanal HA juga menghapus arsip. Log mentah kanal lain tetap mengikuti buffer memori yang sudah ada. Tes memori tidak mengarsipkan kecuali `AUTOMATION_LOG_PATH` ditetapkan.

Blower memerlukan bacaan suhu Celsius valid, berumur maksimal dua menit; bacaan dari masa depan lebih dari lima detik ditolak. Sensor yang tidak valid tidak diganti dengan cache HA lama. Di luar jam blower, OFF tidak bergantung pada suhu. Histeresis mempertahankan kondisi di antara batas hidup/mati. Perintah manual menonaktifkan mode otomatis.

Penyiraman media tanah hanya mengendalikan pompa utama (`plug1`) sesuai zona waktu dan durasi jadwal. Jadwal bertumpuk ditolak. OFF yang gagal dicoba ulang setelah sambungan pulih; jadwal yang sepenuhnya terlewat tidak diputar ulang. Nonaktif jadwal menggunakan `stopPending` sampai OFF terkonfirmasi. Kontrol manual menonaktifkan jadwal.

Pemeriksaan kode dan tes memakai HA tiruan. Server/HA yang offline tidak dapat menjamin OFF fisik pada perangkat yang sedang ON. Pembatas waktu di perangkat tetap diperlukan untuk menjamin batas durasi saat komunikasi terputus. Ini bukan pengujian fisik pompa/blower di greenhouse.
