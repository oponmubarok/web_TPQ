
/* ========================================
   1. KONEKSI SUPABASE, LOGIN & DATA
======================================== */

const today = () => new Date().toLocaleDateString('en-CA');

const CFG = window.TPQ_CONFIG || {};

const configTerisi =
    Boolean(CFG.SUPABASE_URL) && !CFG.SUPABASE_URL.includes('XXXX') &&
    Boolean(CFG.SUPABASE_ANON_KEY) && !CFG.SUPABASE_ANON_KEY.startsWith('ISI');

const NAMA_TPQ = CFG.NAMA_TPQ || 'TPQ';

const sb = configTerisi && window.supabase
    ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY)
    : null;

// Salinan data di memori; sumber kebenarannya adalah database Supabase.
const DB = { students: [], progress: [], attendance: [], absensiSiap: false };

// Nama kolom database (Indonesia) <-> nama field yang dipakai tampilan
const keSantri = r => ({
    id: r.id, name: r.nama, kelas: r.kelas,
    parent: r.nama_orang_tua, phone: r.no_hp_orang_tua
});

const keProgres = r => ({
    id: r.id, date: r.tanggal, studentId: r.santri_id, kind: r.jenis,
    surah: r.nama_surah, start: r.ayat_mulai, end: r.ayat_selesai,
    result: r.hasil, note: r.catatan
});

const keKehadiran = r => ({ id: r.id, studentId: r.santri_id, date: r.tanggal, status: r.status });

const cek = res => {
    if (res.error) throw new Error(res.error.message);
    return res.data;
};

async function loadData() {
    const [santri, catatan, hadir] = await Promise.all([
        sb.from('santri').select('*').order('id', { ascending: false }),
        sb.from('catatan_progres').select('*')
            .order('tanggal', { ascending: false })
            .order('id', { ascending: false }),
        sb.from('kehadiran').select('*')
    ]);

    DB.students = cek(santri).map(keSantri);
    DB.progress = cek(catatan).map(keProgres);

    // Tabel kehadiran boleh belum dibuat: fitur absensi saja yang nonaktif.
    DB.absensiSiap = !hadir.error;
    DB.attendance = hadir.error ? [] : hadir.data.map(keKehadiran);

    if (hadir.error) console.warn('Tabel kehadiran belum siap:', hadir.error.message);
}

// Jalankan perubahan data, lalu muat ulang dari database.
async function run(action) {
    try {
        await action();
        await loadData();
        return true;
    } catch (error) {
        toast(error.message);
        return false;
    }
}

async function simpanSantri(id, s) {
    const baris = {
        nama: s.name, kelas: s.kelas,
        nama_orang_tua: s.parent, no_hp_orang_tua: s.phone
    };

    cek(id
        ? await sb.from('santri').update(baris).eq('id', id)
        : await sb.from('santri').insert(baris));
}

async function hapusSantri(id) {
    cek(await sb.from('santri').delete().eq('id', id));
}

async function simpanProgres(i) {
    cek(await sb.from('catatan_progres').insert({
        tanggal: i.date, santri_id: i.studentId, jenis: i.kind,
        nama_surah: i.surah, ayat_mulai: i.start, ayat_selesai: i.end,
        hasil: i.result, catatan: i.note
    }));
}

async function hapusProgres(id) {
    cek(await sb.from('catatan_progres').delete().eq('id', id));
}

const STATUS_HADIR = ['Hadir', 'Izin', 'Sakit', 'Alpa'];

// pilihan = { santriId: status }; status kosong = belum dicatat
function susunKehadiran(tanggal, pilihan) {
    const ada = new Map(
        DB.attendance.filter(a => a.date === tanggal).map(a => [a.studentId, a])
    );
    const simpan = [];
    const hapus = [];

    students().forEach(s => {
        const status = pilihan[s.id];

        if (STATUS_HADIR.includes(status)) {
            simpan.push({ santri_id: s.id, tanggal, status });
        } else if (ada.has(s.id)) {
            hapus.push(ada.get(s.id).id);
        }
    });

    return { simpan, hapus };
}

async function simpanKehadiran({ simpan, hapus }) {
    if (simpan.length) {
        cek(await sb.from('kehadiran').upsert(simpan, { onConflict: 'santri_id,tanggal' }));
    }

    if (hapus.length) {
        cek(await sb.from('kehadiran').delete().in('id', hapus));
    }
}

