USE sikas;

ALTER TABLE profiles
    MODIFY COLUMN role ENUM('anggota', 'bendahara', 'admin_master')
    NOT NULL DEFAULT 'anggota',
    ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 0;
