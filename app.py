import os
import re
import secrets
import smtplib
import uuid
from contextlib import contextmanager
from datetime import date
from decimal import Decimal, InvalidOperation
from email.message import EmailMessage
from functools import wraps
from getpass import getpass
from pathlib import Path

import click
import pymysql
from dotenv import load_dotenv
from flask import Flask, abort, jsonify, request, send_file, send_from_directory, session
from werkzeug.exceptions import HTTPException
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

upload_folder = (
    os.getenv("UPLOAD_FOLDER")
    or os.getenv("RAILWAY_VOLUME_MOUNT_PATH")
    or ROOT / "uploads"
)

app = Flask(__name__, static_folder=None)
app.config.update(
    SECRET_KEY=os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32),
    MAX_CONTENT_LENGTH=5 * 1024 * 1024 + 64 * 1024,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("COOKIE_SECURE", "false").lower() == "true",
    UPLOAD_FOLDER=Path(upload_folder).resolve(),
)
if not os.getenv("FLASK_SECRET_KEY"):
    app.logger.warning("FLASK_SECRET_KEY belum diatur; sesi akan berakhir saat server dimulai ulang.")

ALLOWED_PROOFS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
}


class ApiError(Exception):
    def __init__(self, message, status_code=400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@contextmanager
def database():
    connection = pymysql.connect(
        host=os.getenv("MYSQL_HOST", "127.0.0.1"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", ""),
        database=os.getenv("MYSQL_DATABASE", "sikas"),
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        autocommit=False,
        connect_timeout=5,
    )
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ApiError("Permintaan JSON tidak valid.")
    return body


def required_text(value, label, maximum=255):
    if not isinstance(value, str):
        raise ApiError(f"{label} wajib diisi.")
    value = value.strip()
    if not value or len(value) > maximum:
        raise ApiError(f"{label} wajib diisi dan maksimal {maximum} karakter.")
    return value


def positive_amount(value):
    try:
        amount = Decimal(str(value)).quantize(Decimal("0.01"))
    except (InvalidOperation, TypeError, ValueError):
        raise ApiError("Nominal tidak valid.")
    if not amount.is_finite() or amount <= 0 or amount >= Decimal("1000000000000"):
        raise ApiError("Nominal harus lebih besar dari 0 dan tidak melebihi batas.")
    return amount


def valid_date(value, label):
    try:
        return date.fromisoformat(required_text(value, label, 10))
    except ValueError:
        raise ApiError(f"{label} tidak valid.")


def role_for(user_id, session_version):
    if not user_id:
        raise ApiError("Silakan masuk terlebih dahulu.", 401)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """SELECT id, email, id_himpunan, full_name, role, session_version
                   FROM profiles WHERE id = %s""",
                (user_id,),
            )
            user = cursor.fetchone()
    if not user:
        session.clear()
        raise ApiError("Akun tidak ditemukan. Silakan masuk kembali.", 401)
    if session_version is None or session_version != user["session_version"]:
        session.clear()
        raise ApiError("Sesi berakhir karena password akun berubah. Silakan masuk kembali.", 401)
    return user


def login_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        user = role_for(session.get("user_id"), session.get("session_version"))
        return handler(user, *args, **kwargs)

    return wrapped


def bendahara_required(handler):
    @wraps(handler)
    @login_required
    def wrapped(user, *args, **kwargs):
        if user["role"] != "bendahara":
            raise ApiError("Aksi ini hanya dapat dilakukan bendahara.", 403)
        return handler(user, *args, **kwargs)

    return wrapped


def admin_master_required(handler):
    @wraps(handler)
    @login_required
    def wrapped(user, *args, **kwargs):
        if user["role"] != "admin_master":
            raise ApiError("Aksi ini hanya dapat dilakukan admin master.", 403)
        return handler(user, *args, **kwargs)

    return wrapped


def user_payload(user):
    role_titles = {
        "anggota": "Anggota Himasta",
        "bendahara": "Bendahara Utama (HIMASTA)",
        "admin_master": "Admin Master",
    }
    return {
        "id": user["id"],
        "email": user["email"],
        "name": user["full_name"],
        "id_himpunan": user["id_himpunan"],
        "role": user["role"],
        "roleTitle": role_titles[user["role"]],
        "avatar": user["full_name"][:2].upper(),
    }


def validate_owned_proof(user, proof_path):
    if proof_path is None:
        return None
    proof_path = required_text(proof_path, "Bukti", 100)
    if not proof_path.startswith(user["id"] + "/") or ".." in Path(proof_path).parts:
        raise ApiError("Bukti tidak valid atau bukan milik akun ini.", 403)
    if not proof_file_path(proof_path).is_file():
        raise ApiError("File bukti tidak ditemukan.")
    return proof_path


def proof_file_path(proof_path):
    base = app.config["UPLOAD_FOLDER"]
    target = (base / proof_path).resolve()
    if base not in target.parents:
        abort(404)
    return target


def log_record(cursor, transaction_id, editor, action, old_amount, new_amount, notes):
    cursor.execute(
        """INSERT INTO audit_logs
           (transaction_id, editor_name, action, old_amount, new_amount, notes)
           VALUES (%s, %s, %s, %s, %s, %s)""",
        (transaction_id, editor, action, old_amount, new_amount, notes),
    )


@app.before_request
def protect_state_changes():
    session.setdefault("csrf_token", secrets.token_urlsafe(32))
    if request.path.startswith("/api/") and request.method not in {"GET", "HEAD", "OPTIONS"}:
        supplied = request.headers.get("X-CSRF-Token", "")
        expected = session.get("csrf_token", "")
        if not supplied or not secrets.compare_digest(supplied, expected):
            raise ApiError("Token keamanan tidak valid. Muat ulang halaman dan coba lagi.", 400)


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/app.js")
def frontend_script():
    return send_from_directory(ROOT, "app.js")


@app.errorhandler(ApiError)
def handle_api_error(error):
    return jsonify(error=error.message), error.status_code


@app.errorhandler(pymysql.err.IntegrityError)
def handle_integrity_error(error):
    app.logger.info("Konflik integritas database: %s", error)
    return jsonify(error="Data bentrok dengan data yang sudah tersimpan atau masih digunakan."), 409


@app.errorhandler(pymysql.err.OperationalError)
def handle_database_connection_error(error):
    app.logger.exception("Database MySQL tidak dapat diakses.")
    return jsonify(error="Database MySQL tidak dapat diakses. Periksa konfigurasi dan layanan MySQL."), 503


@app.errorhandler(HTTPException)
def handle_http_error(error):
    if request.path.startswith("/api/"):
        return jsonify(error=error.description), error.code
    return error


@app.errorhandler(Exception)
def handle_unexpected_error(error):
    app.logger.exception("Permintaan gagal.")
    if request.path.startswith("/api/"):
        return jsonify(error="Terjadi kesalahan pada server."), 500
    return "Terjadi kesalahan pada server.", 500


@app.cli.command("create-master-admin")
def create_master_admin():
    """Create the first admin master account from a trusted local terminal."""
    username = click.prompt("Username admin master", default="admin").strip().lower()
    email = click.prompt("Email admin master").strip().lower()
    full_name = click.prompt("Nama lengkap admin master").strip()
    member_id = click.prompt("ID Himpunan (format HIM-1234-567)").strip()
    password = getpass("Password admin master (minimal 12 karakter): ")
    password_confirmation = getpass("Ulangi password admin master: ")
    if not re.fullmatch(r"[a-z0-9_]{3,32}", username):
        raise click.ClickException("Username hanya boleh berisi huruf kecil, angka, dan garis bawah (3-32 karakter).")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise click.ClickException("Format email tidak valid.")
    if not full_name or len(full_name) > 150:
        raise click.ClickException("Nama wajib diisi dan maksimal 150 karakter.")
    if not re.fullmatch(r"HIM-\d{4}-\d{3}", member_id):
        raise click.ClickException("ID Himpunan harus berformat HIM-1234-567.")
    if len(password) < 12:
        raise click.ClickException("Password admin master minimal 12 karakter.")
    if password != password_confirmation:
        raise click.ClickException("Konfirmasi password tidak cocok.")

    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT GET_LOCK('sikas:create-master-admin', 5) AS acquired")
            lock_result = cursor.fetchone()
            if not lock_result or lock_result["acquired"] != 1:
                raise click.ClickException("Gagal mengunci proses pembuatan admin master. Coba lagi.")
            try:
                cursor.execute("SELECT id FROM profiles WHERE role = 'admin_master' LIMIT 1")
                if cursor.fetchone():
                    raise click.ClickException("Admin master sudah tersedia.")
                cursor.execute(
                    "SELECT id FROM profiles WHERE username = %s OR email = %s LIMIT 1",
                    (username, email),
                )
                if cursor.fetchone():
                    raise click.ClickException("Username atau email sudah digunakan akun lain.")
                cursor.execute(
                    """INSERT INTO profiles
                       (id, username, email, password_hash, id_himpunan, full_name, role)
                       VALUES (%s, %s, %s, %s, %s, %s, 'admin_master')""",
                    (
                        str(uuid.uuid4()),
                        username,
                        email,
                        generate_password_hash(password),
                        member_id,
                        full_name,
                    ),
                )
            finally:
                cursor.execute("SELECT RELEASE_LOCK('sikas:create-master-admin')")
    click.echo("Akun admin master berhasil dibuat.")


@app.get("/api/auth/session")
def auth_session():
    user = role_for(session["user_id"], session.get("session_version")) if session.get("user_id") else None
    return jsonify(user=user_payload(user) if user else None, csrf_token=session["csrf_token"])


@app.post("/api/auth/register")
def register():
    body = json_body()
    name = required_text(body.get("full_name"), "Nama lengkap", 150)
    email = required_text(body.get("email"), "Email", 254).lower()
    password = body.get("password")
    member_id = required_text(body.get("id_himpunan"), "ID Himpunan", 30)
    requested_role = body.get("role", "anggota")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ApiError("Format email tidak valid.")
    if not isinstance(password, str) or len(password) < 8:
        raise ApiError("Password minimal 8 karakter.")
    if not re.fullmatch(r"HIM-\d{4}-\d{3}", member_id):
        raise ApiError("ID Himpunan harus berformat HIM-1234-567.")
    if requested_role != "anggota":
        raise ApiError("Pendaftaran publik hanya untuk anggota. Hubungi admin master untuk akun bendahara.", 403)

    user_id = str(uuid.uuid4())
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """INSERT INTO profiles
                   (id, email, password_hash, id_himpunan, full_name, role)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (user_id, email, generate_password_hash(password), member_id, name, "anggota"),
            )
    return jsonify(message="Akun berhasil dibuat. Silakan masuk dengan email dan password."), 201


@app.post("/api/auth/login")
def login():
    body = json_body()
    identifier = required_text(
        body.get("identifier", body.get("email")), "Email atau username", 254
    ).lower()
    password = body.get("password")
    if not isinstance(password, str):
        raise ApiError("Email/username atau password salah.", 401)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT * FROM profiles WHERE email = %s OR username = %s LIMIT 1",
                (identifier, identifier),
            )
            user = cursor.fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        raise ApiError("Email/username atau password salah.", 401)
    session.clear()
    session["user_id"] = user["id"]
    session["session_version"] = user["session_version"]
    session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify(user=user_payload(user), csrf_token=session["csrf_token"])


@app.post("/api/auth/logout")
def logout():
    session.clear()
    session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify(message="Anda telah keluar.")


@app.post("/api/auth/forgot-password")
def forgot_password():
    body = json_body()
    email = required_text(body.get("email"), "Email", 254).lower()
    smtp_host = os.getenv("SMTP_HOST")
    sender = os.getenv("SMTP_FROM")
    if not smtp_host or not sender:
        raise ApiError("Fitur reset password belum aktif. Atur SMTP_HOST dan SMTP_FROM di file .env.", 503)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT id FROM profiles WHERE email = %s", (email,))
            user = cursor.fetchone()

    if user:
        token = URLSafeTimedSerializer(app.config["SECRET_KEY"]).dumps(email, salt="sikas-password-reset")
        public_base_url = os.getenv("PUBLIC_BASE_URL", request.url_root).rstrip("/")
        reset_url = f"{public_base_url}/?reset={token}"
        message = EmailMessage()
        message["Subject"] = "Atur ulang password SI-KAS HIMASTA"
        message["From"] = sender
        message["To"] = email
        message.set_content(
            "Gunakan tautan berikut dalam 30 menit untuk mengatur ulang password:\n\n"
            f"{reset_url}\n\nJika Anda tidak meminta reset, abaikan email ini."
        )
        try:
            with smtplib.SMTP(smtp_host, int(os.getenv("SMTP_PORT", "587")), timeout=10) as smtp:
                smtp.starttls()
                smtp.login(os.getenv("SMTP_USER", ""), os.getenv("SMTP_PASSWORD", ""))
                smtp.send_message(message)
        except (smtplib.SMTPException, OSError) as error:
            app.logger.exception("Email reset password gagal dikirim.")
            raise ApiError("Email reset tidak dapat dikirim. Periksa konfigurasi SMTP.", 503) from error
    return jsonify(message="Jika email terdaftar, tautan reset password akan dikirim.")


@app.post("/api/auth/reset-password")
def reset_password():
    body = json_body()
    token = required_text(body.get("token"), "Token reset", 2048)
    password = body.get("password")
    if not isinstance(password, str) or len(password) < 8:
        raise ApiError("Password minimal 8 karakter.")
    try:
        email = URLSafeTimedSerializer(app.config["SECRET_KEY"]).loads(
            token, salt="sikas-password-reset", max_age=1800
        )
    except (BadSignature, SignatureExpired):
        raise ApiError("Tautan reset tidak valid atau sudah kedaluwarsa.", 400)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """UPDATE profiles SET password_hash = %s, session_version = session_version + 1
                   WHERE email = %s""",
                (generate_password_hash(password), email),
            )
            if cursor.rowcount != 1:
                raise ApiError("Akun tidak ditemukan.", 404)
    session.clear()
    session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify(message="Password berhasil diperbarui. Silakan masuk.")


@app.get("/api/data")
@login_required
def load_data(user):
    if user["role"] == "admin_master":
        raise ApiError("Admin master tidak memiliki akses ke data operasional.", 403)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """SELECT c.id, c.name, c.type FROM categories c
                   ORDER BY c.name"""
            )
            categories = [
                {"id": row["id"], "nama": row["name"], "jenis": row["type"]}
                for row in cursor.fetchall()
            ]
            cursor.execute(
                """SELECT t.id, t.date, t.type, t.category_id, c.name AS category_name,
                          t.amount, t.description, t.recorder_name, t.proof_url
                   FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
                   ORDER BY t.date DESC, t.created_at DESC"""
            )
            transactions = [
                {
                    "id": row["id"],
                    "tanggal": row["date"].isoformat(),
                    "jenis": row["type"],
                    "kategori": row["category_name"] or "Kategori dihapus",
                    "category_id": row["category_id"],
                    "nominal": float(row["amount"]),
                    "keterangan": row["description"],
                    "pencatat": row["recorder_name"],
                    "status": "Approved",
                    "bukti_url": row["proof_url"],
                }
                for row in cursor.fetchall()
            ]
            if user["role"] == "bendahara":
                cursor.execute(
                    """SELECT i.id, i.user_id, i.full_name, i.id_himpunan, i.period,
                              i.amount, i.paid_at, i.created_at, i.note, i.status,
                              i.proof_url
                       FROM iuran i ORDER BY i.paid_at DESC, i.created_at DESC"""
                )
            else:
                cursor.execute(
                    """SELECT i.id, i.user_id, i.full_name, i.id_himpunan, i.period,
                              i.amount, i.paid_at, i.created_at, i.note, i.status,
                              i.proof_url
                       FROM iuran i WHERE i.user_id = %s
                       ORDER BY i.paid_at DESC, i.created_at DESC""",
                    (user["id"],),
                )
            iuran = [
                {
                    "id": row["id"],
                    "user_id": row["user_id"],
                    "nama": row["full_name"],
                    "id_himpunan": row["id_himpunan"],
                    "periode": row["period"],
                    "nominal": float(row["amount"]),
                    "tgl": row["paid_at"].isoformat(),
                    "dibuat_pada": row["created_at"].isoformat(),
                    "catatan": row["note"] or "",
                    "status": row["status"],
                    "bukti_url": row["proof_url"],
                }
                for row in cursor.fetchall()
            ]
            if user["role"] == "bendahara":
                cursor.execute(
                    """SELECT id, id_himpunan, full_name, role FROM profiles
                       ORDER BY full_name"""
                )
                members = [
                    {
                        "id": row["id"],
                        "id_himpunan": row["id_himpunan"],
                        "nama": row["full_name"],
                        "role": row["role"],
                    }
                    for row in cursor.fetchall()
                ]
                cursor.execute(
                    """SELECT created_at, editor_name, transaction_id, action,
                              old_amount, new_amount, notes
                       FROM audit_logs ORDER BY created_at DESC"""
                )
                audit = [
                    {
                        "waktu": row["created_at"].strftime("%d/%m/%Y, %H:%M:%S"),
                        "pengubah": row["editor_name"],
                        "id_trx": row["transaction_id"],
                        "aksi": row["action"],
                        "nilai_lama": float(row["old_amount"] or 0),
                        "nilai_baru": float(row["new_amount"] or 0),
                        "catatan": row["notes"] or "",
                    }
                    for row in cursor.fetchall()
                ]
            else:
                members = []
                audit = []
    return jsonify(
        categories=categories,
        transactions=transactions,
        iuran=iuran,
        members=members,
        audit=audit,
    )


@app.get("/api/master/users")
@admin_master_required
def master_users(user):
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """SELECT id, email, id_himpunan, full_name, role
                   FROM profiles
                   WHERE role IN ('anggota', 'bendahara')
                   ORDER BY role, full_name"""
            )
            users = [
                {
                    "id": row["id"],
                    "email": row["email"],
                    "id_himpunan": row["id_himpunan"],
                    "nama": row["full_name"],
                    "role": row["role"],
                }
                for row in cursor.fetchall()
            ]
    return jsonify(users=users)


@app.post("/api/master/bendahara")
@admin_master_required
def create_bendahara(user):
    body = json_body()
    name = required_text(body.get("full_name"), "Nama lengkap", 150)
    email = required_text(body.get("email"), "Email", 254).lower()
    password = body.get("password")
    member_id = required_text(body.get("id_himpunan"), "ID Himpunan", 30)
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ApiError("Format email tidak valid.")
    if not isinstance(password, str) or len(password) < 8:
        raise ApiError("Password minimal 8 karakter.")
    if not re.fullmatch(r"HIM-\d{4}-\d{3}", member_id):
        raise ApiError("ID Himpunan harus berformat HIM-1234-567.")
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """INSERT INTO profiles
                   (id, email, password_hash, id_himpunan, full_name, role)
                   VALUES (%s, %s, %s, %s, %s, 'bendahara')""",
                (
                    str(uuid.uuid4()),
                    email,
                    generate_password_hash(password),
                    member_id,
                    name,
                ),
            )
    return jsonify(message="Akun bendahara berhasil dibuat."), 201


@app.post("/api/master/users/<user_id>/password")
@admin_master_required
def change_user_password(user, user_id):
    body = json_body()
    password = body.get("password")
    if not isinstance(password, str) or len(password) < 8:
        raise ApiError("Password minimal 8 karakter.")
    try:
        target_id = str(uuid.UUID(user_id))
    except (ValueError, AttributeError):
        raise ApiError("Akun yang dipilih tidak valid.")

    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """UPDATE profiles SET password_hash = %s,
                          session_version = session_version + 1
                   WHERE id = %s AND role IN ('anggota', 'bendahara')""",
                (generate_password_hash(password), target_id),
            )
            if cursor.rowcount != 1:
                raise ApiError("Akun anggota/bendahara tidak ditemukan.", 404)
    return jsonify(message="Password berhasil diganti. Sesi akun tersebut telah diakhiri.")


@app.post("/api/proofs")
@login_required
def upload_proof(user):
    if user["role"] == "admin_master":
        raise ApiError("Admin master tidak memiliki akses ke bukti transaksi.", 403)
    uploaded_file = request.files.get("file")
    if not uploaded_file or not uploaded_file.filename:
        raise ApiError("Pilih file bukti terlebih dahulu.")
    extension = ALLOWED_PROOFS.get(uploaded_file.mimetype)
    if not extension:
        raise ApiError("Format bukti harus JPG, PNG, WEBP, atau PDF.")
    if len(uploaded_file.stream.read(5 * 1024 * 1024 + 1)) > 5 * 1024 * 1024:
        raise ApiError("Ukuran file bukti maksimal 5 MB.")
    uploaded_file.stream.seek(0)
    proof_path = f"{user['id']}/{uuid.uuid4().hex}{extension}"
    target = proof_file_path(proof_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    uploaded_file.save(target)
    return jsonify(path=proof_path), 201


@app.get("/api/proofs/<path:proof_path>")
@login_required
def get_proof(user, proof_path):
    if user["role"] == "admin_master":
        abort(404)
    if user["role"] != "bendahara" and not proof_path.startswith(user["id"] + "/"):
        abort(404)
    target = proof_file_path(proof_path)
    if not target.is_file() or target.suffix.lower() not in {".jpg", ".png", ".webp", ".pdf"}:
        abort(404)
    content_types = {
        ".jpg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".pdf": "application/pdf",
    }
    return send_file(target, mimetype=content_types[target.suffix.lower()], as_attachment=False)


@app.delete("/api/proofs/<path:proof_path>")
@login_required
def delete_proof(user, proof_path):
    if user["role"] == "admin_master":
        raise ApiError("Admin master tidak memiliki akses ke bukti transaksi.", 403)
    if not proof_path.startswith(user["id"] + "/"):
        raise ApiError("Bukti bukan milik akun ini.", 403)
    target = proof_file_path(proof_path)
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """SELECT 1 FROM transactions WHERE proof_url = %s
                   UNION ALL
                   SELECT 1 FROM iuran WHERE proof_url = %s
                   LIMIT 1""",
                (proof_path, proof_path),
            )
            if cursor.fetchone():
                raise ApiError("Bukti sudah digunakan oleh data tersimpan dan tidak dapat dihapus.", 409)
    if target.is_file():
        target.unlink()
    return jsonify(message="Bukti sementara dihapus.")


@app.post("/api/iuran")
@login_required
def create_iuran(user):
    if user["role"] != "anggota":
        raise ApiError("Hanya anggota yang dapat mengirim pembayaran iuran.", 403)
    body = json_body()
    period = required_text(body.get("period"), "Periode", 80)
    amount = positive_amount(body.get("amount"))
    paid_at = valid_date(body.get("paid_at"), "Tanggal pembayaran")
    note = body.get("note")
    if note is not None:
        if not isinstance(note, str):
            raise ApiError("Catatan tidak valid.")
        note = required_text(note, "Catatan", 500) if note.strip() else None
    proof_path = validate_owned_proof(user, body.get("proof_url"))
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """INSERT INTO iuran
                   (user_id, id_himpunan, full_name, period, amount, paid_at, note, proof_url)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                (user["id"], user["id_himpunan"], user["full_name"], period, amount, paid_at, note, proof_path),
            )
    return jsonify(message="Pembayaran iuran berhasil dikirim."), 201


