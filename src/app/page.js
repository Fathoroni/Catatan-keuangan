'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

const POS_OPTIONS = [
  {
    kategori: 'Fun Money',
    tipe: 'pengeluaran',
    label: '🎉 Fun Money (Jajan)',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
  },
  {
    kategori: 'Kebutuhan',
    tipe: 'pengeluaran',
    label: '🛒 Kebutuhan',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
  },
  {
    kategori: 'Uang Masuk',
    tipe: 'pemasukan',
    label: '🟢 Uang Masuk',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  {
    kategori: 'Uang Tabungan',
    tipe: 'menabung',
    label: '🔵 Uang Tabungan',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
];

function formatRupiah(nominal) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(Number(nominal) || 0);
}

function formatShortRupiah(nominal) {
  const val = Number(nominal) || 0;
  if (val >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(val % 1_000_000 === 0 ? 0 : 1)}jt`;
  }
  if (val >= 1_000) {
    return `${Math.round(val / 1_000)}rb`;
  }
  return String(val);
}

function computeStartDateWIB(periode) {
  const now = new Date();
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibNow = new Date(now.getTime() + wibOffsetMs);

  if (periode === 'bulanan') {
    wibNow.setUTCDate(1);
  }
  wibNow.setUTCHours(0, 0, 0, 0);

  return new Date(wibNow.getTime() - wibOffsetMs).toISOString();
}

function getMonthKeyWIB(isoString) {
  if (!isoString) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(isoString));

  const year = parts.find((p) => p.type === 'year')?.value || '';
  const month = parts.find((p) => p.type === 'month')?.value || '';
  return year && month ? `${year}-${month}` : '';
}

function formatMonthLabel(monthKey) {
  if (!monthKey || monthKey === 'ALL') return 'Semua Waktu';
  const [year, month] = monthKey.split('-');
  const monthNames = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'Mei',
    'Jun',
    'Jul',
    'Agu',
    'Sep',
    'Okt',
    'Nov',
    'Des',
  ];
  const idx = parseInt(month, 10) - 1;
  return `${monthNames[idx] || month} ${year}`;
}

function formatTanggalWIB(isoString) {
  if (!isoString) return '-';
  return new Date(isoString).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function DashboardKasTunai() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');

  // Data utama
  const [transactions, setTransactions] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [savingGoals, setSavingGoals] = useState([]);
  const [startDates, setStartDates] = useState({ harian: null, bulanan: null });
  const [loadingData, setLoadingData] = useState(false);

  // State form transaksi baru
  const [selectedKategori, setSelectedKategori] = useState('Fun Money');
  const [nominalInput, setNominalInput] = useState('');
  const [deskripsiInput, setDeskripsiInput] = useState('');
  const [submittingTx, setSubmittingTx] = useState(false);

  // State form atur jatah (Fun Money / Kebutuhan)
  const [budgetKategori, setBudgetKategori] = useState('Fun Money');
  const [budgetNominal, setBudgetNominal] = useState('');
  const [budgetPeriode, setBudgetPeriode] = useState('harian');
  const [savingBudget, setSavingBudget] = useState(false);
  const [budgetNotif, setBudgetNotif] = useState('');

  // State form Target Tabungan (Saving Goals)
  const [goalNameInput, setGoalNameInput] = useState('');
  const [goalTargetInput, setGoalTargetInput] = useState('');
  const [goalInitialInput, setGoalInitialInput] = useState('');
  const [savingGoalForm, setSavingGoalForm] = useState(false);
  const [goalNotif, setGoalNotif] = useState('');
  const [depositInputs, setDepositInputs] = useState({});

  // Filter & Interaksi Grafik / Export
  const [filterPos, setFilterPos] = useState('Semua');
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [hoveredMonthKey, setHoveredMonthKey] = useState(null);
  const [exportNotif, setExportNotif] = useState('');

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchAllData = useCallback(async () => {
    if (!session) return;
    setLoadingData(true);

    setStartDates({
      harian: computeStartDateWIB('harian'),
      bulanan: computeStartDateWIB('bulanan'),
    });

    const [txRes, budgetRes, goalRes] = await Promise.all([
      supabase
        .from('kas_tunai')
        .select('*')
        .order('created_at', { ascending: false }),
      supabase
        .from('anggaran_kategori')
        .select('*')
        .order('kategori', { ascending: true }),
      supabase
        .from('target_tabungan')
        .select('*')
        .order('created_at', { ascending: true }),
    ]);

    if (!txRes.error && txRes.data) setTransactions(txRes.data);
    if (!budgetRes.error && budgetRes.data) setBudgets(budgetRes.data);
    if (!goalRes.error && goalRes.data) setSavingGoals(goalRes.data);

    setLoadingData(false);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    fetchAllData();

    const channel = supabase
      .channel('kas-tunai-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'kas_tunai' },
        () => fetchAllData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'anggaran_kategori' },
        () => fetchAllData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'target_tabungan' },
        () => fetchAllData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session, fetchAllData]);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setAuthError('Email atau password salah.');
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
  }

  async function handleAddTransaction(e) {
    e.preventDefault();
    const nominal = parseInt(nominalInput.replace(/\D/g, ''), 10);
    if (!nominal || nominal <= 0 || !deskripsiInput.trim()) return;

    const posObj =
      POS_OPTIONS.find((item) => item.kategori === selectedKategori) || POS_OPTIONS[0];

    setSubmittingTx(true);
    const { error } = await supabase.from('kas_tunai').insert([
      {
        nominal,
        kategori: posObj.kategori,
        tipe: posObj.tipe,
        deskripsi: deskripsiInput.trim(),
      },
    ]);

    if (!error) {
      setNominalInput('');
      setDeskripsiInput('');
      await fetchAllData();
    }
    setSubmittingTx(false);
  }

  async function handleDeleteTransaction(id) {
    const { error } = await supabase.from('kas_tunai').delete().eq('id', id);
    if (!error) {
      await fetchAllData();
    }
  }

  async function handleSaveBudget(e) {
    e.preventDefault();
    const nominal = parseInt(budgetNominal.replace(/\D/g, ''), 10);
    if (!nominal || nominal < 100) return;

    setSavingBudget(true);
    setBudgetNotif('');

    const { error } = await supabase.from('anggaran_kategori').upsert(
      {
        kategori: budgetKategori,
        nominal_limit: nominal,
        periode: budgetPeriode,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'kategori' }
    );

    if (!error) {
      setBudgetNominal('');
      setBudgetNotif(`Jatah ${budgetKategori} berhasil diperbarui!`);
      await fetchAllData();
      setTimeout(() => setBudgetNotif(''), 3000);
    }
    setSavingBudget(false);
  }

  async function handleDeleteBudget(kategori) {
    const { error } = await supabase
      .from('anggaran_kategori')
      .delete()
      .eq('kategori', kategori);

    if (!error) {
      setBudgetNotif(`Batas ${kategori} dihapus.`);
      await fetchAllData();
      setTimeout(() => setBudgetNotif(''), 3000);
    }
  }

  function handlePrefillBudget(kategori, existingBudget) {
    setBudgetKategori(kategori);
    if (existingBudget) {
      setBudgetNominal(String(existingBudget.nominal_limit));
      setBudgetPeriode(existingBudget.periode);
    } else {
      setBudgetNominal('');
      setBudgetPeriode(kategori === 'Fun Money' ? 'harian' : 'bulanan');
    }
  }

  async function handleAddGoal(e) {
    e.preventDefault();
    const targetVal = parseInt(goalTargetInput.replace(/\D/g, ''), 10);
    const initialVal = parseInt(goalInitialInput.replace(/\D/g, ''), 10) || 0;
    if (!goalNameInput.trim() || !targetVal || targetVal < 1000) return;

    setSavingGoalForm(true);
    setGoalNotif('');

    const status = initialVal >= targetVal ? 'tercapai' : 'aktif';
    const { error } = await supabase.from('target_tabungan').insert([
      {
        nama_target: goalNameInput.trim(),
        nominal_target: targetVal,
        nominal_terkumpul: initialVal,
        status,
      },
    ]);

    if (!error) {
      setGoalNameInput('');
      setGoalTargetInput('');
      setGoalInitialInput('');
      setGoalNotif('Target tabungan baru ditambahkan!');
      await fetchAllData();
      setTimeout(() => setGoalNotif(''), 3000);
    }
    setSavingGoalForm(false);
  }

  async function handleDepositGoal(goal) {
    const rawVal = depositInputs[goal.id] || '';
    const addAmount = parseInt(rawVal.replace(/\D/g, ''), 10);
    if (!addAmount || addAmount < 100) return;

    const newTotal = Number(goal.nominal_terkumpul) + addAmount;
    const newStatus = newTotal >= Number(goal.nominal_target) ? 'tercapai' : 'aktif';

    await Promise.all([
      supabase
        .from('target_tabungan')
        .update({
          nominal_terkumpul: newTotal,
          status: newStatus,
          updated_at: new Date().toISOString(),
        })
        .eq('id', goal.id),
      supabase.from('kas_tunai').insert([
        {
          nominal: addAmount,
          kategori: 'Uang Tabungan',
          tipe: 'menabung',
          deskripsi: `Tabungan: ${goal.nama_target}`,
        },
      ]),
    ]);

    setDepositInputs((prev) => ({ ...prev, [goal.id]: '' }));
    setGoalNotif(`+${formatRupiah(addAmount)} disetor ke ${goal.nama_target}!`);
    await fetchAllData();
    setTimeout(() => setGoalNotif(''), 3000);
  }

  async function handleDeleteGoal(id) {
    const { error } = await supabase.from('target_tabungan').delete().eq('id', id);
    if (!error) {
      await fetchAllData();
    }
  }

  // Daftar bulan unik dari riwayat transaksi
  const availableMonths = useMemo(() => {
    const set = new Set();
    for (const tx of transactions) {
      const mKey = getMonthKeyWIB(tx.created_at);
      if (mKey) set.add(mKey);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [transactions]);

  // Transaksi berdasarkan filter bulan terpilih
  const monthScopedTransactions = useMemo(() => {
    if (selectedMonth === 'ALL') return transactions;
    return transactions.filter((tx) => getMonthKeyWIB(tx.created_at) === selectedMonth);
  }, [transactions, selectedMonth]);

  // Transaksi berdasarkan filter bulan + filter pos kategori
  const filteredTransactions = useMemo(() => {
    if (filterPos === 'Semua') return monthScopedTransactions;
    return monthScopedTransactions.filter((tx) => tx.kategori === filterPos);
  }, [monthScopedTransactions, filterPos]);

  // Data Agregat Bulanan untuk Grafik Tren Arus Kas (maksimal 6 bulan terakhir)
  const monthlyTrendData = useMemo(() => {
    const map = {};
    for (const tx of transactions) {
      const mKey = getMonthKeyWIB(tx.created_at);
      if (!mKey) continue;
      if (!map[mKey]) {
        map[mKey] = {
          monthKey: mKey,
          label: formatMonthLabel(mKey),
          masuk: 0,
          fun: 0,
          kebutuhan: 0,
          tabungan: 0,
        };
      }
      const val = Number(tx.nominal) || 0;
      if (tx.tipe === 'pemasukan') {
        map[mKey].masuk += val;
      } else if (tx.tipe === 'menabung') {
        map[mKey].tabungan += val;
      } else if (tx.tipe === 'pengeluaran') {
        if (tx.kategori === 'Fun Money') map[mKey].fun += val;
        else map[mKey].kebutuhan += val;
      }
    }

    const sortedAsc = Object.values(map).sort((a, b) =>
      a.monthKey.localeCompare(b.monthKey)
    );
    return sortedAsc.slice(-6);
  }, [transactions]);

  const activeMonthItem = useMemo(() => {
    if (monthlyTrendData.length === 0) return null;
    if (hoveredMonthKey) {
      const found = monthlyTrendData.find((m) => m.monthKey === hoveredMonthKey);
      if (found) return found;
    }
    return monthlyTrendData[monthlyTrendData.length - 1];
  }, [monthlyTrendData, hoveredMonthKey]);

  // Data Proporsi Alokasi Dana (Donut Chart) berdasarkan bulan terpilih
  const allocationBreakdown = useMemo(() => {
    let fun = 0;
    let kebutuhan = 0;
    let tabungan = 0;

    for (const tx of monthScopedTransactions) {
      const val = Number(tx.nominal) || 0;
      if (tx.tipe === 'menabung') {
        tabungan += val;
      } else if (tx.tipe === 'pengeluaran') {
        if (tx.kategori === 'Fun Money') fun += val;
        else kebutuhan += val;
      }
    }

    const total = fun + kebutuhan + tabungan;
    const items = [
      {
        label: 'Fun Money (Jajan)',
        value: fun,
        color: '#f59e0b',
        dotClass: 'bg-amber-500',
        pct: total > 0 ? Math.round((fun / total) * 100) : 0,
      },
      {
        label: 'Kebutuhan',
        value: kebutuhan,
        color: '#e11d48',
        dotClass: 'bg-rose-600',
        pct: total > 0 ? Math.round((kebutuhan / total) * 100) : 0,
      },
      {
        label: 'Uang Tabungan',
        value: tabungan,
        color: '#0284c7',
        dotClass: 'bg-sky-600',
        pct: total > 0 ? Math.round((tabungan / total) * 100) : 0,
      },
    ];

    return { total, items };
  }, [monthScopedTransactions]);

  // Fungsi Export Laporan Excel / CSV
  function handleExportCSV() {
    if (filteredTransactions.length === 0) {
      setExportNotif('Tidak ada data transaksi pada filter ini untuk diunduh.');
      setTimeout(() => setExportNotif(''), 3000);
      return;
    }

    const escapeCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const headers = [
      'No',
      'Tanggal (WIB)',
      'Pos Kategori',
      'Tipe',
      'Keterangan',
      'Nominal (Rp)',
    ];

    let sumMasuk = 0;
    let sumFun = 0;
    let sumKebutuhan = 0;
    let sumTabungan = 0;

    const rows = filteredTransactions.map((tx, index) => {
      const val = Number(tx.nominal) || 0;
      if (tx.tipe === 'pemasukan') sumMasuk += val;
      else if (tx.tipe === 'menabung') sumTabungan += val;
      else if (tx.tipe === 'pengeluaran') {
        if (tx.kategori === 'Fun Money') sumFun += val;
        else sumKebutuhan += val;
      }

      return [
        index + 1,
        formatTanggalWIB(tx.created_at),
        tx.kategori,
        tx.tipe,
        tx.deskripsi,
        val,
      ]
        .map(escapeCell)
        .join(',');
    });

    const summaryRows = [
      '',
      [escapeCell('RINGKASAN LAPORAN'), escapeCell(formatMonthLabel(selectedMonth))].join(','),
      [escapeCell('Total Uang Masuk'), '', '', '', '', sumMasuk].join(','),
      [escapeCell('Total Fun Money (Jajan)'), '', '', '', '', sumFun].join(','),
      [escapeCell('Total Kebutuhan'), '', '', '', '', sumKebutuhan].join(','),
      [escapeCell('Total Uang Tabungan'), '', '', '', '', sumTabungan].join(','),
      [
        escapeCell('Selisih Bersih Periode Ini'),
        '',
        '',
        '',
        '',
        sumMasuk - sumFun - sumKebutuhan - sumTabungan,
      ].join(','),
    ];

    const csvContent =
      '\uFEFF' + [headers.map(escapeCell).join(','), ...rows, ...summaryRows].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const periodSlug = selectedMonth === 'ALL' ? 'semua-waktu' : selectedMonth;
    const posSlug = filterPos === 'Semua' ? 'semua-pos' : filterPos.toLowerCase().replace(/\s+/g, '-');

    link.href = url;
    link.setAttribute('download', `laporan-kas-tunai-${periodSlug}-${posSlug}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setExportNotif(`Berhasil mengunduh ${filteredTransactions.length} baris laporan!`);
    setTimeout(() => setExportNotif(''), 3500);
  }

  // Kalkulasi ringkasan saldo keseluruhan
  let totalUangMasuk = 0;
  let totalPengeluaran = 0;
  let totalUangTabungan = 0;

  for (const tx of transactions) {
    const val = Number(tx.nominal) || 0;
    if (tx.tipe === 'pemasukan') totalUangMasuk += val;
    else if (tx.tipe === 'pengeluaran') totalPengeluaran += val;
    else if (tx.tipe === 'menabung') totalUangTabungan += val;
  }

  const sisaKasTunai = totalUangMasuk - totalPengeluaran - totalUangTabungan;

  // Kalkulasi pemakaian anggaran Fun Money & Kebutuhan
  const targetCategories = ['Fun Money', 'Kebutuhan'];
  const budgetCards = targetCategories.map((kat) => {
    const found = budgets.find((b) => b.kategori === kat);
    const limit = found ? Number(found.nominal_limit) : 0;
    const periode = found ? found.periode : kat === 'Fun Money' ? 'harian' : 'bulanan';
    const startIso = startDates[periode];

    const terpakai = startIso
      ? transactions
          .filter(
            (tx) =>
              tx.tipe === 'pengeluaran' &&
              tx.kategori === kat &&
              tx.created_at >= startIso
          )
          .reduce((sum, tx) => sum + (Number(tx.nominal) || 0), 0)
      : 0;

    const sisa = limit - terpakai;
    const persentase = limit > 0 ? Math.min(Math.round((terpakai / limit) * 100), 100) : 0;
    const isOver = limit > 0 && terpakai > limit;
    const isWarning = limit > 0 && !isOver && terpakai >= limit * 0.8;

    return {
      kategori: kat,
      found,
      limit,
      periode,
      terpakai,
      sisa,
      persentase,
      isOver,
      isWarning,
    };
  });

  // Parameter SVG Bar Chart
  const maxTrendValue = useMemo(() => {
    let maxVal = 0;
    for (const m of monthlyTrendData) {
      maxVal = Math.max(maxVal, m.masuk, m.fun, m.kebutuhan, m.tabungan);
    }
    return maxVal > 0 ? maxVal : 100000;
  }, [monthlyTrendData]);

  // Parameter SVG Donut Chart
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let cumulativeOffset = 0;

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
        Memuat aplikasi...
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">Kas Tunai</h1>
          <p className="text-sm text-slate-500 mt-1 mb-6">
            Masuk untuk mengelola catatan, jatah anggaran, dan target tabungan.
          </p>

          {authError && (
            <div className="mb-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {authError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@email.com"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-xl transition"
            >
              Masuk
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center font-bold text-sm">
              Rp
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight">Kas Tunai</h1>
              <p className="text-[11px] text-slate-500">Terhubung Bot Telegram</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCSV}
              className="text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-3 py-1.5 rounded-lg transition flex items-center gap-1.5"
            >
              <span>📥</span>
              <span>Export Excel/CSV</span>
            </button>

            <button
              onClick={handleLogout}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 transition"
            >
              Keluar
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {exportNotif && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-800 flex items-center justify-between">
            <span>{exportNotif}</span>
          </div>
        )}

        {/* Ringkasan Saldo 4 Kartu */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-sm">
            <p className="text-xs text-slate-300">Sisa Kas Tunai</p>
            <p className="text-lg sm:text-xl font-bold mt-1 tracking-tight">
              {formatRupiah(sisaKasTunai)}
            </p>
            <p className="text-[11px] text-slate-400 mt-2">Uang fisik tersedia</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-slate-500">Uang Tabungan</p>
            <p className="text-lg sm:text-xl font-bold text-sky-700 mt-1 tracking-tight">
              {formatRupiah(totalUangTabungan)}
            </p>
            <p className="text-[11px] text-slate-400 mt-2">Tersimpan di rekening</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-slate-500">Total Uang Masuk</p>
            <p className="text-lg sm:text-xl font-bold text-emerald-700 mt-1 tracking-tight">
              {formatRupiah(totalUangMasuk)}
            </p>
            <p className="text-[11px] text-slate-400 mt-2">Akumulasi pemasukan</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
            <p className="text-xs text-slate-500">Total Pengeluaran</p>
            <p className="text-lg sm:text-xl font-bold text-rose-700 mt-1 tracking-tight">
              {formatRupiah(totalPengeluaran)}
            </p>
            <p className="text-[11px] text-slate-400 mt-2">Fun Money & Kebutuhan</p>
          </div>
        </section>

        {/* Grafik Tren Arus Kas & Proporsi Alokasi Dana */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                📊 Grafik Tren Arus Kas & Alokasi Dana
              </h2>
              <p className="text-xs text-slate-500">
                Visualisasi perbandingan pemasukan, pengeluaran, dan tabungan.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="ALL">Semua Waktu</option>
                {availableMonths.map((mKey) => (
                  <option key={mKey} value={mKey}>
                    {formatMonthLabel(mKey)}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={handleExportCSV}
                className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-xl transition"
              >
                Unduh CSV
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Kolom Kiri (2/3): Grouped Bar Chart Tren Bulanan */}
            <div className="lg:col-span-2 border border-slate-200 rounded-xl p-4 bg-slate-50/40 flex flex-col justify-between">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="text-xs font-bold text-slate-800">
                  Tren 6 Bulan Terakhir
                </span>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
                    Masuk
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
                    Fun Money
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" />
                    Kebutuhan
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-sky-500 inline-block" />
                    Tabungan
                  </span>
                </div>
              </div>

              {monthlyTrendData.length === 0 ? (
                <div className="h-48 flex items-center justify-center text-xs text-slate-400">
                  Belum ada data transaksi untuk ditampilkan pada grafik.
                </div>
              ) : (
                <>
                  {/* Detail Bulan Aktif / Disorot */}
                  {activeMonthItem && (
                    <div className="mb-3 p-2.5 rounded-lg bg-white border border-slate-200/80 grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                      <div className="col-span-2 sm:col-span-1 flex items-center font-bold text-slate-800">
                        {activeMonthItem.label}
                      </div>
                      <div>
                        <span className="text-slate-400 block">Masuk</span>
                        <span className="font-semibold text-emerald-700">
                          {formatRupiah(activeMonthItem.masuk)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Fun Money</span>
                        <span className="font-semibold text-amber-700">
                          {formatRupiah(activeMonthItem.fun)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Kebutuhan</span>
                        <span className="font-semibold text-rose-700">
                          {formatRupiah(activeMonthItem.kebutuhan)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Tabungan</span>
                        <span className="font-semibold text-sky-700">
                          {formatRupiah(activeMonthItem.tabungan)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* SVG Grouped Bar Chart */}
                  <div className="w-full overflow-x-auto">
                    <svg
                      viewBox="0 0 560 210"
                      className="w-full h-52 min-w-[360px] select-none"
                    >
                      {/* Gridlines & Y-axis labels */}
                      {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
                        const y = 175 - ratio * 150;
                        const labelVal = Math.round(maxTrendValue * ratio);
                        return (
                          <g key={idx}>
                            <line
                              x1="48"
                              y1={y}
                              x2="545"
                              y2={y}
                              stroke="#e2e8f0"
                              strokeDasharray={ratio === 0 ? '0' : '3 3'}
                              strokeWidth="1"
                            />
                            <text
                              x="42"
                              y={y + 3.5}
                              textAnchor="end"
                              fontSize="9.5"
                              fill="#64748b"
                            >
                              {formatShortRupiah(labelVal)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Bars per Month */}
                      {monthlyTrendData.map((m, idx) => {
                        const groupCount = monthlyTrendData.length;
                        const plotWidth = 490;
                        const slotWidth = plotWidth / groupCount;
                        const centerX = 52 + slotWidth * idx + slotWidth / 2;
                        const barW = Math.min(12, Math.floor((slotWidth - 16) / 4));
                        const totalBarsW = barW * 4 + 6;
                        const startX = centerX - totalBarsW / 2;

                        const bars = [
                          { val: m.masuk, fill: '#10b981' },
                          { val: m.fun, fill: '#f59e0b' },
                          { val: m.kebutuhan, fill: '#f43f5e' },
                          { val: m.tabungan, fill: '#0ea5e9' },
                        ];

                        const isSelected = activeMonthItem?.monthKey === m.monthKey;

                        return (
                          <g
                            key={m.monthKey}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredMonthKey(m.monthKey)}
                            onClick={() => setHoveredMonthKey(m.monthKey)}
                          >
                            {isSelected && (
                              <rect
                                x={centerX - slotWidth / 2 + 4}
                                y="18"
                                width={slotWidth - 8}
                                height="162"
                                rx="6"
                                fill="#f1f5f9"
                              />
                            )}

                            {bars.map((b, bIdx) => {
                              const barH = Math.max(
                                b.val > 0 ? 3 : 0,
                                Math.round((b.val / maxTrendValue) * 150)
                              );
                              const bx = startX + bIdx * (barW + 2);
                              const by = 175 - barH;
                              return (
                                <rect
                                  key={bIdx}
                                  x={bx}
                                  y={by}
                                  width={barW}
                                  height={barH}
                                  rx="2"
                                  fill={b.fill}
                                />
                              );
                            })}

                            <text
                              x={centerX}
                              y="194"
                              textAnchor="middle"
                              fontSize="10"
                              fontWeight={isSelected ? '700' : '500'}
                              fill={isSelected ? '#0f172a' : '#64748b'}
                            >
                              {m.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </>
              )}
            </div>

            {/* Kolom Kanan (1/3): Donut Chart Komposisi Alokasi Dana */}
            <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/40 flex flex-col justify-between">
              <div>
                <h3 className="text-xs font-bold text-slate-800">
                  Komposisi Alokasi Dana
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Periode: {formatMonthLabel(selectedMonth)}
                </p>
              </div>

              <div className="my-3 flex items-center justify-center">
                <svg viewBox="0 0 140 140" className="w-36 h-36">
                  <circle
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="transparent"
                    stroke="#e2e8f0"
                    strokeWidth="16"
                  />
                  {allocationBreakdown.total > 0 &&
                    allocationBreakdown.items.map((item, idx) => {
                      const segmentLen =
                        (item.value / allocationBreakdown.total) * circumference;
                      const strokeDasharray = `${segmentLen} ${circumference - segmentLen}`;
                      const strokeDashoffset = -cumulativeOffset;
                      cumulativeOffset += segmentLen;

                      if (item.value <= 0) return null;

                      return (
                        <circle
                          key={idx}
                          cx="70"
                          cy="70"
                          r={radius}
                          fill="transparent"
                          stroke={item.color}
                          strokeWidth="16"
                          strokeDasharray={strokeDasharray}
                          strokeDashoffset={strokeDashoffset}
                          transform="rotate(-90 70 70)"
                        />
                      );
                    })}

                  <text
                    x="70"
                    y="66"
                    textAnchor="middle"
                    fontSize="9"
                    fill="#64748b"
                  >
                    Total Keluar/Simpan
                  </text>
                  <text
                    x="70"
                    y="81"
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill="#0f172a"
                  >
                    {formatShortRupiah(allocationBreakdown.total)}
                  </text>
                </svg>
              </div>

              <div className="space-y-2">
                {allocationBreakdown.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${item.dotClass}`}
                      />
                      <span className="text-slate-700 truncate">{item.label}</span>
                    </div>
                    <div className="text-right shrink-0 ml-2">
                      <span className="font-semibold text-slate-900">
                        {formatRupiah(item.value)}
                      </span>
                      <span className="text-[11px] text-slate-400 ml-1">
                        ({item.pct}%)
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Target Tabungan (Saving Goals) */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                🎯 Target Tabungan (Saving Goals)
              </h2>
              <p className="text-xs text-slate-500">
                Tetapkan tujuan tabungan dan setor dana langsung dari sini atau lewat Telegram.
              </p>
            </div>
            {goalNotif && (
              <span className="text-xs font-medium text-sky-700 bg-sky-50 border border-sky-200 px-3 py-1 rounded-full">
                {goalNotif}
              </span>
            )}
          </div>

          {savingGoals.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
              {savingGoals.map((goal) => {
                const terkumpul = Number(goal.nominal_terkumpul) || 0;
                const target = Number(goal.nominal_target) || 0;
                const pct =
                  target > 0 ? Math.min(Math.round((terkumpul / target) * 100), 100) : 0;
                const isDone = terkumpul >= target;

                return (
                  <div
                    key={goal.id}
                    className="border border-slate-200 rounded-xl p-4 bg-slate-50/60 flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-900">
                            {goal.nama_target}
                          </span>
                          <span
                            className={`text-[11px] px-2 py-0.5 rounded-full border ${
                              isDone
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-sky-50 text-sky-700 border-sky-200'
                            }`}
                          >
                            {isDone ? '✅ Tercapai' : '🔵 Berjalan'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteGoal(goal.id)}
                          className="text-xs text-slate-400 hover:text-rose-600"
                        >
                          Hapus
                        </button>
                      </div>

                      <p className="text-xs text-slate-600 mt-1.5">
                        Terkumpul <span className="font-semibold">{formatRupiah(terkumpul)}</span>{' '}
                        dari {formatRupiah(target)} ({pct}%)
                      </p>

                      <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden mt-2.5">
                        <div
                          className={`h-full transition-all duration-300 ${
                            isDone ? 'bg-emerald-600' : 'bg-sky-600'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-slate-200/70">
                      <input
                        type="number"
                        min="100"
                        value={depositInputs[goal.id] || ''}
                        onChange={(e) =>
                          setDepositInputs((prev) => ({
                            ...prev,
                            [goal.id]: e.target.value,
                          }))
                        }
                        placeholder="Nominal setor (Rp)"
                        className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600"
                      />
                      <button
                        type="button"
                        onClick={() => handleDepositGoal(goal)}
                        className="shrink-0 px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg transition"
                      >
                        + Setor
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <form
            onSubmit={handleAddGoal}
            className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nama Target
              </label>
              <input
                type="text"
                required
                value={goalNameInput}
                onChange={(e) => setGoalNameInput(e.target.value)}
                placeholder="Contoh: Dana Darurat"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nominal Target (Rp)
              </label>
              <input
                type="number"
                min="1000"
                required
                value={goalTargetInput}
                onChange={(e) => setGoalTargetInput(e.target.value)}
                placeholder="Contoh: 3000000"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Saldo Awal (Opsional)
              </label>
              <input
                type="number"
                min="0"
                value={goalInitialInput}
                onChange={(e) => setGoalInitialInput(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={savingGoalForm}
              className="w-full py-2 px-4 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-sm font-medium rounded-xl transition"
            >
              {savingGoalForm ? 'Menyimpan...' : '+ Buat Target'}
            </button>
          </form>
        </section>

        {/* Monitoring & Pengaturan Jatah Anggaran */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Jatah & Batas Pengeluaran
              </h2>
              <p className="text-xs text-slate-500">
                Pantau sisa jatah Fun Money (jajan) dan Kebutuhan secara otomatis.
              </p>
            </div>
            {budgetNotif && (
              <span className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
                {budgetNotif}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            {budgetCards.map((card) => {
              const barColor = card.isOver
                ? 'bg-rose-600'
                : card.isWarning
                ? 'bg-amber-500'
                : 'bg-emerald-600';

              return (
                <div
                  key={card.kategori}
                  className="border border-slate-200 rounded-xl p-4 bg-slate-50/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">
                          {card.kategori === 'Fun Money'
                            ? '🎉 Fun Money (Jajan)'
                            : '🛒 Kebutuhan'}
                        </span>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 capitalize">
                          {card.periode}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {card.limit > 0
                          ? `Terpakai ${formatRupiah(card.terpakai)} dari ${formatRupiah(card.limit)}`
                          : 'Belum ada jatah yang diatur'}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handlePrefillBudget(card.kategori, card.found)}
                        className="text-xs font-medium text-slate-700 hover:text-slate-900 underline"
                      >
                        Atur
                      </button>
                      {card.limit > 0 && (
                        <button
                          type="button"
                          onClick={() => handleDeleteBudget(card.kategori)}
                          className="text-xs text-rose-500 hover:text-rose-700"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden mt-3">
                    <div
                      className={`h-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${card.persentase}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs mt-2">
                    <span className="text-slate-500">
                      {card.limit > 0 ? `${card.persentase}% terpakai` : '-'}
                    </span>
                    {card.limit > 0 && (
                      <span
                        className={`font-semibold ${
                          card.isOver
                            ? 'text-rose-600'
                            : card.isWarning
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {card.isOver
                          ? `Over ${formatRupiah(Math.abs(card.sisa))}`
                          : `Sisa ${formatRupiah(card.sisa)}`}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleSaveBudget}
            className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Pilih Pos
              </label>
              <select
                value={budgetKategori}
                onChange={(e) => {
                  const val = e.target.value;
                  setBudgetKategori(val);
                  setBudgetPeriode(val === 'Fun Money' ? 'harian' : 'bulanan');
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="Fun Money">Fun Money (Jajan)</option>
                <option value="Kebutuhan">Kebutuhan</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nominal Jatah (Rp)
              </label>
              <input
                type="number"
                min="100"
                required
                value={budgetNominal}
                onChange={(e) => setBudgetNominal(e.target.value)}
                placeholder="Contoh: 15000"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Siklus Reset
              </label>
              <select
                value={budgetPeriode}
                onChange={(e) => setBudgetPeriode(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="harian">Harian (Reset tiap 00.00)</option>
                <option value="bulanan">Bulanan (Reset tiap tgl 1)</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={savingBudget}
              className="w-full py-2 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-medium rounded-xl transition"
            >
              {savingBudget ? 'Menyimpan...' : 'Simpan Jatah'}
            </button>
          </form>
        </section>

        {/* Grid Bawah: Form Catat Transaksi + Riwayat */}
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 h-fit">
            <h2 className="text-base font-bold text-slate-900 mb-1">
              Catat Transaksi
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              Input manual selain lewat bot Telegram.
            </p>

            <form onSubmit={handleAddTransaction} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Pos Kategori
                </label>
                <select
                  value={selectedKategori}
                  onChange={(e) => setSelectedKategori(e.target.value)}
                  className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  {POS_OPTIONS.map((opt) => (
                    <option key={opt.kategori} value={opt.kategori}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nominal (Rp)
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={nominalInput}
                  onChange={(e) => setNominalInput(e.target.value)}
                  placeholder="15000"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Keterangan
                </label>
                <input
                  type="text"
                  required
                  value={deskripsiInput}
                  onChange={(e) => setDeskripsiInput(e.target.value)}
                  placeholder="Contoh: Beli es kopi susu"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={submittingTx}
                className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-medium rounded-xl transition"
              >
                {submittingTx ? 'Menyimpan...' : '+ Simpan Transaksi'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Riwayat Transaksi
                </h2>
                <p className="text-[11px] text-slate-500">
                  Menampilkan {filteredTransactions.length} catatan ({formatMonthLabel(selectedMonth)})
                </p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {['Semua', 'Fun Money', 'Kebutuhan', 'Uang Masuk', 'Uang Tabungan'].map(
                  (tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setFilterPos(tab)}
                      className={`text-xs px-2.5 py-1 rounded-lg border transition ${
                        filterPos === tab
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {tab}
                    </button>
                  )
                )}
              </div>
            </div>

            {loadingData ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Memuat data transaksi...
              </p>
            ) : filteredTransactions.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Belum ada catatan transaksi pada filter ini.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredTransactions.map((tx) => {
                  const matchedPos = POS_OPTIONS.find(
                    (p) => p.kategori === tx.kategori
                  );
                  const badgeStyle = matchedPos
                    ? matchedPos.badgeClass
                    : 'bg-slate-100 text-slate-700 border-slate-200';

                  const amountColor =
                    tx.tipe === 'pemasukan'
                      ? 'text-emerald-700'
                      : tx.tipe === 'menabung'
                      ? 'text-sky-700'
                      : 'text-slate-900';

                  const prefix =
                    tx.tipe === 'pemasukan'
                      ? '+'
                      : tx.tipe === 'menabung'
                      ? '→ '
                      : '-';

                  return (
                    <div
                      key={tx.id}
                      className="py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${badgeStyle}`}
                          >
                            {tx.kategori}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {formatTanggalWIB(tx.created_at)}
                          </span>
                        </div>
                        <p className="text-sm font-medium text-slate-800 truncate mt-1">
                          {tx.deskripsi}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className={`text-sm font-bold ${amountColor}`}>
                          {prefix}
                          {formatRupiah(tx.nominal)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeleteTransaction(tx.id)}
                          title="Hapus transaksi"
                          className="text-xs text-slate-400 hover:text-rose-600 px-1.5 py-1 rounded transition"
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}