import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.8-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
];

function formatRupiah(nominal) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(Number(nominal) || 0);
}

// Menghitung awal hari atau awal bulan berdasarkan zona waktu WIB (UTC+7)
function getStartDateWIB(periode) {
  const now = new Date();
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibNow = new Date(now.getTime() + wibOffsetMs);

  if (periode === 'bulanan') {
    wibNow.setUTCDate(1);
  }
  wibNow.setUTCHours(0, 0, 0, 0);

  return new Date(wibNow.getTime() - wibOffsetMs).toISOString();
}

// Pemetaan kata kunci perintah /limit ke kategori baku
function mapKeywordToCategory(keyword) {
  const k = keyword.toLowerCase();
  if (/(fun|jajan|kopi|hiburan|main)/.test(k)) return 'Fun Money';
  if (/(kebutuhan|belanja|bulanan|bensin|pokok|wajib|lain)/.test(k)) return 'Kebutuhan';
  return null;
}

// Ekstraksi angka nominal (mendukung format 15rb, 15k, 1.5jt, 15000)
function extractNominal(text) {
  const regex = /(\d+(?:[.,]\d+)?)\s*(jt|juta|rb|ribu|k)?\b/gi;
  const matches = [...text.matchAll(regex)];
  let bestMatch = null;
  let nominal = 0;

  for (const m of matches) {
    const rawNum = m[1];
    const unit = (m[2] || '').toLowerCase();
    let val = 0;

    if (unit === 'jt' || unit === 'juta') {
      val = Math.round(parseFloat(rawNum.replace(',', '.')) * 1_000_000);
    } else if (unit === 'rb' || unit === 'ribu' || unit === 'k') {
      val = Math.round(parseFloat(rawNum.replace(',', '.')) * 1_000);
    } else {
      val = parseInt(rawNum.replace(/[.,]/g, ''), 10);
    }

    if (val >= 100 && (!bestMatch || unit || val > nominal)) {
      bestMatch = m[0];
      nominal = val;
    }
  }

  return { bestMatch, nominal };
}

// Hitung status pemakaian anggaran per kategori
async function checkCategoryBudgetStatus(kategori) {
  const { data: budget } = await supabaseAdmin
    .from('anggaran_kategori')
    .select('*')
    .eq('kategori', kategori)
    .maybeSingle();

  if (!budget) return null;

  const startIso = getStartDateWIB(budget.periode);
  const { data: txs } = await supabaseAdmin
    .from('kas_tunai')
    .select('nominal')
    .eq('tipe', 'pengeluaran')
    .eq('kategori', kategori)
    .gte('created_at', startIso);

  const terpakai = (txs || []).reduce((sum, item) => sum + (Number(item.nominal) || 0), 0);
  const limit = Number(budget.nominal_limit) || 0;
  const sisa = limit - terpakai;
  const labelPeriode = budget.periode === 'bulanan' ? 'bulan ini' : 'hari ini';

  return {
    kategori,
    periode: budget.periode,
    labelPeriode,
    limit,
    terpakai,
    sisa,
  };
}

async function parseWithGeminiFallback(prompt) {
  for (const modelName of GEMINI_MODELS) {
    try {
      const model = genAI.getGenerativeModel({ model: modelName });
      const result = await model.generateContent(prompt);
      const rawResponse = result.response.text().replace(/```json|```/g, '').trim();
      return JSON.parse(rawResponse);
    } catch (error) {
      console.warn(`Model ${modelName} dilewati (${error?.status || error?.message})`);
    }
  }
  return null;
}

