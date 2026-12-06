# Status panel dan pilihan otomatis

Status online sebelumnya memakai batas 2 menit sementara HA disinkronkan setiap
5 menit, serta memakai timestamp laporan entity yang bisa tetap lama ketika
nilai tidak berubah. Panel tanah yang hanya memiliki pemetaan aksesori juga
tidak disertakan dalam sinkronisasi.

Sekarang HA disinkronkan segera saat startup dan secara berkala, default 30
detik. Nilai `HA_SYNC_INTERVAL_SEC` positif dibatasi maksimal 60 detik untuk
menjaga pemeriksaan di bawah batas offline 2 menit. Nilai nonpositif tetap
mematikan penjadwalan. `ha.enabled` tetap menentukan apakah integrasi dijalankan.

`lastSeenAt` diperbarui saat permintaan HA berhasil dan ada entity panel yang
tersedia. Pemetaan kontrol, tandon, soil, sensor air, dan sensor udara dihitung.
Nilai sensor yang tidak berubah tidak membuat panel offline. Kegagalan HA atau
semua entity unavailable tidak memperbarui waktu kontak. Online menyatakan
ketersediaan panel melalui integrasi; bukan jaminan aliran air atau putaran pompa.
Kesegaran sensor untuk dosing tetap diperiksa terpisah dari status online.

Pilihan `automaticNutrients.enabled` tidak lagi diubah ke false karena sensor
terlambat, sirkulasi belum ON, gangguan koneksi, atau restart. Kondisi tersebut
ditampilkan lewat `automaticState.paused` dan pesan. Menunggu yang belum
memutus dosis dapat pulih otomatis dengan kondisi alat dan bacaan baru yang
valid. Dosis terputus, perintah gagal setelah reservasi dosis, atau batas siklus
mengaktifkan `requiresReview`; dosis berikutnya diblokir hingga pengguna menekan
Lanjutkan Otomatis. Tidak ada pengulangan dosis tanpa umpan balik baru.

Kontrol manual, Hentikan Pencampuran, pilihan OFF oleh petani, dan perubahan ke
media tanah tetap menonaktifkan otomatis. Penghentian internal/shutdown
menggunakan `preserveAutomatic` agar tidak mengubah pilihan petani. Tampilan web
mengabaikan hasil polling yang dimulai sebelum perubahan/simpan terbaru.

Pemakaian listrik dihapus dari ringkasan, kartu blower, pengaturan UI, riwayat,
dan detail web/APK. Riwayat tersimpan dan endpoint meter lama tetap kompatibel;
perubahan ini tidak menghapus data database atau fungsi kontrol blower.

Verifikasi: `node --test scripts/test-ha-presence.js
scripts/test-automatic-nutrients.js scripts/test-circulation-interlock.js`.