function hitungHadir(tanggal) {
    return DB.attendance.filter(a => a.date === tanggal && a.status === 'Hadir').length;
}

// Wajib login. Mengembalikan false bila belum login / belum dikonfigurasi.
async function pastikanLogin() {
    if (!sb) {
        toast('Isi SUPABASE_URL dan SUPABASE_ANON_KEY di config.js terlebih dahulu.');
        return false;
    }

    const { data } = await sb.auth.getSession();

    if (!data.session) {
        location.replace('masuk.html');
        return false;
    }

    const user = document.querySelector('.user');

    if (user && !document.getElementById('logout')) {
        user.insertAdjacentHTML(
            'beforeend',
            '<button class="btn light" id="logout" style="margin-left:10px">Keluar</button>'
        );

        document.getElementById('logout').onclick = async () => {
            await sb.auth.signOut();
            location.replace('masuk.html');
        };
    }

    return true;
}

function students() {
    return DB.students;
}

function progress() {
    return DB.progress;
}


/* ========================================
   2. LAPORAN & WHATSAPP
======================================== */

// 08123… / +62812… / 62812… -> 62812…
function nomorWa(phone) {
    const d = String(phone || '').replace(/\D/g, '');

    if (!d) return '';
    if (d.startsWith('62')) return d;
    if (d.startsWith('0')) return '62' + d.slice(1);

    return '62' + d;
}

function urlWa(phone, teks) {
    return `https://wa.me/${nomorWa(phone)}?text=${encodeURIComponent(teks)}`;
}

