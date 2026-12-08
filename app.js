(function () {
    "use strict";

    const statusElement = document.getElementById("backend-status");
    const originalInitAppWithUser = window.initAppWithUser;
    let csrfToken = "";
    let refreshTimer = null;
    let proofPreviewRequest = 0;
    let resetToken = new URLSearchParams(window.location.search).get("reset");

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

    async function api(path, options) {
        const requestOptions = Object.assign({ credentials: "same-origin" }, options || {});
        requestOptions.headers = Object.assign({}, requestOptions.headers || {});
        if (requestOptions.body && !(requestOptions.body instanceof FormData)) {
            requestOptions.headers["Content-Type"] = "application/json";
        }
        if (requestOptions.method && requestOptions.method !== "GET") {
            requestOptions.headers["X-CSRF-Token"] = csrfToken;
        }

        const response = await window.fetch(path, requestOptions);
        const payload = await response.json().catch(function () {
            return {};
        });
        if (!response.ok) {
            throw new Error(payload.error || "Permintaan gagal. Silakan coba lagi.");
        }
        return payload;
    }

    async function uploadProof(file) {
        if (!file) return null;
        const allowedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
        if (!allowedTypes.includes(file.type)) {
            throw new Error("Format bukti harus JPG, PNG, WEBP, atau PDF.");
        }
        if (file.size > 5 * 1024 * 1024) {
            throw new Error("Ukuran file bukti maksimal 5 MB.");
        }

        const formData = new FormData();
        formData.append("file", file);
        const result = await api("/api/proofs", { method: "POST", body: formData });
        return result.path;
    }

    async function removeUploadedProof(path) {
        if (!path) return;
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        await api("/api/proofs/" + encodedPath, { method: "DELETE" });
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

        const fileUrl = /^https?:\/\//i.test(proofPath)
            ? proofPath
            : "/api/proofs/" + proofPath.split("/").map(encodeURIComponent).join("/");
        message.textContent = "Memuat bukti...";
        message.classList.remove("hidden");
        openLink.href = fileUrl;
        openLink.classList.remove("hidden");

        if (/\.pdf$/i.test(proofPath)) {
            pdf.onload = function () {
                if (requestId === proofPreviewRequest) message.classList.add("hidden");
            };
            pdf.src = fileUrl;
            pdf.classList.remove("hidden");
        } else {
            image.onload = function () {
                if (requestId === proofPreviewRequest) message.classList.add("hidden");
            };
            image.onerror = function () {
                if (requestId !== proofPreviewRequest) return;
                image.classList.add("hidden");
                message.textContent = "Bukti gagal dimuat. Anda dapat mencoba membukanya di tab baru.";
                message.classList.remove("hidden");
            };
            image.src = fileUrl;
            image.classList.remove("hidden");
        }
    }

    async function loadAppData() {
        if (currentUser && currentUser.role === "admin_master") {
            const result = await api("/api/master/users");
            masterUsers = result.users;
            renderMasterUsers();
            return;
        }
        const data = await api("/api/data");
        categories = data.categories;
        transactions = data.transactions;
        iuranList = data.iuran;
        anggotaList = data.members;
        auditLogs = data.audit;
    }

    async function openUserSession(user) {
        currentUser = user;
        await loadAppData();
        clearStatus();
        originalInitAppWithUser();
        startPolling();
    }

    function stopPolling() {
        if (refreshTimer !== null) {
            window.clearInterval(refreshTimer);
            refreshTimer = null;
        }
    }

    function startPolling() {
        stopPolling();
        refreshTimer = window.setInterval(async function () {
            if (!currentUser) return;
            try {
                await refreshAppData();
            } catch (error) {
                showStatus("Gagal menyinkronkan data terbaru: " + error.message, true);
            }
        }, 15000);
    }

    async function handleManualLogin(event) {
        event.preventDefault();
        clearStatus();
        try {
            const result = await api("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({
                    identifier: document.getElementById("login-username").value.trim(),
                    password: document.getElementById("login-password").value
                })
            });
            csrfToken = result.csrf_token;
            await openUserSession(result.user);
        } catch (error) {
            showStatus("Gagal masuk: " + error.message, true);
        }
    }

    async function handleRegister(event) {
        event.preventDefault();
        clearStatus();
        try {
            const result = await api("/api/auth/register", {
                method: "POST",
                body: JSON.stringify({
                    full_name: document.getElementById("reg-name").value.trim(),
                    email: document.getElementById("reg-email").value.trim(),
                    id_himpunan: document.getElementById("reg-idhimpunan").value.trim(),
                    role: "anggota",
                    password: document.getElementById("reg-pass").value
                })
            });
            document.getElementById("form-register").reset();
            switchAuthTab("login");
            showStatus(result.message, false);
        } catch (error) {
            showStatus("Pendaftaran gagal: " + error.message, true);
        }
    }

    async function handleForgot(event) {
        event.preventDefault();
        clearStatus();
        try {
            const result = await api("/api/auth/forgot-password", {
                method: "POST",
                body: JSON.stringify({ email: document.getElementById("forgot-email").value.trim() })
            });
            showStatus(result.message, false);
        } catch (error) {
            showStatus("Permintaan reset password gagal: " + error.message, true);
        }
    }

    function showPasswordRecovery() {
        document.getElementById("main-app").classList.add("hidden");
        document.getElementById("login-screen").classList.remove("hidden");
        document.getElementById("form-login").classList.add("hidden");
        document.getElementById("form-register").classList.add("hidden");
        document.getElementById("form-forgot").classList.add("hidden");
        document.getElementById("form-password-recovery").classList.remove("hidden");
        document.querySelector("#login-screen .flex.border-b").classList.add("hidden");
        showStatus("Tautan reset valid. Masukkan password baru Anda.", false);
    }

    async function handlePasswordRecovery(event) {
        event.preventDefault();
        try {
            const result = await api("/api/auth/reset-password", {
                method: "POST",
                body: JSON.stringify({
                    token: resetToken,
                    password: document.getElementById("recovery-pass").value
                })
            });
            resetToken = null;
            window.history.replaceState({}, "", window.location.pathname);
            document.getElementById("form-password-recovery").reset();
            document.getElementById("form-password-recovery").classList.add("hidden");
            document.querySelector("#login-screen .flex.border-b").classList.remove("hidden");
            switchAuthTab("login");
            showStatus(result.message, false);
        } catch (error) {
            showStatus("Gagal memperbarui password: " + error.message, true);
        }
    }

    async function handleLogout() {
        try {
            await api("/api/auth/logout", { method: "POST" });
            stopPolling();
            currentUser = null;
            document.getElementById("main-app").classList.add("hidden");
            document.getElementById("login-screen").classList.remove("hidden");
            document.getElementById("form-login").reset();
            switchAuthTab("login");
            clearStatus();
            const result = await api("/api/auth/session");
            csrfToken = result.csrf_token;
        } catch (error) {
            showStatus("Gagal keluar: " + error.message, true);
        }
    }

    async function refreshAppData() {
        if (!currentUser) return;
        await loadAppData();
        if (currentUser.role !== "admin_master") {
            originalInitAppWithUser();
        }
    }

    async function handleCreateBendahara(event) {
        event.preventDefault();
        try {
            const result = await api("/api/master/bendahara", {
                method: "POST",
                body: JSON.stringify({
                    full_name: document.getElementById("master-bendahara-name").value.trim(),
                    email: document.getElementById("master-bendahara-email").value.trim(),
                    id_himpunan: document.getElementById("master-bendahara-member-id").value.trim(),
                    password: document.getElementById("master-bendahara-password").value
                })
            });
            document.getElementById("form-master-bendahara").reset();
            await refreshAppData();
            showStatus(result.message, false);
        } catch (error) {
            showStatus("Gagal membuat akun bendahara: " + error.message, true);
        }
    }

    async function handleChangeUserPassword(event) {
        event.preventDefault();
        const userId = document.getElementById("master-password-user").value;
        if (!userId) {
            showStatus("Pilih akun anggota atau bendahara.", true);
            return;
        }
        try {
            const result = await api(
                "/api/master/users/" + encodeURIComponent(userId) + "/password",
                {
                    method: "POST",
                    body: JSON.stringify({ password: document.getElementById("master-new-password").value })
                }
            );
            document.getElementById("form-master-password").reset();
            showStatus(result.message, false);
        } catch (error) {
            showStatus("Gagal mengganti password: " + error.message, true);
        }
    }

    async function handleSaveIuranAnggota(event) {
        event.preventDefault();
        let uploadedProofPath = null;
        try {
            uploadedProofPath = await uploadProof(document.getElementById("iuran-bukti-file").files[0]);
            await api("/api/iuran", {
                method: "POST",
                body: JSON.stringify({
                    period: document.getElementById("iuran-periode").value,
                    amount: Number(document.getElementById("iuran-nominal").value),
                    paid_at: document.getElementById("iuran-tanggal").value,
                    note: document.getElementById("iuran-catatan").value.trim() || null,
                    proof_url: uploadedProofPath
                })
            });
        } catch (error) {
            let cleanupMessage = "";
            if (uploadedProofPath) {
                try {
                    await removeUploadedProof(uploadedProofPath);
                } catch (cleanupError) {
                    cleanupMessage = " File bukti sementara gagal dibersihkan.";
                }
            }
            showStatus("Gagal mengirim pembayaran: " + error.message + cleanupMessage, true);
            return;
        }

        closeModalBayarIuran();
        document.getElementById("form-bayar-iuran").reset();
        try {
            await refreshAppData();
            showStatus("Pembayaran iuran berhasil dikirim dan menunggu verifikasi bendahara.", false);
        } catch (error) {
            showStatus("Pembayaran tersimpan, tetapi data terbaru gagal dimuat: " + error.message, true);
        }
    }

    async function reviewIuran(id, status) {
        try {
            await api("/api/iuran/" + encodeURIComponent(id) + "/review", {
                method: "POST",
                body: JSON.stringify({ status: status })
            });
            await refreshAppData();
            clearStatus();
        } catch (error) {
            showStatus("Gagal memperbarui status iuran: " + error.message, true);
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
            uploadedProofPath = await uploadProof(document.getElementById("bukti_file").files[0]);
            await api("/api/transactions", {
                method: "POST",
                body: JSON.stringify({
                    id: editId,
                    date: document.getElementById("tanggal").value,
                    type: document.getElementById("jenis").value,
                    category_id: categoryId,
                    amount: amount,
                    description: document.getElementById("keterangan").value.trim(),
                    proof_url: uploadedProofPath
                })
            });
        } catch (error) {
            let cleanupMessage = "";
            if (uploadedProofPath) {
                try {
                    await removeUploadedProof(uploadedProofPath);
                } catch (cleanupError) {
                    cleanupMessage = " File bukti sementara gagal dibersihkan.";
                }
            }
            showStatus("Gagal menyimpan transaksi: " + error.message + cleanupMessage, true);
            return;
        }

        closeModalTransaksi();
        document.getElementById("form-add-transaksi").reset();
        try {
            await refreshAppData();
            clearStatus();
        } catch (error) {
            showStatus("Transaksi tersimpan, tetapi data terbaru gagal dimuat: " + error.message, true);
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
            await api(
                categoryId ? "/api/categories/" + encodeURIComponent(categoryId) : "/api/categories",
                {
                    method: categoryId ? "PUT" : "POST",
                    body: JSON.stringify(values)
                }
            );
            await refreshAppData();
            closeModalTambahKategori();
            document.getElementById("form-tambah-kategori").reset();
            showStatus(categoryId ? "Kategori berhasil diperbarui." : "Kategori berhasil ditambahkan.", false);
        } catch (error) {
            showStatus("Gagal menyimpan kategori: " + error.message, true);
        }
    }

    async function handleDeleteKategori() {
        const categoryId = document.getElementById("hapus-kategori-id").value;
        if (!categoryId) {
            showStatus("Kategori yang akan dihapus tidak ditemukan.", true);
            return;
        }

        try {
            await api("/api/categories/" + encodeURIComponent(categoryId), { method: "DELETE" });
            await refreshAppData();
            closeModalHapusKategori();
            showStatus("Kategori berhasil dihapus.", false);
        } catch (error) {
            showStatus("Gagal menghapus kategori: " + error.message, true);
        }
    }

    async function start() {
        if (resetToken) showPasswordRecovery();
        try {
            const result = await api("/api/auth/session");
            csrfToken = result.csrf_token;
            if (result.user && !resetToken) {
                await openUserSession(result.user);
            }
        } catch (error) {
            showStatus("Gagal menghubungkan ke backend Flask: " + error.message, true);
        }
        if (resetToken) {
            showStatus("Masukkan password baru untuk akun Anda.", false);
        }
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
    window.handleCreateBendahara = handleCreateBendahara;
    window.handleChangeUserPassword = handleChangeUserPassword;
    window.openModalBukti = openProofPreview;
    window.closeModalBukti = closeProofPreview;
    window.quickLogin = function () {
        showStatus("Login demo dinonaktifkan. Gunakan akun yang terdaftar.", true);
    };

    window.addEventListener("load", start);
})();
