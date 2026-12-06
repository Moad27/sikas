(function () {
    "use strict";

    const statusElement = document.getElementById("supabase-status");
    const originalInitAppWithUser = window.initAppWithUser;
    let client = null;
    let realtimeChannel = null;
    let realtimeRefreshTimer = null;
    let proofPreviewRequest = 0;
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

    async function uploadProof(file) {
        if (!file) return null;

        const extensions = {
            "image/jpeg": "jpg",
            "image/png": "png",
            "image/webp": "webp",
            "application/pdf": "pdf"
        };
        const extension = extensions[file.type];
        if (!extension) {
            throw new Error("Format bukti harus JPG, PNG, WEBP, atau PDF.");
        }
        if (file.size > 5 * 1024 * 1024) {
            throw new Error("Ukuran file bukti maksimal 5 MB.");
        }

        const randomId = window.crypto && typeof window.crypto.randomUUID === "function"
            ? window.crypto.randomUUID()
            : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
        const path = currentUser.id + "/" + randomId + "." + extension;
        const { data, error } = await requireSupabase()
            .storage
            .from("sikas-proofs")
            .upload(path, file, { contentType: file.type, upsert: false });

        if (error) {
            if (/bucket not found/i.test(error.message || "")) {
                throw new Error("Bucket bukti 'sikas-proofs' belum tersedia. Jalankan ulang supabase/schema.sql di SQL Editor pada proyek Supabase yang sama dengan URL di config.js.");
            }
            throw error;
        }
        return data.path;
    }

    async function removeUploadedProof(path) {
        if (!path) return null;
        const { error } = await requireSupabase().storage.from("sikas-proofs").remove([path]);
        return error;
    }

    function closeProofPreview() {
        proofPreviewRequest += 1;
        const image = document.getElementById("img-preview");
        const pdf = document.getElementById("pdf-preview");
        image.onload = null;
        image.onerror = null;
        pdf.onload = null;
        image.removeAttribute("src");
        pdf.removeAttribute("src");
        document.getElementById("proof-preview-open").removeAttribute("href");
        document.getElementById("modal-bukti").classList.add("hidden");
    }

    async function openProofPreview(path) {
        const requestId = ++proofPreviewRequest;
        const image = document.getElementById("img-preview");
        const pdf = document.getElementById("pdf-preview");
        const message = document.getElementById("proof-preview-message");
        const openLink = document.getElementById("proof-preview-open");
        const proofPath = typeof path === "string" ? path.trim() : "";

        image.onload = null;
        image.onerror = null;
        pdf.onload = null;
        image.classList.add("hidden");
        image.removeAttribute("src");
        pdf.classList.add("hidden");
        pdf.removeAttribute("src");
        openLink.classList.add("hidden");
        openLink.removeAttribute("href");
        message.textContent = "";
        message.classList.add("hidden");
        document.getElementById("modal-bukti").classList.remove("hidden");

        if (!proofPath) {
            message.textContent = "Bukti belum tersedia untuk data ini.";
            message.classList.remove("hidden");
            return;
        }

        message.textContent = "Memuat bukti...";
        message.classList.remove("hidden");

        try {
            let fileUrl = proofPath;
            if (!/^https?:\/\//i.test(proofPath)) {
                const { data, error } = await requireSupabase()
                    .storage
                    .from("sikas-proofs")
                    .createSignedUrl(proofPath, 300);
                if (error) throw error;
                fileUrl = data.signedUrl;
            }
            if (requestId !== proofPreviewRequest) return;

            openLink.href = fileUrl;
            openLink.classList.remove("hidden");
            if (/\.pdf(?:$|[?#])/i.test(proofPath)) {
                pdf.onload = function() {
                    if (requestId === proofPreviewRequest) message.classList.add("hidden");
                };
                pdf.src = fileUrl;
                pdf.classList.remove("hidden");
            } else {
                image.onload = function() {
                    if (requestId === proofPreviewRequest) message.classList.add("hidden");
                };
                image.onerror = function() {
                    if (requestId !== proofPreviewRequest) return;
                    image.classList.add("hidden");
                    message.textContent = "Bukti gagal dimuat. Anda dapat mencoba membukanya di tab baru.";
                    message.classList.remove("hidden");
                };
                image.src = fileUrl;
                image.classList.remove("hidden");
            }
        } catch (error) {
            if (requestId !== proofPreviewRequest) return;
            message.textContent = "Bukti tidak dapat dimuat.";
            message.classList.remove("hidden");
            showStatus("Gagal membuka bukti: " + errorMessage(error), true);
        }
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

    function transactionDescription(transaction, iuranRows) {
        const description = transaction.description || "";
        const match = description.match(/^(Iuran Bulanan )(.+?)( - )([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
        if (!match) return description;

        const candidates = iuranRows.filter(function (row) {
            return row.period === match[2]
                && row.paid_at === transaction.date
                && Number(row.amount) === Number(transaction.amount)
                && row.profiles
                && row.profiles.full_name;
        });
        const exactMatch = candidates.find(function (row) {
            return row.full_name.toLowerCase() === match[4].toLowerCase();
        });
        const names = Array.from(new Set(candidates.map(function (row) {
            return row.profiles.full_name;
        })));
        const memberName = exactMatch
            ? exactMatch.profiles.full_name
            : names.length === 1 ? names[0] : null;

        return memberName
            ? match[1] + match[2] + match[3] + memberName
            : description;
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
        const [categoryResult, transactionResult, iuranResult, profileResult] = await Promise.all([
            supabase.from("categories").select("*").order("name"),
            supabase.from("transactions").select("*").order("date", { ascending: false }),
            supabase.from("iuran").select("*, profiles(full_name)").order("paid_at", { ascending: false }),
            supabase.from("profiles").select("id, id_himpunan, full_name, role").order("full_name")
        ]);
        const results = [categoryResult, transactionResult, iuranResult, profileResult];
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
                category_id: row.category_id,
                nominal: Number(row.amount),
                keterangan: transactionDescription(row, iuranResult.data),
                pencatat: row.recorder_name,
                status: "Approved",
                bukti_url: row.proof_url
            };
        });
        iuranList = iuranResult.data.map(function (row) {
            return {
                id: row.id,
                user_id: row.user_id,
                nama: row.full_name,
                id_himpunan: row.id_himpunan,
                periode: row.period,
                nominal: Number(row.amount),
                tgl: row.paid_at,
                dibuat_pada: row.created_at,
                catatan: row.note || "",
                status: row.status,
                bukti_url: row.proof_url
            };
        });
        anggotaList = profileResult.data.map(function (row) {
            return {
                id: row.id,
                id_himpunan: row.id_himpunan,
                nama: row.full_name,
                role: row.role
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
            startRealtimeSync();
        } catch (error) {
            currentUser = null;
            throw error;
        }
    }

    function stopRealtimeSync() {
        if (realtimeRefreshTimer !== null) {
            window.clearTimeout(realtimeRefreshTimer);
            realtimeRefreshTimer = null;
        }
        if (realtimeChannel && client) {
            client.removeChannel(realtimeChannel);
            realtimeChannel = null;
        }
    }

    function refreshAfterRealtimeChange() {
        if (realtimeRefreshTimer !== null) {
            window.clearTimeout(realtimeRefreshTimer);
        }
        realtimeRefreshTimer = window.setTimeout(async function () {
            realtimeRefreshTimer = null;
            if (!currentUser) return;
            try {
                await refreshAppData();
            } catch (error) {
                showStatus("Gagal menyinkronkan data terbaru: " + errorMessage(error), true);
            }
        }, 200);
    }

    function startRealtimeSync() {
        stopRealtimeSync();
        let channel = client.channel("sikas-live-" + currentUser.id)
            .on("postgres_changes", { event: "*", schema: "public", table: "transactions" }, refreshAfterRealtimeChange)
            .on("postgres_changes", { event: "*", schema: "public", table: "iuran" }, refreshAfterRealtimeChange)
            .on("postgres_changes", { event: "*", schema: "public", table: "categories" }, refreshAfterRealtimeChange);

        if (currentUser.role === "bendahara") {
            channel = channel.on(
                "postgres_changes",
                { event: "*", schema: "public", table: "audit_logs" },
                refreshAfterRealtimeChange
            );
        }

        realtimeChannel = channel.subscribe(function (status) {
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                showStatus("Koneksi realtime gagal. Jalankan pembaruan skema Supabase dan periksa konfigurasi Realtime.", true);
            }
        });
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
                        requested_role: requestedRole,
                        bendahara_invite_code: requestedRole === "bendahara"
                            ? document.getElementById("reg-bendahara-invite").value.trim()
                            : null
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
        toggleBendaharaInvite();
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
                    ? "Akun bendahara berhasil dibuat. Periksa email untuk konfirmasi, lalu login."
                    : "Periksa email untuk konfirmasi akun sebelum login.",
                false
            );
        } else if (requestedRole === "bendahara") {
            showStatus("Role bendahara sudah aktif. Silakan login untuk melanjutkan.", false);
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
            stopRealtimeSync();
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
        let uploadedProofPath = null;
        try {
            const file = document.getElementById("iuran-bukti-file").files[0];
            uploadedProofPath = await uploadProof(file);
            const { error } = await requireSupabase().from("iuran").insert({
                user_id: currentUser.id,
                id_himpunan: currentUser.id_himpunan,
                full_name: currentUser.name,
                period: document.getElementById("iuran-periode").value,
                amount: Number(document.getElementById("iuran-nominal").value),
                paid_at: document.getElementById("iuran-tanggal").value,
                note: document.getElementById("iuran-catatan").value.trim() || null,
                proof_url: uploadedProofPath
            });
            if (error) throw error;
        } catch (error) {
            let cleanupError = null;
            try {
                cleanupError = await removeUploadedProof(uploadedProofPath);
            } catch (cleanupFailure) {
                cleanupError = cleanupFailure;
            }
            const cleanupMessage = cleanupError
                ? " File bukti mungkin masih tersimpan sementara di Storage."
                : "";
            showStatus("Gagal mengirim pembayaran: " + errorMessage(error) + cleanupMessage, true);
            return;
        }

        closeModalBayarIuran();
        document.getElementById("form-bayar-iuran").reset();
        try {
            await refreshAppData();
            showStatus("Pembayaran iuran berhasil dikirim dan menunggu verifikasi bendahara.", false);
        } catch (error) {
            showStatus("Pembayaran tersimpan, tetapi data terbaru gagal dimuat: " + errorMessage(error), true);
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

        let uploadedProofPath = null;
        try {
            const file = document.getElementById("bukti_file").files[0];
            uploadedProofPath = await uploadProof(file);
            const { error } = await requireSupabase().rpc("save_transaction", {
                p_id: editId,
                p_date: document.getElementById("tanggal").value,
                p_type: document.getElementById("jenis").value,
                p_category_id: categoryId,
                p_amount: amount,
                p_description: document.getElementById("keterangan").value.trim(),
                p_proof_url: uploadedProofPath
            });
            if (error) throw error;
        } catch (error) {
            let cleanupError = null;
            try {
                cleanupError = await removeUploadedProof(uploadedProofPath);
            } catch (cleanupFailure) {
                cleanupError = cleanupFailure;
            }
            const cleanupMessage = cleanupError
                ? " File bukti mungkin masih tersimpan sementara di Storage."
                : "";
            showStatus("Gagal menyimpan transaksi: " + errorMessage(error) + cleanupMessage, true);
            return;
        }

        closeModalTransaksi();
        document.getElementById("form-add-transaksi").reset();
        try {
            await refreshAppData();
            clearStatus();
        } catch (error) {
            showStatus("Transaksi tersimpan, tetapi data terbaru gagal dimuat: " + errorMessage(error), true);
        }
    }

    async function handleSaveKategori(event) {
        event.preventDefault();
        const categoryId = document.getElementById("kat-id").value;
        const values = {
            name: document.getElementById("kat-nama").value.trim(),
            type: document.getElementById("kat-jenis").value
        };
        try {
            const query = requireSupabase().from("categories");
            const result = categoryId
                ? await query.update(values).eq("id", Number(categoryId))
                : await query.insert(values);
            const { error } = result;
            if (error) throw error;
            await refreshAppData();
            if (categoryId && !categories.some(function (category) {
                return String(category.id) === String(categoryId)
                    && category.nama === values.name
                    && category.jenis === values.type;
            })) {
                throw new Error("Perubahan tidak tersimpan. Terapkan kebijakan UPDATE kategori dari supabase/schema.sql di Supabase.");
            }
            closeModalTambahKategori();
            document.getElementById("form-tambah-kategori").reset();
            showStatus(categoryId ? "Kategori berhasil diperbarui." : "Kategori berhasil ditambahkan.", false);
        } catch (error) {
            showStatus("Gagal menyimpan kategori: " + errorMessage(error), true);
        }
    }

    async function handleDeleteKategori() {
        const categoryId = document.getElementById("hapus-kategori-id").value;
        if (!categoryId) {
            showStatus("Kategori yang akan dihapus tidak ditemukan.", true);
            return;
        }

        try {
            const { error } = await requireSupabase()
                .from("categories")
                .delete()
                .eq("id", Number(categoryId));
            if (error) {
                if (error.code === "23503") {
                    throw new Error("Kategori tidak dapat dihapus karena sudah digunakan pada transaksi.");
                }
                throw error;
            }
            await refreshAppData();
            if (categories.some(function (category) {
                return String(category.id) === String(categoryId);
            })) {
                throw new Error("Kategori tidak terhapus. Terapkan kebijakan DELETE kategori dari supabase/schema.sql di Supabase.");
            }
            closeModalHapusKategori();
            showStatus("Kategori berhasil dihapus.", false);
        } catch (error) {
            showStatus("Gagal menghapus kategori: " + errorMessage(error), true);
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
                stopRealtimeSync();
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
    window.handleDeleteKategori = handleDeleteKategori;
    window.openModalBukti = openProofPreview;
    window.closeModalBukti = closeProofPreview;
    window.quickLogin = function () {
        showStatus("Login demo dinonaktifkan. Gunakan akun Supabase yang terdaftar.", true);
    };

    window.addEventListener("load", start);
})();