@app.post("/api/iuran/<int:iuran_id>/review")
@bendahara_required
def review_iuran(user, iuran_id):
    body = json_body()
    status = body.get("status")
    if not isinstance(status, str) or status not in {"Approved", "Rejected"}:
        raise ApiError("Status iuran tidak valid.")
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT * FROM iuran WHERE id = %s FOR UPDATE", (iuran_id,))
            payment = cursor.fetchone()
            if not payment:
                raise ApiError("Data iuran tidak ditemukan.", 404)
            if payment["status"] != "Pending":
                raise ApiError("Iuran ini sudah pernah diverifikasi.", 409)
            cursor.execute("UPDATE iuran SET status = %s WHERE id = %s", (status, iuran_id))
            if status == "Approved":
                cursor.execute(
                    "SELECT id FROM categories WHERE name = %s AND type = %s",
                    ("Iuran Anggota Wajib", "Pemasukan"),
                )
                category = cursor.fetchone()
                if not category:
                    raise ApiError('Kategori pemasukan "Iuran Anggota Wajib" belum tersedia.', 409)
                transaction_id = f"TRX-{uuid.uuid4().hex[:12].upper()}"
                description = f"Iuran Bulanan {payment['period']} - {payment['full_name']}"
                cursor.execute(
                    """INSERT INTO transactions
                       (id, date, type, category_id, amount, description, recorder_name,
                        created_by, proof_url)
                       VALUES (%s, %s, 'Pemasukan', %s, %s, %s, %s, %s, %s)""",
                    (
                        transaction_id,
                        payment["paid_at"],
                        category["id"],
                        payment["amount"],
                        description,
                        user["full_name"],
                        user["id"],
                        payment["proof_url"],
                    ),
                )
                log_record(
                    cursor,
                    transaction_id,
                    user["full_name"],
                    "INSERT",
                    None,
                    payment["amount"],
                    f"Iuran disetujui: {payment['period']}",
                )
    return jsonify(message="Status iuran berhasil diperbarui.")


