CREATE DATABASE IF NOT EXISTS sikas
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE sikas;

CREATE TABLE IF NOT EXISTS profiles (
    id CHAR(36) NOT NULL PRIMARY KEY,
    email VARCHAR(254) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    id_himpunan VARCHAR(30) NOT NULL UNIQUE,
    full_name VARCHAR(150) NOT NULL,
    role ENUM('anggota', 'bendahara', 'admin_master') NOT NULL DEFAULT 'anggota',
    session_version INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS categories (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    type ENUM('Pemasukan', 'Pengeluaran') NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_categories_name_type (name, type)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS transactions (
    id VARCHAR(32) NOT NULL PRIMARY KEY,
    date DATE NOT NULL,
    type ENUM('Pemasukan', 'Pengeluaran') NOT NULL,
    category_id BIGINT UNSIGNED NOT NULL,
    amount DECIMAL(14, 2) NOT NULL,
    description VARCHAR(500) NOT NULL,
    recorder_name VARCHAR(150) NOT NULL,
    created_by CHAR(36) NOT NULL,
    proof_url VARCHAR(100) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_transactions_date (date),
    CONSTRAINT fk_transactions_category
        FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT,
    CONSTRAINT fk_transactions_creator
        FOREIGN KEY (created_by) REFERENCES profiles (id) ON DELETE RESTRICT,
    CONSTRAINT chk_transactions_amount CHECK (amount > 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS iuran (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    id_himpunan VARCHAR(30) NOT NULL,
    full_name VARCHAR(150) NOT NULL,
    period VARCHAR(80) NOT NULL,
    amount DECIMAL(14, 2) NOT NULL,
    paid_at DATE NOT NULL,
    note VARCHAR(500) NULL,
    proof_url VARCHAR(100) NULL,
    status ENUM('Pending', 'Approved', 'Rejected') NOT NULL DEFAULT 'Pending',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_iuran_user_paid_at (user_id, paid_at),
    CONSTRAINT fk_iuran_user
        FOREIGN KEY (user_id) REFERENCES profiles (id) ON DELETE RESTRICT,
    CONSTRAINT chk_iuran_amount CHECK (amount > 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    transaction_id VARCHAR(32) NOT NULL,
    editor_name VARCHAR(150) NOT NULL,
    action ENUM('INSERT', 'UPDATE') NOT NULL,
    old_amount DECIMAL(14, 2) NULL,
    new_amount DECIMAL(14, 2) NOT NULL,
    notes VARCHAR(500) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_audit_logs_created_at (created_at),
    CONSTRAINT fk_audit_transaction
        FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

INSERT IGNORE INTO categories (name, type) VALUES
    ('Iuran Anggota Wajib', 'Pemasukan'),
    ('Sponsor / Donatur', 'Pemasukan'),
    ('Dana Hibah Fakultas', 'Pemasukan'),
    ('Konsumsi Acara & Rapat', 'Pengeluaran'),
    ('Perlengkapan & ATK', 'Pengeluaran'),
    ('Publikasi & Dekorasi', 'Pengeluaran');