// Parser lokal cadangan jika server AI Google sedang padat
function parseTransactionLocally(text) {
  const { bestMatch, nominal } = extractNominal(text);

  if (!bestMatch || nominal < 100) {
    return { error: 'invalid' };
  }

  const lower = text.toLowerCase();
  let tipe = 'pengeluaran';
  let kategori = 'Kebutuhan';

  if (/\b(nabung|tabung|tabungan|seabank|bibit|invest|rekening|simpan)\b/i.test(lower)) {
    tipe = 'menabung';
    kategori = 'Uang Tabungan';
  } else if (/\b(dapat|terima|gaji|bayaran|pemasukan|bonus|fee|cair|masuk)\b/i.test(lower)) {
    tipe = 'pemasukan';
    kategori = 'Uang Masuk';
  } else if (
    /\b(jajan|kopi|es|boba|cemilan|snack|nonton|bioskop|game|netflix|spotify|hangout|nongkrong|cafe|roti|teh|bakso|mie|seblak|gorengan)\b/i.test(
      lower
    )
  ) {
    tipe = 'pengeluaran';
    kategori = 'Fun Money';
  }

  const cleanedDesc = text
    .replace(bestMatch, '')
    .replace(/[*_`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const deskripsi = cleanedDesc
    ? cleanedDesc.charAt(0).toUpperCase() + cleanedDesc.slice(1)
    : kategori;

  return {
    nominal,
    kategori,
    tipe,
    deskripsi,
    isFallback: true,
  };
}

async function sendTelegramMessage(chatId, text, parseMode = 'Markdown') {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const payload = {
    chat_id: chatId,
    text: text,
  };

  if (parseMode) {
    payload.parse_mode = parseMode;
  }

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function POST(req) {
  let chatId = null;

  try {
    const body = await req.json();

    if (!body.message || !body.message.text) {
      return NextResponse.json({ ok: true });
    }

    chatId = body.message.chat.id;
    const userText = body.message.text.trim();
    const command = userText.toLowerCase();

    if (String(chatId) !== String(process.env.TELEGRAM_CHAT_ID)) {
      await sendTelegramMessage(chatId, '⛔ Akses ditolak. Bot ini bersifat pribadi.');
      return NextResponse.json({ ok: true });
    }

    // 1. Perintah /start
    if (command === '/start') {
      await sendTelegramMessage(
        chatId,
        '👋 Halo! Bot Kas Tunai siap.\n\n' +
          '*Pos Kategori Otomatis:*\n' +
          '• 🟢 *Uang Masuk* — _Dapat bayaran desain 500rb_\n' +
          '• 🎉 *Fun Money* — _Beli es kopi susu 15rb_\n' +
          '• 🛒 *Kebutuhan* — _Isi bensin 20rb / Belanja bulanan 150rb_\n' +
          '• 🔵 *Uang Tabungan* — _Nabung ke SeaBank 50rb_\n\n' +
          '*Atur Jatah / Limit Pengeluaran:*\n' +
          '• `/limit` — Cek semua jatah & sisa anggaran\n' +
          '• `/limit fun 15rb` — Set jatah Fun Money harian\n' +
          '• `/limit kebutuhan 500rb bulanan` — Set jatah Kebutuhan bulanan\n' +
          '• `/hapuslimit fun` — Hapus batas kategori\n\n' +
          '*Perintah lainnya:*\n' +
          '• `/saldo` — Cek rincian saldo per pos\n' +
          '• `/hapus` — Batalkan transaksi terakhir'
      );
      return NextResponse.json({ ok: true });
    }

    // 2. Perintah /limit
    if (command === '/limit' || command.startsWith('/limit ')) {
      const arg = userText.slice(6).trim();

      if (!arg) {
        const { data: budgets, error: budgetErr } = await supabaseAdmin
          .from('anggaran_kategori')
          .select('*')
          .order('kategori', { ascending: true });

        if (budgetErr) throw new Error(`Database Error: ${budgetErr.message}`);

        if (!budgets || budgets.length === 0) {
          await sendTelegramMessage(
            chatId,
            'ℹ️ Belum ada jatah anggaran yang diatur.\n\n' +
              'Contoh cara mengatur:\n' +
              '• `/limit fun 15rb` *(jatah jajan harian)*\n' +
              '• `/limit kebutuhan 500rb bulanan` *(jatah kebutuhan bulanan)*'
          );
          return NextResponse.json({ ok: true });
        }

        let lines = ['🎯 *Status Jatah Anggaranmu*\n'];

        for (const b of budgets) {
          const status = await checkCategoryBudgetStatus(b.kategori);
          if (!status) continue;

          const ikon =
            status.sisa < 0
              ? '🚨'
              : status.sisa <= status.limit * 0.2
              ? '⚠️'
              : '🟢';

          const ketSisa =
            status.sisa < 0
              ? `Over ${formatRupiah(Math.abs(status.sisa))}`
              : `Sisa ${formatRupiah(status.sisa)}`;

          lines.push(
            `${ikon} *${status.kategori}* _(${status.periode})_\n` +
              `   Terpakai: ${formatRupiah(status.terpakai)} / ${formatRupiah(status.limit)} (${ketSisa})`
          );
        }

        await sendTelegramMessage(chatId, lines.join('\n\n'));
        return NextResponse.json({ ok: true });
      }

      const periode = arg.toLowerCase().includes('bulanan') ? 'bulanan' : 'harian';
      const { bestMatch, nominal } = extractNominal(arg);
      const kategori = mapKeywordToCategory(arg);

      if (!kategori || !bestMatch || nominal < 100) {
        await sendTelegramMessage(
          chatId,
          '⚠️ Format belum tepat. Gunakan format:\n' +
            '`/limit [fun/kebutuhan] [nominal] [harian/bulanan]`\n\n' +
            '*Contoh:*\n' +
            '• `/limit fun 15rb`\n' +
            '• `/limit kebutuhan 500rb bulanan`'
        );
        return NextResponse.json({ ok: true });
      }

      const { error: upsertErr } = await supabaseAdmin
        .from('anggaran_kategori')
        .upsert(
          {
            kategori,
            nominal_limit: nominal,
            periode,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'kategori' }
        );

      if (upsertErr) throw new Error(`Database Error: ${upsertErr.message}`);

      await sendTelegramMessage(
        chatId,
        `✅ *Jatah Anggaran Disimpan!*\n\n` +
          `*Pos:* ${kategori}\n` +
          `*Batas:* ${formatRupiah(nominal)} / ${periode}`
      );
      return NextResponse.json({ ok: true });
    }

    // 3. Perintah /hapuslimit
    if (command.startsWith('/hapuslimit')) {
      const arg = userText.slice(11).trim();
      const kategori = mapKeywordToCategory(arg);

      if (!kategori) {
        await sendTelegramMessage(
          chatId,
          '⚠️ Sebutkan pos yang ingin dihapus batasnya, contoh: `/hapuslimit fun` atau `/hapuslimit kebutuhan`'
        );
        return NextResponse.json({ ok: true });
      }

      await supabaseAdmin.from('anggaran_kategori').delete().eq('kategori', kategori);
      await sendTelegramMessage(chatId, `🗑️ Batas anggaran untuk *${kategori}* telah dihapus.`);
      return NextResponse.json({ ok: true });
    }

    // 4. Perintah /saldo
    if (command === '/saldo') {
      const { data, error: fetchError } = await supabaseAdmin
        .from('kas_tunai')
        .select('nominal, tipe, kategori');

      if (fetchError) throw new Error(`Database Error: ${fetchError.message}`);

      let totalUangMasuk = 0;
      let totalFunMoney = 0;
      let totalKebutuhan = 0;
      let totalPengeluaranLain = 0;
      let totalUangTabungan = 0;

      for (const item of data || []) {
        const nilai = Number(item.nominal) || 0;
        if (item.tipe === 'pemasukan') {
          totalUangMasuk += nilai;
        } else if (item.tipe === 'menabung') {
          totalUangTabungan += nilai;
        } else if (item.tipe === 'pengeluaran') {
          if (item.kategori === 'Fun Money') totalFunMoney += nilai;
          else if (item.kategori === 'Kebutuhan') totalKebutuhan += nilai;
          else totalPengeluaranLain += nilai;
        }
      }

      const totalSemuaPengeluaran = totalFunMoney + totalKebutuhan + totalPengeluaranLain;
      const sisaKasTunai = totalUangMasuk - totalSemuaPengeluaran - totalUangTabungan;

      await sendTelegramMessage(
        chatId,
        `📊 *Ringkasan Saldo per Pos*\n\n` +
          `💵 *Sisa Kas Tunai:* ${formatRupiah(sisaKasTunai)}\n` +
          `🏦 *Uang Tabungan:* ${formatRupiah(totalUangTabungan)}\n` +
          `───────────────\n` +
          `🟢 Uang Masuk: ${formatRupiah(totalUangMasuk)}\n` +
          `🎉 Fun Money (Jajan): ${formatRupiah(totalFunMoney)}\n` +
          `🛒 Kebutuhan: ${formatRupiah(totalKebutuhan)}` +
          (totalPengeluaranLain > 0
            ? `\n📦 Pengeluaran Lama: ${formatRupiah(totalPengeluaranLain)}`
            : '')
      );
      return NextResponse.json({ ok: true });
    }

    // 5. Perintah /hapus
    if (command === '/hapus') {
      const { data: latestData, error: findError } = await supabaseAdmin
        .from('kas_tunai')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1);

      if (findError) throw new Error(`Database Error: ${findError.message}`);

      if (!latestData || latestData.length === 0) {
        await sendTelegramMessage(chatId, 'ℹ️ Belum ada data transaksi yang bisa dihapus.');
        return NextResponse.json({ ok: true });
      }

      const lastTx = latestData[0];

      const { error: deleteError } = await supabaseAdmin
        .from('kas_tunai')
        .delete()
        .eq('id', lastTx.id);

      if (deleteError) throw new Error(`Gagal menghapus data: ${deleteError.message}`);

      await sendTelegramMessage(
        chatId,
        `🗑️ *Transaksi Terakhir Dihapus!*\n\n` +
          `*Nominal:* ${formatRupiah(lastTx.nominal)}\n` +
          `*Keterangan:* ${lastTx.deskripsi}\n` +
          `*Pos:* ${lastTx.kategori}`
      );
      return NextResponse.json({ ok: true });
    }

    // 6. Pencatatan Transaksi Otomatis
    const prompt = `
    Kamu adalah sistem backend pencatat keuangan kas tunai fisik. Ekstrak pesan pengguna menjadi JSON murni tanpa markdown.
    
    Format JSON wajib:
    {
      "nominal": angka integer (contoh: 15000),
      "kategori": "Uang Masuk" | "Fun Money" | "Kebutuhan" | "Uang Tabungan",
      "tipe": "pemasukan" | "pengeluaran" | "menabung",
      "deskripsi": "deskripsi singkat dan rapi"
    }

    Aturan Logika Pemilihan Pos:
    - "Uang Masuk" (tipe: "pemasukan"): Semua uang masuk, gaji, bayaran desain, bonus, atau pendapatan.
    - "Fun Money" (tipe: "pengeluaran"): Uang jajan, kopi, camilan, minuman kekinian, nongkrong, game, atau hiburan.
    - "Kebutuhan" (tipe: "pengeluaran"): Belanja bulanan, bahan pokok, bensin, parkir, makan utama harian, pulsa, kuota, obat, atau keperluan rumah tangga.
    - "Uang Tabungan" (tipe: "menabung"): Memindahkan uang ke tabungan, rekening bank, atau investasi.
    - Jika pesan tidak mengandung transaksi keuangan sama sekali, kembalikan: {"error": "invalid"}

    Pesan pengguna: "${userText}"
    `;

    let parsed = await parseWithGeminiFallback(prompt);
    if (!parsed) {
      parsed = parseTransactionLocally(userText);
    }

    if (parsed.error) {
      await sendTelegramMessage(
        chatId,
        '⚠️ Pesan tidak dikenali sebagai transaksi. Sertakan keterangan dan nominal uangnya (contoh: _Beli kopi 15rb_).'
      );
      return NextResponse.json({ ok: true });
    }

    const cleanDeskripsi = String(parsed.deskripsi || '').replace(/[*_`[\]]/g, '').trim();

    const { error: dbError } = await supabaseAdmin.from('kas_tunai').insert([
      {
        nominal: parsed.nominal,
        kategori: parsed.kategori,
        tipe: parsed.tipe,
        deskripsi: cleanDeskripsi,
      },
    ]);

    if (dbError) {
      throw new Error(`Database Error: ${dbError.message}`);
    }

    const badge =
      parsed.kategori === 'Uang Masuk'
        ? '🟢 UANG MASUK'
        : parsed.kategori === 'Uang Tabungan'
        ? '🔵 UANG TABUNGAN'
        : parsed.kategori === 'Fun Money'
        ? '🎉 FUN MONEY (JAJAN)'
        : '🛒 KEBUTUHAN';

    // Cek peringatan limit otomatis jika transaksi berupa pengeluaran
    let budgetAlert = '';
    if (parsed.tipe === 'pengeluaran') {
      const status = await checkCategoryBudgetStatus(parsed.kategori);
      if (status) {
        if (status.sisa < 0) {
          budgetAlert =
            `\n\n🚨 *PERINGATAN OVER LIMIT!*\n` +
            `Jatah *${status.kategori}* ${status.labelPeriode} (${formatRupiah(status.limit)}) sudah terlewati sebesar *${formatRupiah(Math.abs(status.sisa))}*!`;
        } else if (status.sisa <= status.limit * 0.2) {
          budgetAlert =
            `\n\n⚠️ *Jatah Hampir Habis!*\n` +
            `Sisa jatah *${status.kategori}* ${status.labelPeriode} tinggal *${formatRupiah(status.sisa)}* dari ${formatRupiah(status.limit)}.`;
        } else {
          budgetAlert =
            `\n\n🛡️ *Jatah ${status.kategori} (${status.periode}):*\n` +
            `Terpakai ${formatRupiah(status.terpakai)} / ${formatRupiah(status.limit)} (Sisa *${formatRupiah(status.sisa)}*)`;
        }
      }
    }

    const modeNote = parsed.isFallback ? '\n_⚡ Dicatat via mode cepat_' : '';

    await sendTelegramMessage(
      chatId,
      `✅ *Tercatat di Kas Tunai!*\n\n${badge}\n*Nominal:* ${formatRupiah(parsed.nominal)}\n*Keterangan:* ${cleanDeskripsi}${budgetAlert}${modeNote}`
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Webhook Error:', error);

    if (chatId) {
      const errorDetail = error?.message || String(error);
      await sendTelegramMessage(chatId, `⚠️ Terjadi Error pada Server:\n\n${errorDetail}`, null);
    }

    return NextResponse.json({ ok: true });
  }
}