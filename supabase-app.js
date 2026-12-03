(function () {
    "use strict";

    const statusElement = document.getElementById("supabase-status");
    const originalInitAppWithUser = window.initAppWithUser;
    let client = null;
    let isRecoveringPassword = window.location.hash.includes("type=recovery");

    function showStatus(message, isError) {
        statusElement.textContent = message;
        statusElement.classList.remove("hidden", "border-rose-200", "bg-rose-50", "text-rose-700", "border-emerald-200", "bg-emerald-50", "text-emerald-700");
        statusElement.classList.add(
            isError ? "border-rose-200" : "border-emerald-200",
            isError ? "bg-rose-50" : "bg-emerald-50",
            isError ? "text-rose-700" : "text-emerald-700"
        );
    }

    function clearStatus() {
        statusElement.textContent = "";
        statusElement.classList.add("hidden");
    }

    function errorMessage(error) {
        return error && error.message ? error.message : "Terjadi kesalahan yang tidak diketahui.";
    }

    function requireSupabase() {
        if (!client) {
            throw new Error("Supabase belum siap. Periksa URL dan anon key pada config.js.");
        }
        return client;
    }

    function roleTitle(role) {
        return role === "bendahara" ? "Bendahara Utama (HIMASTA)" : "Anggota Himasta";
    }

    function toCurrentUser(profile, authUser) {
        const name = profile.full_name || authUser.email || profile.id_himpunan;
        return {
            id: profile.id,
            email: authUser.email,
            name: name,
            id_himpunan: profile.id_himpunan,
            role: profile.role,
            roleTitle: roleTitle(profile.role),
            avatar: name.substring(0, 2).toUpperCase()
        };
    }

    async function loadProfile(authUser) {
        const { data, error } = await requireSupabase()
            .from("profiles")
            .select("id, id_himpunan, full_name, role")
            .eq("id", authUser.id)
            .single();

        if (error) {
            throw new Error("Profil akun tidak ditemukan. Pastikan skema Supabase sudah dipasang. " + error.message);
        }
        return toCurrentUser(data, authUser);
    }

    async function loadSupabaseData() {
        const supabase = requireSupabase();
        const [categoryResult, transactionResult, iuranResult] = await Promise.all([
            supabase.from("categories").select("*").order("name"),
            supabase.from("transactions").select("*").order("date", { ascending: false }),
            supabase.from("iuran").select("*").order("paid_at", { ascending: false })
        ]);
        const results = [categoryResult, transactionResult, iuranResult];
        const failed = results.find(function (result) { return result.error; });
        if (failed) {
            throw failed.error;
        }

        categories = categoryResult.data.map(function (row) {
            return { id: row.id, nama: row.name, jenis: row.type };
        });
        const categoryNames = new Map(categories.map(function (category) {
            return [String(category.id), category.nama];
        }));
        transactions = transactionResult.data.map(function (row) {
            return {
                id: row.id,
                tanggal: row.date,
                jenis: row.type,
                kategori: categoryNames.get(String(row.category_id)) || "Kategori dihapus",
                nominal: Number(row.amount),
                keterangan: row.description,
                pencatat: row.recorder_name,
                status: "Approved",
                bukti_url: row.proof_url
            };
        });
        iuranList = iuranResult.data.map(function (row) {
            return {
                id: row.id,
                nama: row.full_name,
                id_himpunan: row.id_himpunan,
                periode: row.period,
                nominal: Number(row.amount),
                tgl: row.paid_at,
                catatan: row.note || "",
                status: row.status,
                bukti_url: row.proof_url
            };
        });

        if (currentUser.role === "bendahara") {
            const { data, error } = await supabase.from("audit_logs").select("*").order("created_at", { ascending: false });
            if (error) throw error;
            auditLogs = data.map(function (row) {
                return {
                    waktu: new Date(row.created_at).toLocaleString("id-ID"),
                    pengubah: row.editor_name,
                    id_trx: row.transaction_id,
                    aksi: row.action,
                    nilai_lama: Number(row.old_amount || 0),
                    nilai_baru: Number(row.new_amount || 0),
                    catatan: row.notes || ""
                };
            });
        } else {
            auditLogs = [];
        }
    }

    async function openUserSession(authUser) {
        try {
            currentUser = await loadProfile(authUser);
            await loadSupabaseData();
            clearStatus();
            originalInitAppWithUser();
        } catch (error) {
            currentUser = null;
            throw error;
        }
    }

    async function handleManualLogin(event) {
        event.preventDefault();
        clearStatus();
        try {
            const { data, error } = await requireSupabase().auth.signInWithPassword({
                email: document.getElementById("login-username").value.trim(),
                password: document.getElementById("login-password").value
            });
            if (error) throw error;
            await openUserSession(data.user);
        } catch (error) {
            showStatus("Gagal masuk: " + errorMessage(error), true);
        }
    }

    async function handleRegister(event) {
        event.preventDefault();
        clearStatus();
        const requestedRole = document.getElementById("reg-role").value;
        let data;
        try {
            const result = await requireSupabase().auth.signUp({
                email: document.getElementById("reg-email").value.trim(),
                password: document.getElementById("reg-pass").value,
                options: {
                    data: {
                        full_name: document.getElementById("reg-name").value.trim(),
                        id_himpunan: document.getElementById("reg-idhimpunan").value.trim(),
                        requested_role: requestedRole
                    }
                }
            });
            if (result.error) throw result.error;
            data = result.data;
        } catch (error) {
            showStatus("Pendaftaran gagal: " + errorMessage(error), true);
            return;
        }

        document.getElementById("form-register").reset();
        switchAuthTab("login");

        let signOutWarning = "";
        if (data.session) {
            try {
                const { error } = await requireSupabase().auth.signOut();
                if (error) throw error;
            } catch (error) {
                signOutWarning = "Akun berhasil dibuat, tetapi sesi belum dapat ditutup. Silakan keluar dari sesi sebelum login.";
            }
        }

        alert("Akun berhasil dibuat, lanjutkan login.");
        if (signOutWarning) {
            showStatus(signOutWarning, true);
        } else if (!data.session) {
            showStatus(
                requestedRole === "bendahara"
                    ? "Periksa email untuk konfirmasi akun. Permintaan akses bendahara menunggu persetujuan administrator."
                    : "Periksa email untuk konfirmasi akun sebelum login.",
                false
            );
        } else if (requestedRole === "bendahara") {
            showStatus("Permintaan akses bendahara menunggu persetujuan administrator.", false);
        }
    }

    async function handleForgot(event) {
        event.preventDefault();
        clearStatus();
        try {
            const { error } = await requireSupabase().auth.resetPasswordForEmail(
                document.getElementById("forgot-email").value.trim(),
                { redirectTo: window.location.origin }
            );
            if (error) throw error;
            showStatus("Jika email terdaftar, tautan reset password akan dikirim ke email tersebut.", false);
        } catch (error) {
            showStatus("Permintaan reset password gagal: " + errorMessage(error), true);
        }
    }

    async function handlePasswordRecovery(event) {
        event.preventDefault();
        try {
            const { error } = await requireSupabase().auth.updateUser({
                password: document.getElementById("recovery-pass").value
            });
            if (error) throw error;
            await requireSupabase().auth.signOut();
            document.getElementById("form-password-recovery").classList.add("hidden");
            document.getElementById("form-password-recovery").reset();
            switchAuthTab("login");
            showStatus("Password berhasil diperbarui. Silakan masuk dengan password baru.", false);
        } catch (error) {
            showStatus("Gagal memperbarui password: " + errorMessage(error), true);
        }
    }

    async function handleLogout() {
        try {
            const { error } = await requireSupabase().auth.signOut();
            if (error) throw error;
            currentUser = null;
            document.getElementById("main-app").classList.add("hidden");
            document.getElementById("login-screen").classList.remove("hidden");
            document.getElementById("form-login").reset();
            switchAuthTab("login");
            clearStatus();
        } catch (error) {
            showStatus("Gagal keluar: " + errorMessage(error), true);
        }
    }

    async function refreshAppData() {
        await loadSupabaseData();
        originalInitAppWithUser();
    }

    async function handleSaveIuranAnggota(event) {
        event.preventDefault();
        try {
            const { error } = await requireSupabase().from("iuran").insert({
                user_id: currentUser.id,
                id_himpunan: currentUser.id_himpunan,
                full_name: currentUser.name,
                period: document.getElementById("iuran-periode").value,
                amount: Number(document.getElementById("iuran-nominal").value),
                paid_at: document.getElementById("iuran-tanggal").value,
                note: document.getElementById("iuran-catatan").value.trim() || null
            });
            if (error) throw error;
            await refreshAppData();
            closeModalBayarIuran();
            document.getElementById("form-bayar-iuran").reset();
            showStatus("Pembayaran iuran berhasil dikirim dan menunggu verifikasi bendahara.", false);
        } catch (error) {
            showStatus("Gagal mengirim pembayaran: " + errorMessage(error), true);
        }
    }

    async function reviewIuran(id, status) {
        try {
            const { error } = await requireSupabase().rpc("review_iuran", {
                p_iuran_id: id,
                p_status: status
            });
            if (error) throw error;
            await refreshAppData();
            clearStatus();
        } catch (error) {
            showStatus("Gagal memperbarui status iuran: " + errorMessage(error), true);
        }
    }

    async function approveIuran(id) {
        await reviewIuran(id, "Approved");
    }

    async function rejectIuran(id) {
        await reviewIuran(id, "Rejected");
    }

    async function handleSaveTransaksi(event) {
        event.preventDefault();
        const editId = document.getElementById("edit-transaksi-id").value || null;
        const categoryId = Number(document.getElementById("id_kategori").value);
        const amount = Number(document.getElementById("nominal").value);
        if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(categoryId)) {
            showStatus("Pilih kategori dan masukkan nominal lebih besar dari 0.", true);
            return;
        }

        try {
            const { error } = await requireSupabase().rpc("save_transaction", {
                p_id: editId,
                p_date: document.getElementById("tanggal").value,
                p_type: document.getElementById("jenis").value,
                p_category_id: categoryId,
                p_amount: amount,
                p_description: document.getElementById("keterangan").value.trim()
            });
            if (error) throw error;
            await refreshAppData();
            closeModalTransaksi();
            document.getElementById("form-add-transaksi").reset();
            clearStatus();
        } catch (error) {
            showStatus("Gagal menyimpan transaksi: " + errorMessage(error), true);
        }
    }

    async function handleSaveKategori(event) {
        event.preventDefault();
        try {
            const { error } = await requireSupabase().from("categories").insert({
                name: document.getElementById("kat-nama").value.trim(),
                type: document.getElementById("kat-jenis").value
            });
            if (error) throw error;
            await refreshAppData();
            closeModalTambahKategori();
            document.getElementById("form-tambah-kategori").reset();
            clearStatus();
        } catch (error) {
            showStatus("Gagal menyimpan kategori: " + errorMessage(error), true);
        }
    }

    function start() {
        const config = window.SIKAS_SUPABASE_CONFIG;
        const validConfig = config && typeof config.url === "string" && typeof config.anonKey === "string"
            && config.url.startsWith("https://") && config.anonKey.length > 20;

        if (!validConfig) {
            showStatus("Supabase belum dikonfigurasi. Isi URL dan anon key di config.js, lalu jalankan proyek melalui server lokal.", true);
            return;
        }
        if (!window.supabase || typeof window.supabase.createClient !== "function") {
            showStatus("Library Supabase tidak dapat dimuat. Periksa koneksi internet atau CDN.", true);
            return;
        }

        try {
            client = window.supabase.createClient(config.url, config.anonKey);
        } catch (error) {
            showStatus("Konfigurasi Supabase tidak valid: " + errorMessage(error), true);
            return;
        }

        client.auth.onAuthStateChange(function (event) {
            if (event === "PASSWORD_RECOVERY") {
                isRecoveringPassword = true;
                document.getElementById("main-app").classList.add("hidden");
                document.getElementById("login-screen").classList.remove("hidden");
                document.getElementById("form-login").classList.add("hidden");
                document.getElementById("form-register").classList.add("hidden");
                document.getElementById("form-forgot").classList.add("hidden");
                document.getElementById("form-password-recovery").classList.remove("hidden");
                showStatus("Tautan reset valid. Masukkan password baru Anda.", false);
            } else if (event === "SIGNED_OUT" && currentUser) {
                currentUser = null;
                document.getElementById("main-app").classList.add("hidden");
                document.getElementById("login-screen").classList.remove("hidden");
                switchAuthTab("login");
            }
        });

        client.auth.getSession().then(async function (result) {
            if (result.error) throw result.error;
            if (result.data.session && !isRecoveringPassword) {
                await openUserSession(result.data.session.user);
            }
        }).catch(function (error) {
            showStatus("Gagal memulihkan sesi: " + errorMessage(error), true);
        });
    }

    window.handleManualLogin = handleManualLogin;
    window.handleRegister = handleRegister;
    window.handleForgot = handleForgot;
    window.handlePasswordRecovery = handlePasswordRecovery;
    window.handleLogout = handleLogout;
    window.handleSaveIuranAnggota = handleSaveIuranAnggota;
    window.approveIuran = approveIuran;
    window.rejectIuran = rejectIuran;
    window.handleSaveTransaksi = handleSaveTransaksi;
    window.handleSaveKategori = handleSaveKategori;
    window.quickLogin = function () {
        showStatus("Login demo dinonaktifkan. Gunakan akun Supabase yang terdaftar.", true);
    };

    window.addEventListener("load", start);
})();
