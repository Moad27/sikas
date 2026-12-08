# SI-KAS HIMASTA

Website ini menggunakan Python Flask sebagai backend, MySQL untuk penyimpanan, dan sesi Flask untuk autentikasi. Jangan membuka `index.html` langsung atau menjalankan server statis; semua endpoint harus dilayani oleh Flask.

## Menjalankan secara lokal

1. Pasang Python 3.10+ dan MySQL 8.0.16+.
2. Buat virtual environment dan pasang dependensi:

   ```powershell
   py -m venv .venv
   .\.venv\Scripts\Activate.ps1
   python -m pip install -r requirements.txt
   ```

3. Buat database dan tabel awal:

   ```powershell
   mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS sikas CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
   cmd /c "mysql -u root -p sikas < mysql_schema.sql"
   ```

4. Salin `.env.example` menjadi `.env` dengan `Copy-Item .env.example .env`, lalu isi kredensial MySQL. Atur `FLASK_SECRET_KEY` dengan nilai acak panjang, misalnya hasil:

   ```powershell
   python -c "import secrets; print(secrets.token_hex(32))"
   ```

5. Jalankan aplikasi dan buka `http://127.0.0.1:5000`:

   ```powershell
   python app.py
   ```

## Admin Master dan akun bendahara

Untuk pemasangan baru, schema MySQL sudah mendukung role `admin_master` dan username. Untuk database lama, cadangkan database terlebih dahulu. Jika role Admin Master belum tersedia, jalankan migrasi role:

```powershell
cmd /c "mysql -u root -p sikas < mysql_migration_admin_master.sql"
```

Untuk database lama yang sudah memiliki role Admin Master, pilih database yang benar terlebih dahulu lalu jalankan migrasi username satu kali. Jangan jalankan migrasi ini pada database baru yang sudah dibuat dari `mysql_schema.sql`:

```powershell
cmd /c "mysql -u root -p sikas < mysql_migration_admin_username.sql"
```

Buat akun Admin Master pertama dari terminal tepercaya. Akun dapat masuk menggunakan username atau email. Perintah ini meminta username, email pemulihan, nama, ID Himpunan, dan password secara interaktif; password diminta dua kali dan tidak ditampilkan. Gunakan password acak yang unik dan minimal 12 karakter. Akun tidak dibuat otomatis dan tidak memakai password bawaan:

```powershell
python -m flask --app app create-master-admin
```

Admin Master dapat masuk dengan username atau email, membuat akun bendahara, dan mengganti password akun anggota/bendahara. Admin Master tidak dapat melihat atau mengubah data kas, iuran, kategori, maupun akun Admin Master lain. Pendaftaran publik tetap hanya membuat akun anggota. Password yang diganti akan mengakhiri sesi lama akun tersebut.

## Deploy ke Railway

1. Push repository ke GitHub, lalu buat project Railway dari repository tersebut.
2. Tambahkan service **MySQL** dan service aplikasi dari repository. `railpack.json` sudah memilih Gunicorn dan port Railway untuk menjalankan Flask.
3. Pada service aplikasi, tambahkan variable berikut. Ganti `MySQL` pada referensi jika nama service database Anda berbeda:

   ```text
   MYSQL_HOST=${{MySQL.MYSQLHOST}}
   MYSQL_PORT=${{MySQL.MYSQLPORT}}
   MYSQL_USER=${{MySQL.MYSQLUSER}}
   MYSQL_PASSWORD=${{MySQL.MYSQLPASSWORD}}
   MYSQL_DATABASE=${{MySQL.MYSQLDATABASE}}
   FLASK_SECRET_KEY=<nilai acak rahasia>
   COOKIE_SECURE=true
   FLASK_DEBUG=false
   PUBLIC_BASE_URL=https://<domain-aplikasi-railway>
   ```

   Buat nilai secret dengan `python -c "import secrets; print(secrets.token_hex(32))"`. Jangan memasukkan `.env` ke GitHub.
