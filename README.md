# SI-KAS HIMASTA

Aplikasi ini memakai Supabase Auth dan PostgreSQL untuk autentikasi dan penyimpanan data.

## Menyiapkan Supabase

1. Buat proyek di Supabase.
2. Buka **SQL Editor**, lalu jalankan seluruh isi [`supabase/schema.sql`](./supabase/schema.sql). Skrip ini membuat tabel, trigger profil otomatis, kebijakan Row Level Security (RLS), fungsi transaksi, kategori awal, bucket bukti privat, dan mengaktifkan Realtime untuk tabel dashboard. Jalankan ulang skrip setelah mengambil perubahan terbaru.
3. Salin **Project URL** dan **anon/public key** dari **Project Settings > API** ke [`config.js`](./config.js):

   ```js
   window.SIKAS_SUPABASE_CONFIG = {
       url: "https://PROJECT_REF.supabase.co",
       anonKey: "SUPABASE_ANON_PUBLIC_KEY"
   };
   ```

   Hanya gunakan anon/public key di browser. Jangan pernah menaruh `service_role` key atau kredensial database di file frontend.
4. Di **Authentication > URL Configuration**, set **Site URL** ke alamat aplikasi saat lokal dan produksi. Tambahkan URL lokal (contoh `http://localhost:8000`) di **Redirect URLs** agar alur reset password dapat kembali ke aplikasi.
5. Jalankan aplikasi lewat server HTTP lokal, bukan dengan membuka `index.html` sebagai `file://`. Contoh jika Python tersedia:

   ```sh
   python -m http.server 8000
   ```

   Kemudian buka `http://localhost:8000`.
6. Untuk membuat undangan bendahara, jalankan query berikut di **SQL Editor**. Kode acak berlaku satu kali selama 24 jam; salin hasil `code` dan berikan hanya kepada orang yang berwenang.

   ```sql
   with invite as (
       select lower(
           replace(gen_random_uuid()::text, '-', '') ||
           replace(gen_random_uuid()::text, '-', '')
       ) as code
   )
   insert into private.bendahara_invites (code, expires_at)
   select code, now() + interval '24 hours'
   from invite
   returning code, expires_at;
   ```

7. Pada form **Buat Akun**, pilih **Bendahara** dan masukkan kode undangan tersebut. Database memvalidasi dan memakai kode sekali saja, lalu langsung menetapkan role bendahara. Tanpa kode valid, pendaftaran dengan role bendahara ditolak; pengguna masih dapat mendaftar sebagai anggota. Kode tidak perlu dimasukkan ke `config.js` atau Vercel.

8. Akun bendahara lama yang sudah terdaftar sebagai anggota tidak otomatis berubah. Untuk akun yang sudah Anda verifikasi, administrator dapat mengubah role lewat SQL Editor:

   ```sql
   update public.profiles
   set role = 'bendahara'
   where id_himpunan = 'HIM-2026-001';
   ```

   Jalankan ulang `supabase/schema.sql` setelah memperbarui proyek agar fungsi pendaftaran dan tabel undangan tersedia.

## Catatan operasional

- Login dan reset password memakai email Supabase Auth; ID Himpunan dipakai sebagai identitas profil dan dibuat otomatis saat form pendaftaran dibuka dengan format `HIM-1234-567`. Gunakan **Generate ulang** untuk membuat ID lain.
- Supabase Auth dapat meminta konfirmasi email sesuai pengaturan **Authentication > Providers > Email**.
- Anggota hanya dapat melihat dan mengirim pembayaran iuran miliknya. Bendahara dapat mengelola transaksi, kategori, dan verifikasi iuran. Aturan ini ditegakkan di database dengan RLS dan fungsi database, bukan hanya dengan menyembunyikan elemen UI.
- Setelah akun bendahara mengonfirmasi email (jika diminta) dan login, bendahara dapat menambah dan mengoreksi transaksi, menambah kategori kas, serta memverifikasi pembayaran iuran.
- Dashboard menghitung saldo kumulatif dari seluruh transaksi tersimpan; pemasukan dan pengeluaran mengikuti bulan yang dipilih, sedangkan iuran menunggu verifikasi menghitung semua iuran berstatus `Pending`. Pilihan bulan mengikuti tanggal transaksi yang ada. Jika ada saldo kas sebelum aplikasi digunakan, catat saldo awal sebagai transaksi agar saldo dashboard sesuai.
- Perubahan transaksi, kategori, audit, dan iuran dari pengguna lain disinkronkan menggunakan Supabase Realtime. Jika kanal realtime gagal, pastikan skema terbaru sudah dijalankan dan tabel tercantum di publikasi `supabase_realtime`.
- Bukti transaksi/iuran diunggah ke bucket privat `sikas-proofs` (maksimal 5 MB; JPG, PNG, WEBP, atau PDF). Jalankan skema terbaru untuk membuat bucket dan kebijakannya. URL bukti disimpan sebagai path objek, lalu preview memakai signed URL sementara; data lama tanpa bukti menampilkan keterangan, bukan gambar rusak.
- Jika muncul `Bucket not found`, jalankan ulang seluruh `supabase/schema.sql` pada proyek Supabase yang URL-nya dipakai di `config.js`. Pastikan bucket berhasil dibuat dengan menjalankan `select id, name, public from storage.buckets where id = 'sikas-proofs';` di SQL Editor; hasilnya harus menunjukkan `sikas-proofs` dengan `public = false`.
- Persetujuan iuran dan pencatatan transaksi kas terkait berjalan dalam satu fungsi database, sehingga tidak menyisakan transaksi sebagian jika terjadi kegagalan.
- Saat URL/key belum diisi atau koneksi gagal, aplikasi menampilkan pesan yang dapat ditindaklanjuti dan tidak menjalankan login demo.