@app.post("/api/transactions")
@bendahara_required
def save_transaction(user):
    body = json_body()
    transaction_id = body.get("id")
    if transaction_id is not None:
        transaction_id = required_text(transaction_id, "ID transaksi", 32)
    transaction_date = valid_date(body.get("date"), "Tanggal transaksi")
    transaction_type = body.get("type")
    if not isinstance(transaction_type, str) or transaction_type not in {"Pemasukan", "Pengeluaran"}:
        raise ApiError("Jenis transaksi tidak valid.")
    try:
        category_id = int(body.get("category_id"))
    except (TypeError, ValueError):
        raise ApiError("Pilih kategori transaksi.")
    amount = positive_amount(body.get("amount"))
    description = required_text(body.get("description"), "Keterangan", 500)
    proof_path = validate_owned_proof(user, body.get("proof_url"))

    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT id FROM categories WHERE id = %s AND type = %s",
                (category_id, transaction_type),
            )
            if not cursor.fetchone():
                raise ApiError("Kategori tidak sesuai dengan jenis transaksi.")
            if transaction_id:
                cursor.execute(
                    "SELECT amount, proof_url FROM transactions WHERE id = %s FOR UPDATE",
                    (transaction_id,),
                )
                old_transaction = cursor.fetchone()
                if not old_transaction:
                    raise ApiError("Transaksi tidak ditemukan.", 404)
                proof_path = proof_path or old_transaction["proof_url"]
                cursor.execute(
                    """UPDATE transactions SET date = %s, type = %s, category_id = %s,
                              amount = %s, description = %s, proof_url = %s
                       WHERE id = %s""",
                    (
                        transaction_date,
                        transaction_type,
                        category_id,
                        amount,
                        description,
                        proof_path,
                        transaction_id,
                    ),
                )
                log_record(
                    cursor,
                    transaction_id,
                    user["full_name"],
                    "UPDATE",
                    old_transaction["amount"],
                    amount,
                    "Revisi transaksi",
                )
            else:
                transaction_id = f"TRX-{uuid.uuid4().hex[:12].upper()}"
                cursor.execute(
                    """INSERT INTO transactions
                       (id, date, type, category_id, amount, description, recorder_name,
                        created_by, proof_url)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        transaction_id,
                        transaction_date,
                        transaction_type,
                        category_id,
                        amount,
                        description,
                        user["full_name"],
                        user["id"],
                        proof_path,
                    ),
                )
                log_record(
                    cursor,
                    transaction_id,
                    user["full_name"],
                    "INSERT",
                    None,
                    amount,
                    "Transaksi baru",
                )
    return jsonify(id=transaction_id, message="Transaksi berhasil disimpan.")


@app.post("/api/categories")
@bendahara_required
def create_category(user):
    body = json_body()
    name = required_text(body.get("name"), "Nama kategori", 100)
    category_type = body.get("type")
    if not isinstance(category_type, str) or category_type not in {"Pemasukan", "Pengeluaran"}:
        raise ApiError("Jenis kategori tidak valid.")
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO categories (name, type) VALUES (%s, %s)",
                (name, category_type),
            )
    return jsonify(message="Kategori berhasil ditambahkan."), 201


@app.put("/api/categories/<int:category_id>")
@bendahara_required
def update_category(user, category_id):
    body = json_body()
    name = required_text(body.get("name"), "Nama kategori", 100)
    category_type = body.get("type")
    if not isinstance(category_type, str) or category_type not in {"Pemasukan", "Pengeluaran"}:
        raise ApiError("Jenis kategori tidak valid.")
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT id, type FROM categories WHERE id = %s FOR UPDATE", (category_id,))
            category = cursor.fetchone()
            if not category:
                raise ApiError("Kategori tidak ditemukan.", 404)
            if category["type"] != category_type:
                cursor.execute(
                    "SELECT 1 FROM transactions WHERE category_id = %s LIMIT 1",
                    (category_id,),
                )
                if cursor.fetchone():
                    raise ApiError("Jenis kategori tidak dapat diubah karena sudah digunakan pada transaksi.", 409)
            cursor.execute(
                "UPDATE categories SET name = %s, type = %s WHERE id = %s",
                (name, category_type, category_id),
            )
    return jsonify(message="Kategori berhasil diperbarui.")


@app.delete("/api/categories/<int:category_id>")
@bendahara_required
def delete_category(user, category_id):
    with database() as connection:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM categories WHERE id = %s", (category_id,))
            if cursor.rowcount != 1:
                raise ApiError("Kategori tidak ditemukan.", 404)
    return jsonify(message="Kategori berhasil dihapus.")


if __name__ == "__main__":
    app.run(
        host=os.getenv("FLASK_HOST", "0.0.0.0" if os.getenv("PORT") else "127.0.0.1"),
        port=int(os.getenv("PORT", os.getenv("FLASK_PORT", "5000"))),
        debug=os.getenv("FLASK_DEBUG", "false").lower() == "true",
    )