4. Tambahkan **Volume** ke service aplikasi dan gunakan mount path `/data`. Aplikasi otomatis membaca `RAILWAY_VOLUME_MOUNT_PATH` dan menyimpan upload di sana. Jangan menghapus volume jika ingin mempertahankan file bukti.
5. Untuk database baru, impor `mysql_schema.sql` satu kali. Untuk database lama, pilih database aktif yang benar, lalu jalankan `mysql_migration_admin_master.sql` jika role Admin Master belum tersedia dan jalankan `mysql_migration_admin_username.sql` untuk menambahkan kolom username. Setelah deploy, jalankan `railway ssh` pada service aplikasi lalu `python -m flask --app app create-master-admin`; ikuti prompt untuk membuat akun dengan username `admin` dan password unik minimal 12 karakter.
6. Generate domain publik Railway, lalu buka domain tersebut.

Jika sudah memiliki database MySQL SI-KAS, jangan impor ulang schema awal. Cadangkan database; jalankan `mysql_migration_admin_master.sql` hanya jika role Admin Master belum tersedia, lalu jalankan `mysql_migration_admin_username.sql` jika kolom username belum ada. File yang masih tersimpan di komputer lokal tidak otomatis ikut terunggah; pindahkan file dan backup database secara terpisah jika ingin mempertahankan data lama.

### Membuat tabel MySQL di Railway

Schema tidak memilih nama database sendiri agar tabel dibuat pada database yang dipakai oleh koneksi Railway:

1. Pastikan Railway CLI dan MySQL command-line client (`mysql`) sudah tersedia di komputer. Railway CLI dapat dipasang dengan `npm install -g @railway/cli`.
2. Dari PowerShell, pindah ke folder project dan login/link ke project Railway:

   ```powershell
   cd C:\sikas
   railway login
   railway link
   ```

   Pilih workspace, project, dan environment `production` yang berisi service MySQL.
3. Hubungkan ke service MySQL:

   ```powershell
   railway connect MySQL
   ```

   Ganti `MySQL` dengan nama service database jika berbeda. Perintah ini memerlukan MySQL client lokal.
4. Di prompt MySQL, pastikan database aktif:

   ```sql
   SELECT DATABASE();
   ```

   Jika hasilnya `NULL`, pilih nama database yang tercantum pada variable `MYSQLDATABASE` di service MySQL:

   ```sql
   USE nama_database_railway;
   ```

5. Jalankan schema dan pastikan tabel sudah dibuat:

   ```sql
   source C:/sikas/mysql_schema.sql;
   SHOW TABLES;
   ```

   Pastikan `profiles`, `categories`, `transactions`, `iuran`, dan `audit_logs` muncul. Schema juga membuat kategori awal. Tidak perlu menjalankan migration admin master pada database baru.

Untuk database lama, gunakan `source C:/sikas/mysql_migration_admin_master.sql;` jika role Admin Master belum tersedia, kemudian `source C:/sikas/mysql_migration_admin_username.sql;`. Pastikan database yang benar sudah dipilih dengan `USE nama_database;` sebelum menjalankan migrasi.

## Konfigurasi dan operasi

- Atur `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, dan `MYSQL_DATABASE` di `.env`.
- Reset password memerlukan konfigurasi SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, dan `SMTP_FROM`). Tautan berlaku 30 menit. Tanpa SMTP, fitur tersebut memberi pesan konfigurasi yang jelas.
- Atur `PUBLIC_BASE_URL` ke alamat utama website agar tautan reset password mengarah ke domain yang benar.
- Admin Master awal dibuat melalui CLI di atas. Jangan membagikan akses terminal atau kredensial database kepada pengguna lain.
- Bukti pembayaran disimpan di folder `uploads/` secara lokal atau di Railway Volume saat deploy, dibatasi 5 MB, dan hanya dapat diakses melalui endpoint yang memeriksa sesi dan pemilik file. Folder ini tidak boleh dipublikasikan sebagai folder statis.
- Data dashboard diperbarui otomatis setiap 15 detik selama sesi aktif.
- Untuk produksi, gunakan HTTPS, set `COOKIE_SECURE=true`, gunakan secret yang kuat dan stabil, serta jalankan Flask di balik server aplikasi WSGI. Jangan aktifkan `FLASK_DEBUG`.
- `mysql_schema.sql` membuat tabel kosong dan kategori awal. Data yang sebelumnya tersimpan di Supabase tidak disalin otomatis; migrasi data harus dilakukan terpisah sebelum menghapus proyek lama.
