'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import {
  Wallet,
  PiggyBank,
  ArrowUpRight,
  ArrowDownRight,
  Trash2,
  LogOut,
  Lock,
} from 'lucide-react';

export default function DashboardPage() {
  const [session, setSession] = useState(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');

  const [transactions, setTransactions] = useState([]);
  const [loadingData, setLoadingData] = useState(false);

  // Format Rupiah
  const formatRupiah = (angka) => {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      minimumFractionDigits: 0,
    }).format(angka);
  };

  // Ambil data transaksi dari Supabase
  const fetchTransactions = useCallback(async () => {
    setLoadingData(true);
    const { data, error } = await supabase
      .from('kas_tunai')
      .select('*')
      .order('created_at', { ascending: false });

    if (!error && data) {
      setTransactions(data);
    }
    setLoadingData(false);
  }, []);

  // Cek sesi login saat halaman dibuka
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setLoadingAuth(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Aktifkan Realtime listener jika sudah login
  useEffect(() => {
    if (!session) return;

    fetchTransactions();

    const channel = supabase
      .channel('kas_tunai_changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'kas_tunai' },
        () => {
          fetchTransactions();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session, fetchTransactions]);

  // Fungsi Login
  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError('');
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) setAuthError('Email atau password salah.');
  };

  // Fungsi Hapus Transaksi
  const handleDelete = async (id) => {
    const konfirmasi = window.confirm('Yakin ingin menghapus transaksi ini?');
    if (!konfirmasi) return;

    await supabase.from('kas_tunai').delete().eq('id', id);
    fetchTransactions();
  };

  // Kalkulasi Sisa Tunai & Total Tabungan
  let totalKas = 0;
  let totalTabungan = 0;

  transactions.forEach((item) => {
    if (item.tipe === 'pemasukan') {
      totalKas += item.nominal;
    } else if (item.tipe === 'pengeluaran') {
      totalKas -= item.nominal;
    } else if (item.tipe === 'menabung') {
      totalKas -= item.nominal; // Uang fisik berkurang dari dompet
      totalTabungan += item.nominal; // Saldo tabungan bertambah
    }
  });

  if (loadingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600">
        Memuat sistem...
      </div>
    );
  }

  // TAMPILAN LOGIN JIKA BELUM MASUK
  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
          <div className="flex items-center justify-center w-12 h-12 rounded-xl bg-emerald-100 text-emerald-600 mb-4 mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-bold text-center text-slate-800 mb-1">
            Kas Tunai Pribadi
          </h1>
          <p className="text-sm text-center text-slate-500 mb-6">
            Masuk untuk memantau arus kas dan tabunganmu
          </p>

          {authError && (
            <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-600 text-sm text-center">
              {authError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-800"
                placeholder="email@kamu.com"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-800"
                placeholder="••••••••"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold transition"
            >
              Masuk ke Dashboard
            </button>
          </form>
        </div>
      </div>
    );
  }

  // TAMPILAN UTAMA DASHBOARD
  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-slate-800">Dashboard Kas Tunai</h1>
            <p className="text-xs text-slate-500">Terhubung Real-Time dengan Telegram Bot</p>
          </div>
          <button
            onClick={() => supabase.auth.signOut()}
            className="flex items-center gap-1.5 text-sm text-slate-600 hover:text-red-600 px-3 py-1.5 rounded-lg hover:bg-slate-100 transition"
          >
            <LogOut className="w-4 h-4" />
            <span>Keluar</span>
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-6 space-y-6">
        {/* Kartu Ringkasan */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Kartu Sisa Tunai */}
          <div className="bg-gradient-to-br from-emerald-600 to-emerald-700 rounded-2xl p-6 text-white shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <span className="text-emerald-100 text-sm font-medium">Sisa Kas Tunai</span>
              <div className="p-2 bg-white/15 rounded-lg">
                <Wallet className="w-5 h-5" />
              </div>
            </div>
            <div className="text-3xl font-bold tracking-tight">
              {formatRupiah(totalKas)}
            </div>
            <p className="text-xs text-emerald-100 mt-2">Uang fisik tersedia di dompet</p>
          </div>

          {/* Kartu Total Tabungan */}
          <div className="bg-gradient-to-br from-blue-600 to-blue-700 rounded-2xl p-6 text-white shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <span className="text-blue-100 text-sm font-medium">Total Tabungan</span>
              <div className="p-2 bg-white/15 rounded-lg">
                <PiggyBank className="w-5 h-5" />
              </div>
            </div>
            <div className="text-3xl font-bold tracking-tight">
              {formatRupiah(totalTabungan)}
            </div>
            <p className="text-xs text-blue-100 mt-2">Aset tersimpan di rekening bank</p>
          </div>
        </div>

        {/* Daftar Riwayat Transaksi */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="font-semibold text-slate-800">Riwayat Transaksi</h2>
            <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
              {transactions.length} catatan
            </span>
          </div>

          {loadingData && transactions.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-sm">Memuat data...</div>
          ) : transactions.length === 0 ? (
            <div className="p-10 text-center text-slate-500 text-sm">
              Belum ada transaksi. Coba kirim pesan ke bot Telegram kamu!
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {transactions.map((trx) => {
                const isMasuk = trx.tipe === 'pemasukan';
                const isTabung = trx.tipe === 'menabung';

                return (
                  <li
                    key={trx.id}
                    className="px-6 py-4 flex items-center justify-between hover:bg-slate-50 transition"
                  >
                    <div className="flex items-center gap-3.5">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          isMasuk
                            ? 'bg-emerald-100 text-emerald-600'
                            : isTabung
                            ? 'bg-blue-100 text-blue-600'
                            : 'bg-red-100 text-red-600'
                        }`}
                      >
                        {isMasuk ? (
                          <ArrowUpRight className="w-5 h-5" />
                        ) : isTabung ? (
                          <PiggyBank className="w-5 h-5" />
                        ) : (
                          <ArrowDownRight className="w-5 h-5" />
                        )}
                      </div>
                      <div>
                        <p className="font-semibold text-slate-800 text-sm sm:text-base">
                          {trx.deskripsi}
                        </p>
                        <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                          <span>{trx.kategori}</span>
                          <span>•</span>
                          <span>
                            {new Date(trx.created_at).toLocaleDateString('id-ID', {
                              day: 'numeric',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <span
                        className={`font-bold text-sm sm:text-base ${
                          isMasuk
                            ? 'text-emerald-600'
                            : isTabung
                            ? 'text-blue-600'
                            : 'text-red-600'
                        }`}
                      >
                        {isMasuk ? '+' : isTabung ? '' : '-'}
                        {formatRupiah(trx.nominal)}
                      </span>
                      <button
                        onClick={() => handleDelete(trx.id)}
                        title="Hapus transaksi"
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </main>
    </div>
  );
}