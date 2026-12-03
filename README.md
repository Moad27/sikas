# SI-KAS HIMASTA

Aplikasi ini memakai Supabase Auth dan PostgreSQL untuk autentikasi dan penyimpanan data.

## Menyiapkan Supabase

1. Buat proyek di Supabase.
2. Buka **SQL Editor**, lalu jalankan seluruh isi [`supabase/schema.sql`](./supabase/schema.sql). Skrip ini membuat tabel, trigger profil otomatis, kebijakan Row Level Security (RLS), fungsi transaksi, dan kategori awal.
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
6. Daftarkan akun melalui halaman **Buat Akun**. Pilihan **Bendahara** hanya mengirim permintaan; setiap akun baru tetap ber-role `anggota` sampai administrator menyetujuinya.
7. Untuk melihat permintaan bendahara yang belum disetujui, jalankan di SQL Editor:

   ```sql
   select id_himpunan, full_name, requested_role, role
   from public.profiles
   where requested_role = 'bendahara'
     and role <> 'bendahara';
   ```

   Setelah memeriksa pemilik akun, administrator dapat menyetujui permintaan dengan mengganti ID:

   ```sql
   update public.profiles
   set role = 'bendahara'
   where id_himpunan = 'HIM-2026-001';
   ```

   Jangan mengubah `role` hanya berdasarkan pilihan pada form publik. Persetujuan harus dilakukan melalui Supabase sebagai administrator proyek.

## Catatan operasional

- Login dan reset password memakai email Supabase Auth; ID Himpunan dipakai sebagai identitas profil.
- Supabase Auth dapat meminta konfirmasi email sesuai pengaturan **Authentication > Providers > Email**.
- Anggota hanya dapat melihat dan mengirim pembayaran iuran miliknya. Bendahara dapat mengelola transaksi, kategori, dan verifikasi iuran. Aturan ini ditegakkan di database dengan RLS dan fungsi database, bukan hanya dengan menyembunyikan elemen UI.
- Setelah permintaan bendahara disetujui dan akun login ulang, bendahara dapat menambah dan mengoreksi transaksi, menambah kategori kas, serta memverifikasi pembayaran iuran.
- Persetujuan iuran dan pencatatan transaksi kas terkait berjalan dalam satu fungsi database, sehingga tidak menyisakan transaksi sebagian jika terjadi kegagalan.
- Saat URL/key belum diisi atau koneksi gagal, aplikasi menampilkan pesan yang dapat ditindaklanjuti dan tidak menjalankan login demo.
