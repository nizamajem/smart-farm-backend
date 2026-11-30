# Listrik blower dari Smart MCB

## Dua sumber listrik dan riwayat

Blower memakai `power`/`energy` dari Smart MCB. Sistem memakai sensor meter
terpisah `systemPower`/`systemEnergy` dalam `haMcbSensors`. Pilih kedua sensor
sistem dari pengaturan listrik web. Sensor tidak boleh sama dengan blower atau
dipakai panel lain. Klien lama yang tidak mengirim sensor sistem tetap
mempertahankan pemetaan sistem yang sudah tersimpan.

Migration `AddElectricityHistory1795996800000` menambahkan `mcbEnergy`,
`systemPower`, `systemEnergy`, `mcbEnergyMeter`, dan `systemEnergyMeter` pada
`sensor_readings`. Sinkronisasi HA berkala menyimpan W dan kWh kedua sumber,
termasuk identitas sensor energi saat pencatatan. Riwayat lama tidak diisi
dengan angka perkiraan. Interval mengikuti `HA_SYNC_INTERVAL_SEC` (default 300
detik) dan integrasi HA harus aktif. Endpoint riwayat tetap membatasi akses
berdasarkan pemilik panel.

Web dan aplikasi menyediakan pilihan riwayat Blower/Sistem dan filter tanggal.
Kartu menampilkan pemakaian tercatat (selisih meter), daya terakhir, daya
tertinggi, angka meter terakhir, dan waktu data yang dimuat. Detail membuka
catatan daya/angka meter per waktu. Pemakaian hanya dijumlahkan antar bacaan
dengan meter yang sama dan counter tidak turun; reset/pergantian meter diberi
penjelasan dan bagian yang tidak dapat dibandingkan tidak dijumlahkan. Nilai
kosong berbeda dari nol. Angka pemakaian mencakup rentang data yang sudah dimuat,
bukan klaim total satu hari jika data belum lengkap. Gunakan tombol muat data
lebih lama untuk melengkapi periode.

Backup database, deploy backend dengan migration terlebih dahulu, kemudian web
dan APK. Tidak ada sensor yang dipilih otomatis atau relay yang diaktifkan oleh
perubahan ini. Pemeriksaan: build backend, `node --test
scripts/test-electricity-history.js scripts/test-smart-mcb.js`, TypeScript web,
serta `flutter test test/electricity_history_test.dart` (lebar 320/390 px).

Blower/Kipas GH memakai kontrol `haMcbEntity` yang sudah tersedia. Daya saat
ini ditampilkan dalam W dan energi total dari meter ditampilkan dalam kWh pada
kartu Smart MCB web/aplikasi. Ringkasan listrik web, detail listrik aplikasi,
dan kartu kontrol Kipas GH aplikasi juga menampilkan energi total.

Admin memilih sensor **Energi total blower (Wh/kWh)** di pengaturan Smart MCB
web, bersama sensor daya, tegangan, dan arus. Gunakan sensor milik Smart MCB
blower yang sama. Backend menyimpan pilihan di `haMcbSensors.energy`, membaca
nilai dari Home Assistant, dan mengonversi Wh menjadi kWh. Sensor yang belum
dipilih atau tidak tersedia ditampilkan sebagai `--`/tanda kosong.

Energi total mengikuti penghitung Smart MCB; angka ini bukan pemakaian harian
atau biaya listrik. Jika satu MCB mengukur beberapa beban, angkanya mencakup
seluruh beban pada MCB tersebut. Perubahan tidak mengaktifkan blower atau
mengganti entity alat secara otomatis. Web/APK perlu diperbarui untuk tampilan ini.