function susunLaporan(student, month, tautanPdf = '') {
    const rows = progress()
        .filter(i => i.studentId === student.id && (!month || i.date.startsWith(month)))
        .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    const metrics = {
        bacaan: rows.filter(i => i.kind === 'Bacaan').length,
        hafalan: rows.filter(i => i.kind === 'Hafalan').length,
        lancar: rows.filter(i => i.result === 'Lancar').length
    };

    const periode = month
        ? new Date(month + '-01T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })
        : 'Semua periode';

    const terbaru = rows.slice(-10).map(i =>
        `• ${dateFmt(i.date)} – ${i.kind} ${i.surah} ${i.start}–${i.end}: ${i.result}${i.note ? ` (${i.note})` : ''}`);

    const teks = [
        `Assalamu’alaikum ${student.parent || 'Bapak/Ibu'},`,
        '',
        `Berikut laporan perkembangan Al-Qur’an ananda *${student.name}* (${student.kelas}) periode ${periode}:`,
        `• Catatan bacaan: ${metrics.bacaan}`,
        `• Setoran hafalan: ${metrics.hafalan}`,
        `• Hasil lancar: ${metrics.lancar}`,
        '',
        ...(terbaru.length ? ['Catatan terbaru:', ...terbaru] : ['Belum ada catatan pada periode ini.']),
        ...(tautanPdf ? ['', `Unduh rapor (PDF): ${tautanPdf}`] : []),
        '',
        'Jazakumullahu khairan.',
        `_${NAMA_TPQ}_`
    ].join('\n');

    return { student, month: month || '', periode, rows, metrics, teks };
}


/* ========================================
   3. FUNGSI BANTUAN
======================================== */

function esc(value) {
    return String(value ?? '').replace(
        /[&<>"']/g,
        character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[character]
    );
}

function dateFmt(date) {
    if (!date) return '-';

    return new Date(date + 'T00:00:00').toLocaleDateString(
        'id-ID',
        {
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        }
    );
}

function findStudent(id) {
    return students().find(
        student => student.id === Number(id)
    );
}

function toast(message) {
    const element = document.getElementById('toast');

    if (!element) return;

    element.textContent = message;
    element.classList.add('show');

    clearTimeout(window.tt);

    window.tt = setTimeout(() => {
        element.classList.remove('show');
    }, 2400);
}


/* ========================================
   4. INISIALISASI APLIKASI
======================================== */

document.addEventListener('DOMContentLoaded', async () => {
    const sidebar = document.getElementById('sidebar');
    const toggle = document.getElementById('menuToggle');

    toggle?.addEventListener('click', () => {
        sidebar?.classList.toggle('open');
    });

    if (!(await pastikanLogin())) return;

    try {
        await loadData();
    } catch (error) {
        toast(error.message);
    }

    updateDashboard();

    setupStudents();
    setupProgress();
    setupReport();
    setupAbsensi();

    document.dispatchEvent(new Event('data-siap'));
});


/* ========================================
   5. DASHBOARD
======================================== */

// Catatan terakhir tiap santri yang hasilnya belum "Lancar", terbaru lebih dulu
function santriPerhatian() {
    const terakhir = new Map();

    progress().slice()
        .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
        .forEach(p => terakhir.set(p.studentId, p));

    return [...terakhir.values()]
        .filter(p => p.result !== 'Lancar')
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
}

function updateDashboard() {
    const allStudents = students();
    const allProgress = progress();

    const total = document.getElementById('totalSantri');
    const totalProgress = document.getElementById('totalProgress');
    const needsReview = document.getElementById('needsReview');
    const recent = document.getElementById('recentRows');

    if (total) {
        total.textContent = allStudents.length;
    }

    if (totalProgress) {
        totalProgress.textContent = allProgress.filter(
            item => item.date === today()
        ).length;
    }

    if (needsReview) {
        // Jumlah santri yang catatan terakhirnya "Perlu Diulang"
        needsReview.textContent = santriPerhatian().filter(
            item => item.result === 'Perlu Diulang'
        ).length;
    }

    if (recent) {
        recent.innerHTML = allProgress
            .slice()
            .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
            .slice(0, 5)
            .map(item => `
                <tr>
                    <td>${esc(findStudent(item.studentId)?.name || 'Santri')}</td>
                    <td>${esc(item.kind)}</td>
                    <td>${esc(item.surah)} ${item.start}–${item.end}</td>
                    <td>${esc(item.result)}</td>
                </tr>
            `)
            .join('');
    }

    const hadir = document.getElementById('hadirHariIni');

    if (hadir) {
        hadir.textContent = DB.absensiSiap ? hitungHadir(today()) : '-';
    }

    updateGrafik();
    updatePerhatian();
}

function updateGrafik() {
    const bars = document.querySelector('.bars');
    if (!bars) return;

    const sekarang = new Date();
    const senin = new Date(sekarang);
    senin.setDate(sekarang.getDate() - ((sekarang.getDay() + 6) % 7));

    const jumlah = [0, 1, 2, 3, 4, 5].map(i => {
        const d = new Date(senin);
        d.setDate(senin.getDate() + i);
        const tgl = d.toLocaleDateString('en-CA');
        return progress().filter(p => p.date === tgl).length;
    });

    const maks = Math.max(...jumlah, 1);
    bars.innerHTML = jumlah
        .map(n => `<i style="height:${Math.max((n / maks) * 90, 6)}%">${n}</i>`)
        .join('');
}

function updatePerhatian() {
    const kotak = document.getElementById('perhatian');
    if (!kotak) return;

    kotak.innerHTML = santriPerhatian().slice(0, 5).map(p => `
        <p><b>${esc(findStudent(p.studentId)?.name || 'Santri')}</b><br>
        <small>${esc(p.surah)} ayat ${p.start}–${p.end} ·
        ${p.result === 'Cukup' ? 'Perlu latihan' : 'Perlu diulang'}</small></p>`).join('')
        || '<p><small>Semua santri sudah lancar 👍</small></p>';
}
/* ========================================
   6. MANAJEMEN DATA SANTRI
======================================== */

function setupStudents() {
    const table = document.getElementById('studentRows');

    if (!table) return;

    const modal = document.getElementById('studentModal');
    const form = document.getElementById('studentForm');
    const search = document.getElementById('studentSearch');
    const filter = document.getElementById('classFilter');

    function render() {
        const query = search.value.toLowerCase();
        const selectedClass = filter.value;

        const rows = students().filter(student =>
            student.name.toLowerCase().includes(query) &&
            (!selectedClass || student.kelas === selectedClass)
        );

        table.innerHTML = rows.map(student => `
            <tr>
                <td><b>${esc(student.name)}</b></td>
                <td>${esc(student.kelas)}</td>
                <td>${esc(student.parent || '-')}</td>
                <td>${esc(student.phone || '-')}</td>
                <td>
                    <button
                        class="btn light edit"
                        data-id="${student.id}"
                    >
                        Edit
                    </button>

                    <button
                        class="btn light del"
                        data-id="${student.id}"
                    >
                        Hapus
                    </button>
                </td>
            </tr>
        `).join('') || `
            <tr>
                <td colspan="5">Data tidak ditemukan.</td>
            </tr>
        `;
    }

    function open(student) {
        form.reset();

        document.getElementById('studentId').value =
            student?.id || '';

        document.getElementById('studentName').value =
            student?.name || '';

        document.getElementById('studentClass').value =
            student?.kelas || '';

        document.getElementById('parentName').value =
            student?.parent || '';

        document.getElementById('parentPhone').value =
            student?.phone || '';

        document.getElementById('studentFormTitle').textContent =
            student ? 'Edit Santri' : 'Tambah Santri';

        modal.hidden = false;
    }

    function close() {
        modal.hidden = true;
    }

    document.getElementById('addStudent').onclick = () => open();
    document.getElementById('closeStudent').onclick = close;
    document.getElementById('cancelStudent').onclick = close;

    modal.addEventListener('click', event => {
        if (event.target === modal) close();
    });

    search.addEventListener('input', render);
    filter.addEventListener('change', render);

    table.addEventListener('click', async event => {
        const editButton = event.target.closest('.edit');
        const deleteButton = event.target.closest('.del');

        if (editButton) {
            open(findStudent(editButton.dataset.id));
        }

        if (deleteButton) {
            const student = findStudent(deleteButton.dataset.id);

            if (!student) return;

            if (confirm(`Hapus ${student.name}?`)) {
                const success = await run(() => hapusSantri(student.id));

                if (success) {
                    render();
                    updateDashboard();
                    toast('Data santri dihapus.');
                }
            }
        }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();

        const id = Number(
            document.getElementById('studentId').value
        );

        const student = {
            id: id || Date.now(),
            name: document.getElementById('studentName').value.trim(),
            kelas: document.getElementById('studentClass').value,
            parent: document.getElementById('parentName').value.trim(),
            phone: document.getElementById('parentPhone').value.trim()
        };


        const saved = await run(() => simpanSantri(id, student));

        if (saved) {
            close();
            render();
            updateDashboard();

            toast(
                id
                    ? 'Data diperbarui.'
                    : 'Santri ditambahkan.'
            );
        }
    });

    render();
}


/* ========================================
   7. PROGRES BACAAN & HAFALAN
======================================== */

function setupProgress() {
    const table = document.getElementById('progressRows');

    if (!table) return;

    const modal = document.getElementById('progressModal');
    const form = document.getElementById('progressForm');
    const search = document.getElementById('progressSearch');
    const kindFilter = document.getElementById('kindFilter');
    const resultFilter = document.getElementById('resultFilter');
    const studentSelect = document.getElementById('progressStudent');

    function fillStudents() {
        studentSelect.innerHTML = `
            <option value="">Pilih santri</option>
        ` + students().map(student => `
            <option value="${student.id}">
                ${esc(student.name)} — ${esc(student.kelas)}
            </option>
        `).join('');
    }

    function render() {
        const query = search.value.toLowerCase();

        const rows = progress()
            .filter(item =>
                (!kindFilter.value || item.kind === kindFilter.value) &&
                (!resultFilter.value || item.result === resultFilter.value) &&
                (
                    `${findStudent(item.studentId)?.name || ''} ${item.surah}`
                ).toLowerCase().includes(query)
            )
            .sort((a, b) => b.date.localeCompare(a.date));

        table.innerHTML = rows.map(item => `
            <tr>
                <td>${dateFmt(item.date)}</td>
                <td>${esc(findStudent(item.studentId)?.name || 'Santri')}</td>
                <td>${esc(item.kind)}</td>
                <td>${esc(item.surah)} ${item.start}–${item.end}</td>
                <td>${esc(item.result)}</td>
                <td>${esc(item.note || '-')}</td>
                <td>
                    <button
                        class="btn light del-progress"
                        data-id="${item.id}"
                    >
                        Hapus
                    </button>
                </td>
            </tr>
        `).join('') || `
            <tr>
                <td colspan="7">Belum ada catatan yang cocok.</td>
            </tr>
        `;
    }

    function open() {
        if (!students().length) {
            toast('Tambahkan santri terlebih dahulu.');
            return;
        }

        form.reset();
        fillStudents();

        document.getElementById('progressDate').value = today();

        modal.hidden = false;
    }

    function close() {
        modal.hidden = true;
    }

    document.getElementById('addProgress').onclick = open;
    document.getElementById('closeProgress').onclick = close;
    document.getElementById('cancelProgress').onclick = close;

    modal.addEventListener('click', event => {
        if (event.target === modal) close();
    });

    [search, kindFilter, resultFilter].forEach(element => {
        element.addEventListener(
            element === search ? 'input' : 'change',
            render
        );
    });

    table.addEventListener('click', async event => {
        const button = event.target.closest('.del-progress');

        if (!button) return;

        if (confirm('Hapus catatan ini?')) {
            const success = await run(() => hapusProgres(button.dataset.id));

            if (success) {
                render();
                updateDashboard();
                toast('Catatan dihapus.');
            }
        }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();

        const start = Number(
            document.getElementById('verseStart').value
        );

        const end = Number(
            document.getElementById('verseEnd').value
        );

        if (end < start) {
            toast('Ayat selesai tidak boleh lebih kecil.');
            return;
        }

        const item = {
            id: Date.now(),
            date: document.getElementById('progressDate').value,
            studentId: Number(studentSelect.value),
            kind: document.getElementById('progressKind').value,
            surah: document.getElementById('progressSurah').value.trim(),
            start,
            end,
            result: document.getElementById('progressResult').value,
            note: document.getElementById('progressNote').value.trim()
        };

        if (!item.studentId) {
            toast('Pilih nama santri.');
            return;
        }

        if (!item.date || !item.surah || !item.start || !item.end) {
            toast('Lengkapi tanggal, surah, dan nomor ayat.');
            return;
        }

        const saved = await run(() => simpanProgres(item));

        if (saved) {
            close();
            render();
            updateDashboard();
            toast('Progres tersimpan.');
        }
    });

    render();
}


/* ========================================
   8. RAPOR PERKEMBANGAN AL-QUR'AN
======================================== */

function setupReport() {
    const studentSelect = document.getElementById('reportStudent');

    if (!studentSelect) return;

    const monthInput = document.getElementById('reportMonth');
    const reportContent = document.getElementById('reportContent');

    function fillStudents() {
        studentSelect.innerHTML = `
            <option value="">Pilih santri</option>
        ` + students().map(student => `
            <option value="${student.id}">
                ${esc(student.name)} — ${esc(student.kelas)}
            </option>
        `).join('');
    }

    fillStudents();

    monthInput.value = today().slice(0, 7);

    document.getElementById('showReport').onclick = () => {
        const student = findStudent(studentSelect.value);

        if (!student) {
            toast('Pilih santri terlebih dahulu.');
            return;
        }

        const month = monthInput.value;

        const rows = progress().filter(item =>
            item.studentId === student.id &&
            (!month || item.date.startsWith(month))
        );

        const count = kind =>
            rows.filter(item => item.kind === kind).length;

        const fluentCount = rows.filter(
            item => item.result === 'Lancar'
        ).length;

        reportContent.innerHTML = `
            <div class="report-head">
                <h2>RAPOR PERKEMBANGAN AL-QUR’AN</h2>
                <p>${esc(NAMA_TPQ)}</p>
            </div>

            <p>
                <b>Nama:</b> ${esc(student.name)}
                &nbsp;
                <b>Kelas:</b> ${esc(student.kelas)}
                &nbsp;
                <b>Periode:</b> ${esc(month || 'Semua bulan')}
            </p>

            <div class="report-metrics">
                <div>
                    <b>${count('Bacaan')}</b>
                    <span>Catatan bacaan</span>
                </div>

                <div>
                    <b>${count('Hafalan')}</b>
                    <span>Setoran hafalan</span>
                </div>

                <div>
                    <b>${fluentCount}</b>
                    <span>Hasil lancar</span>
                </div>
            </div>

            <h3>Detail perkembangan</h3>

            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Tanggal</th>
                            <th>Jenis</th>
                            <th>Surah/Ayat</th>
                            <th>Hasil</th>
                            <th>Catatan</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${rows.map(item => `
                            <tr>
                                <td>${dateFmt(item.date)}</td>
                                <td>${esc(item.kind)}</td>
                                <td>${esc(item.surah)} ${item.start}–${item.end}</td>
                                <td>${esc(item.result)}</td>
                                <td>${esc(item.note || '-')}</td>
                            </tr>
                        `).join('') || `
                            <tr>
                                <td colspan="5">
                                    Belum ada catatan pada periode ini.
                                </td>
                            </tr>
                        `}
                    </tbody>
                </table>
            </div>
        `;
    };

    const pilihSantri = () => {
        const student = findStudent(studentSelect.value);

        if (!student) toast('Pilih santri terlebih dahulu.');

        return student;
    };

    // Halaman khusus laporan: cetak, unduh PDF, dan kirim PDF ke WhatsApp.
    document.getElementById('printReport').onclick = () => {
        const student = pilihSantri();

        if (student) {
            window.open(`laporan.html?student=${student.id}&month=${monthInput.value}`, '_blank');
        }
    };

    // Pintasan: kirim ringkasan teks langsung ke WhatsApp orang tua.
    document.getElementById('sendWa').onclick = () => {
        const student = pilihSantri();

        if (!student) return;

        if (!student.phone) {
            toast('No. HP orang tua kosong. Pilih kontak secara manual di WhatsApp.');
        }

        window.open(urlWa(student.phone, susunLaporan(student, monthInput.value).teks), '_blank');
    };
}


/* ========================================
   ABSENSI
======================================== */

function setupAbsensi() {
    const tabel = document.getElementById('absensiRows');

    if (!tabel) return;

    const tanggal = document.getElementById('absensiTanggal');
    const kelas = document.getElementById('absensiKelas');
    const ringkasan = document.getElementById('absensiRingkasan');
    const simpanBtn = document.getElementById('simpanAbsensi');
    const semuaHadir = document.getElementById('semuaHadir');

    let pilihan = {};

    tanggal.value = today();

    if (!DB.absensiSiap) {
        ringkasan.textContent = 'Tabel kehadiran belum dibuat. Jalankan tambah_kehadiran.sql di Supabase, lalu muat ulang halaman.';
        simpanBtn.disabled = true;
        semuaHadir.disabled = true;
        return;
    }

    function muatPilihan() {
        pilihan = {};
        students().forEach(s => { pilihan[s.id] = ''; });

        DB.attendance
            .filter(a => a.date === tanggal.value)
            .forEach(a => { pilihan[a.studentId] = a.status; });
    }

    function hitungRingkasan() {
        const n = status => Object.values(pilihan).filter(v => v === status).length;
        const belum = Object.values(pilihan).filter(v => !v).length;

        ringkasan.textContent =
            `Hadir ${n('Hadir')} · Izin ${n('Izin')} · Sakit ${n('Sakit')} · Alpa ${n('Alpa')} · Belum dicatat ${belum}`;
    }

    function render() {
        const daftar = students()
            .filter(s => !kelas.value || s.kelas === kelas.value)
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name));

        tabel.innerHTML = daftar.map(s => `
            <tr>
                <td>${esc(s.name)}</td>
                <td>${esc(s.kelas)}</td>
                <td>
                    <select data-id="${s.id}">
                        <option value="">— belum dicatat —</option>
                        ${STATUS_HADIR.map(st => `
                            <option ${pilihan[s.id] === st ? 'selected' : ''}>${st}</option>
                        `).join('')}
                    </select>
                </td>
            </tr>
        `).join('') || '<tr><td colspan="3">Belum ada santri.</td></tr>';

        hitungRingkasan();
    }

    tabel.addEventListener('change', event => {
        const select = event.target.closest('select[data-id]');

        if (!select) return;

        pilihan[select.dataset.id] = select.value;
        hitungRingkasan();
    });

    tanggal.addEventListener('change', () => {
        if (!tanggal.value) tanggal.value = today();

        muatPilihan();
        render();
    });

    kelas.addEventListener('change', render);

    semuaHadir.addEventListener('click', () => {
        students()
            .filter(s => !kelas.value || s.kelas === kelas.value)
            .forEach(s => { pilihan[s.id] = 'Hadir'; });

        render();
    });

    simpanBtn.addEventListener('click', async () => {
        simpanBtn.disabled = true;

        const data = susunKehadiran(tanggal.value, pilihan);

        if (await run(() => simpanKehadiran(data))) {
            toast('Absensi tersimpan.');
            muatPilihan();
            render();
        }

        simpanBtn.disabled = false;
    });

    muatPilihan();
    render();
}
