# Media tanam per greenhouse

Admin memilih **Tanah - Penyiraman** untuk Greenhouse 3 Cabe melalui Profil
aplikasi pada panel terpilih, atau Pengaturan greenhouse di website. Pilihan
tersimpan di `devices.growingMedium`: `soil` atau `hydroponic`.
Nama dan nomor panel tidak menentukan media tanam secara otomatis.

Panel tanah menampilkan Kondisi Air dan Monitoring Sensor Lainnya seperti
panel lain, ditambah smart valve pengisian, level tandon utama, pompa utama
untuk penyiraman, dan blower beserta pengaturan otomatis blower. Setiap soil
sensor hanya memuat kelembapan tanah dan suhu tanah, tanpa mencampurnya dengan
suhu udara. Kartu dan menu pemakaian listrik dihapus dari web/APK. Nutrisi A/B,
pH, sirkulasi, tirai, dan tandon larutan A/B tidak muncul dalam kontrol harian.
Smart valve menggunakan pemetaan `accessories.valve`, pompa penyiraman memakai
`accessories.plugs[0]`, level memakai tandon `main`, dan blower memakai MCB.
Pengisian dan penyiraman memakai sakelar manual yang statusnya dikonfirmasi;
jadwal penyiraman tersedia melalui **Atur Penyiraman Otomatis**. Smart valve
tetap dikendalikan terpisah untuk mengisi tandon. Lihat `irrigation.md`.

Level Air Tandon berada langsung di bawah Kondisi Air. Kartu ikon dan persentase
berjajar horizontal dengan ukuran yang sama seperti kartu kondisi air. Hidroponik
menampilkan Utama, Larutan A, dan Larutan B; tanah hanya Utama. Bacaan yang belum
terkonfirmasi ditampilkan `--`, tanpa menganggapnya 0%. Tidak perlu membuka
halaman terpisah untuk melihat persentase.

API admin: `PATCH /devices/:id/growing-medium` dengan
`{"growingMedium":"soil"}` (prefix produksi `/api`). Pengguna biasa ditolak.
Pemilihan tanah menonaktifkan otomatis nutrisi dan mengirim OFF untuk pemetaan
relay dosing yang masih ada. Jika OFF gagal, penanda tanah tetap tersimpan
untuk memblokir dosis baru, dan API melaporkan kegagalan konfirmasi OFF.
Mengembalikan hidroponik tidak mengaktifkan nutrisi secara otomatis.

Backend juga menolak aktivasi nutrisi, dosis A/B, dosis pH, dan ON relay dosing
dari aplikasi lama. OFF tetap tersedia. ON sirkulasi/tirai ditolak pada panel
tanah; valve, pompa utama, dan blower tetap bisa digunakan.

Jalankan migration `AddGrowingMedium1796515200000` saat deployment backend,
kemudian perbarui web dan APK. Semua panel lama mendapat default `hydroponic`;
admin perlu menandai Greenhouse 3 Cabe sebagai tanah pada database operasional.
Database lokal workspace saat pengembangan hanya memiliki Greenhouse 1.

Tes: `node --test scripts/test-growing-medium.js` dan
`flutter test test/soil_greenhouse_test.dart`.
