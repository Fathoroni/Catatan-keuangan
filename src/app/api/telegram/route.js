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

const POS_MAP = {
  fm: { kategori: 'Fun Money', tipe: 'pengeluaran', badge: '🎉 FUN MONEY (JAJAN)', btn: '🎉 Fun Money' },
  kb: { kategori: 'Kebutuhan', tipe: 'pengeluaran', badge: '🛒 KEBUTUHAN', btn: '🛒 Kebutuhan' },
  um: { kategori: 'Uang Masuk', tipe: 'pemasukan', badge: '🟢 UANG MASUK', btn: '🟢 Uang Masuk' },
  tb: { kategori: 'Uang Tabungan', tipe: 'menabung', badge: '🔵 UANG TABUNGAN', btn: '🔵 Tabungan' },
};

function getBadgeByKategori(kategori) {
  const found = Object.values(POS_MAP).find((p) => p.kategori === kategori);
  return found ? found.badge : '🛒 KEBUTUHAN';
}

function formatRupiah(nominal) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(Number(nominal) || 0);
}

function renderProgressBar(terkumpul, target) {
  const pct = target > 0 ? Math.min(Math.round((terkumpul / target) * 100), 100) : 0;
  const filled = Math.round(pct / 10);
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  return `${bar} ${pct}%`;
}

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

function mapKeywordToCategory(keyword) {
  const k = keyword.toLowerCase();
  if (/(fun|jajan|kopi|hiburan|main)/.test(k)) return 'Fun Money';
  if (/(kebutuhan|belanja|bulanan|bensin|pokok|wajib|lain)/.test(k)) return 'Kebutuhan';
  return null;
}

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

// Bangun tombol Inline Keyboard (pindah pos & batal instan)
function buildTxInlineKeyboard(txId, currentKategori) {
  const switchButtons = Object.entries(POS_MAP)
    .filter(([, val]) => val.kategori !== currentKategori)
    .map(([code, val]) => ({
      text: val.btn,
      callback_data: `mov:${txId}:${code}`,
    }));

  return {
    inline_keyboard: [
      switchButtons,
      [{ text: '🗑️ Batalkan Transaksi', callback_data: `del:${txId}` }],
    ],
  };
}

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

  return { kategori, periode: budget.periode, labelPeriode, limit, terpakai, sisa };
}

async function buildBudgetAlertText(kategori, tipe) {
  if (tipe !== 'pengeluaran') return '';
  const status = await checkCategoryBudgetStatus(kategori);
  if (!status) return '';

  if (status.sisa < 0) {
    return (
      `\n\n🚨 *PERINGATAN OVER LIMIT!*\n` +
      `Jatah *${status.kategori}* ${status.labelPeriode} (${formatRupiah(status.limit)}) terlewati *${formatRupiah(Math.abs(status.sisa))}*!`
    );
  }
  if (status.sisa <= status.limit * 0.2) {
    return (
      `\n\n⚠️ *Jatah Hampir Habis!*\n` +
      `Sisa jatah *${status.kategori}* ${status.labelPeriode} tinggal *${formatRupiah(status.sisa)}* dari ${formatRupiah(status.limit)}.`
    );
  }
  return (
    `\n\n🛡️ *Jatah ${status.kategori} (${status.periode}):*\n` +
    `Terpakai ${formatRupiah(status.terpakai)} / ${formatRupiah(status.limit)} (Sisa *${formatRupiah(status.sisa)}*)`
  );
}

// Cocokkan otomatis transaksi tabungan dengan Target Tabungan yang aktif
async function syncSavingGoalByKeyword(textKeyword, amountToAdd) {
  const { data: goals } = await supabaseAdmin
    .from('target_tabungan')
    .select('*')
    .eq('status', 'aktif');

  if (!goals || goals.length === 0) return '';

  const lowerText = textKeyword.toLowerCase();
  const matchedGoal = goals.find((g) => lowerText.includes(g.nama_target.toLowerCase()));
  if (!matchedGoal) return '';

  const newTotal = Number(matchedGoal.nominal_terkumpul) + Number(amountToAdd);
  const targetVal = Number(matchedGoal.nominal_target);
  const newStatus = newTotal >= targetVal ? 'tercapai' : 'aktif';

  await supabaseAdmin
    .from('target_tabungan')
    .update({
      nominal_terkumpul: newTotal,
      status: newStatus,
      updated_at: new Date().toISOString(),
    })
    .eq('id', matchedGoal.id);

  const statusNote = newStatus === 'tercapai' ? ' 🎉 *TARGET TERCAPAI!*' : '';
  return (
    `\n\n🎯 *Progres Target "${matchedGoal.nama_target}":*${statusNote}\n` +
    `${formatRupiah(newTotal)} / ${formatRupiah(targetVal)}\n` +
    `${renderProgressBar(newTotal, targetVal)}`
  );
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

  return { nominal, kategori, tipe, deskripsi, isFallback: true };
}

async function sendTelegramMessage(chatId, text, parseMode = 'Markdown', replyMarkup = null) {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const payload = { chat_id: chatId, text };
  if (parseMode) payload.parse_mode = parseMode;
  if (replyMarkup) payload.reply_markup = replyMarkup;

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function editTelegramMessage(chatId, messageId, text, replyMarkup = null) {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/editMessageText`;
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'Markdown',
    reply_markup: replyMarkup || { inline_keyboard: [] },
  };

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function answerCallbackQuery(callbackQueryId, text = '') {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  });
}

// Handler khusus saat pengguna menekan tombol Inline Keyboard
async function handleCallbackQuery(callbackQuery) {
  const chatId = callbackQuery.message?.chat?.id;
  const messageId = callbackQuery.message?.message_id;
  const data = callbackQuery.data || '';

  if (String(chatId) !== String(process.env.TELEGRAM_CHAT_ID)) {
    await answerCallbackQuery(callbackQuery.id, '⛔ Akses ditolak.');
    return;
  }

  const [action, txId, targetCode] = data.split(':');

  // Aksi 1: Batalkan & Hapus Transaksi Instan
  if (action === 'del' && txId) {
    const { data: existing } = await supabaseAdmin
      .from('kas_tunai')
      .select('*')
      .eq('id', txId)
      .maybeSingle();

    if (!existing) {
      await answerCallbackQuery(callbackQuery.id, 'Transaksi sudah dihapus sebelumnya.');
      await editTelegramMessage(chatId, messageId, '🗑️ *Transaksi ini sudah dihapus.*');
      return;
    }

    await supabaseAdmin.from('kas_tunai').delete().eq('id', txId);
    await answerCallbackQuery(callbackQuery.id, '🗑️ Transaksi dibatalkan!');
    await editTelegramMessage(
      chatId,
      messageId,
      `🗑️ *Transaksi Dibatalkan!*\n\n~${existing.deskripsi} (${formatRupiah(existing.nominal)})~`
    );
    return;
  }

  // Aksi 2: Koreksi Pindah Pos Kategori Instan
  if (action === 'mov' && txId && POS_MAP[targetCode]) {
    const targetPos = POS_MAP[targetCode];

    const { data: updatedTx, error } = await supabaseAdmin
      .from('kas_tunai')
      .update({ kategori: targetPos.kategori, tipe: targetPos.tipe })
      .eq('id', txId)
      .select()
      .single();

    if (error || !updatedTx) {
      await answerCallbackQuery(callbackQuery.id, 'Transaksi tidak ditemukan.');
      return;
    }

    const budgetAlert = await buildBudgetAlertText(updatedTx.kategori, updatedTx.tipe);
    const updatedKeyboard = buildTxInlineKeyboard(updatedTx.id, updatedTx.kategori);

    await answerCallbackQuery(callbackQuery.id, `Dipindah ke ${updatedTx.kategori}`);
    await editTelegramMessage(
      chatId,
      messageId,
      `✅ *Tercatat di Kas Tunai!* _(Dikoreksi)_\n\n${targetPos.badge}\n*Nominal:* ${formatRupiah(updatedTx.nominal)}\n*Keterangan:* ${updatedTx.deskripsi}${budgetAlert}`,
      updatedKeyboard
    );
  }
}

export async function POST(req) {
  let chatId = null;

  try {
    const body = await req.json();

    // Tangani klik tombol Inline Keyboard terlebih dahulu
    if (body.callback_query) {
      await handleCallbackQuery(body.callback_query);
      return NextResponse.json({ ok: true });
    }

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
          '*Catat Transaksi Cepat:*\n' +
          '• _Beli es kopi susu 15rb_ (Fun Money)\n' +
          '• _Isi bensin 20rb_ (Kebutuhan)\n' +
          '• _Dapat bayaran desain 500rb_ (Uang Masuk)\n' +
          '• _Nabung Dana Darurat 50rb_ (Uang Tabungan)\n\n' +
          '*Target Tabungan (Saving Goals):*\n' +
          '• `/target` — Lihat progres semua target\n' +
          '• `/target buat Dana Darurat 3jt` — Buat target baru\n' +
          '• `/target isi Dana Darurat 100rb` — Setor ke target\n' +
          '• `/hapustarget Dana Darurat` — Hapus target\n\n' +
          '*Jatah Anggaran & Lainnya:*\n' +
          '• `/limit` | `/limit fun 15rb` | `/limit kebutuhan 500rb bulanan`\n' +
          '• `/saldo` — Cek rincian saldo per pos\n' +
          '• `/hapus` — Batalkan transaksi terakhir'
      );
      return NextResponse.json({ ok: true });
    }

    // 2. Perintah /target (Lihat, Buat, atau Isi Target Tabungan)
    if (command === '/target' || command.startsWith('/target ')) {
      const arg = userText.slice(7).trim();

      // Tampilkan semua daftar target tabungan
      if (!arg) {
        const { data: goals, error } = await supabaseAdmin
          .from('target_tabungan')
          .select('*')
          .order('created_at', { ascending: true });

        if (error) throw new Error(`Database Error: ${error.message}`);

        if (!goals || goals.length === 0) {
          await sendTelegramMessage(
            chatId,
            '🎯 Belum ada target tabungan yang dibuat.\n\n' +
              'Contoh cara membuat:\n' +
              '• `/target buat Dana Darurat 3jt`\n' +
              '• `/target buat Upgrade Laptop 5jt`'
          );
          return NextResponse.json({ ok: true });
        }

        const lines = ['🎯 *Daftar Target Tabunganmu*\n'];
        for (const g of goals) {
          const terkumpul = Number(g.nominal_terkumpul) || 0;
          const target = Number(g.nominal_target) || 0;
          const ikon = terkumpul >= target ? '✅' : '🔵';
          lines.push(
            `${ikon} *${g.nama_target}*\n` +
              `   ${formatRupiah(terkumpul)} / ${formatRupiah(target)}\n` +
              `   \`${renderProgressBar(terkumpul, target)}\``
          );
        }

        await sendTelegramMessage(chatId, lines.join('\n\n'));
        return NextResponse.json({ ok: true });
      }

      // Buat target tabungan baru: /target buat <nama> <nominal>
      if (arg.toLowerCase().startsWith('buat ')) {
        const rest = arg.slice(5).trim();
        const { bestMatch, nominal } = extractNominal(rest);
        const namaTarget = bestMatch ? rest.replace(bestMatch, '').trim() : '';

        if (!namaTarget || !bestMatch || nominal < 1000) {
          await sendTelegramMessage(
            chatId,
            '⚠️ Format belum tepat. Contoh:\n`/target buat Dana Darurat 3jt`'
          );
          return NextResponse.json({ ok: true });
        }

        const { error } = await supabaseAdmin.from('target_tabungan').insert([
          {
            nama_target: namaTarget,
            nominal_target: nominal,
            nominal_terkumpul: 0,
            status: 'aktif',
          },
        ]);

        if (error) throw new Error(`Database Error: ${error.message}`);

        await sendTelegramMessage(
          chatId,
          `🎯 *Target Tabungan Dibuat!*\n\n` +
            `*Target:* ${namaTarget}\n` +
            `*Nominal:* ${formatRupiah(nominal)}\n\n` +
            `_Ketik "Nabung ${namaTarget} 50rb" kapan saja untuk menambah progresnya._`
        );
        return NextResponse.json({ ok: true });
      }

      // Tambah saldo ke target: /target isi <nama> <nominal>
      if (arg.toLowerCase().startsWith('isi ')) {
        const rest = arg.slice(4).trim();
        const { bestMatch, nominal } = extractNominal(rest);
        const keyword = bestMatch ? rest.replace(bestMatch, '').trim() : '';

        if (!keyword || !bestMatch || nominal < 100) {
          await sendTelegramMessage(
            chatId,
            '⚠️ Format belum tepat. Contoh:\n`/target isi Dana Darurat 100rb`'
          );
          return NextResponse.json({ ok: true });
        }

        const { data: matchedGoals } = await supabaseAdmin
          .from('target_tabungan')
          .select('*')
          .ilike('nama_target', `%${keyword}%`)
          .limit(1);

        if (!matchedGoals || matchedGoals.length === 0) {
          await sendTelegramMessage(
            chatId,
            `⚠️ Target tabungan dengan nama *"${keyword}"* tidak ditemukan. Ketik \`/target\` untuk melihat daftar target.`
          );
          return NextResponse.json({ ok: true });
        }

        const goal = matchedGoals[0];
        const newTotal = Number(goal.nominal_terkumpul) + nominal;
        const targetVal = Number(goal.nominal_target);
        const newStatus = newTotal >= targetVal ? 'tercapai' : 'aktif';

        await supabaseAdmin
          .from('target_tabungan')
          .update({
            nominal_terkumpul: newTotal,
            status: newStatus,
            updated_at: new Date().toISOString(),
          })
          .eq('id', goal.id);

        // Catat otomatis ke tabel kas_tunai sebagai Uang Tabungan
        const { data: insertedTx } = await supabaseAdmin
          .from('kas_tunai')
          .insert([
            {
              nominal,
              kategori: 'Uang Tabungan',
              tipe: 'menabung',
              deskripsi: `Tabungan: ${goal.nama_target}`,
            },
          ])
          .select()
          .single();

        const statusDone = newStatus === 'tercapai' ? '\n🎉 *SELAMAT! TARGET TERCAPAI!*' : '';
        const keyboard = insertedTx
          ? buildTxInlineKeyboard(insertedTx.id, 'Uang Tabungan')
          : null;

        await sendTelegramMessage(
          chatId,
          `🔵 *Setoran Target Berhasil!*\n\n` +
            `*Target:* ${goal.nama_target}\n` +
            `*Setoran:* +${formatRupiah(nominal)}\n` +
            `*Terkumpul:* ${formatRupiah(newTotal)} / ${formatRupiah(targetVal)}\n` +
            `\`${renderProgressBar(newTotal, targetVal)}\`${statusDone}`,
          'Markdown',
          keyboard
        );
        return NextResponse.json({ ok: true });
      }

      await sendTelegramMessage(
        chatId,
        'ℹ️ Gunakan perintah:\n' +
          '• `/target` — Lihat daftar target\n' +
          '• `/target buat [Nama] [Nominal]`\n' +
          '• `/target isi [Nama] [Nominal]`'
      );
      return NextResponse.json({ ok: true });
    }

    // 3. Perintah /hapustarget
    if (command.startsWith('/hapustarget')) {
      const keyword = userText.slice(12).trim();
      if (!keyword) {
        await sendTelegramMessage(
          chatId,
          '⚠️ Sebutkan nama target yang ingin dihapus, contoh: `/hapustarget Dana Darurat`'
        );
        return NextResponse.json({ ok: true });
      }

      const { data: matchedGoals } = await supabaseAdmin
        .from('target_tabungan')
        .select('*')
        .ilike('nama_target', `%${keyword}%`)
        .limit(1);

      if (!matchedGoals || matchedGoals.length === 0) {
        await sendTelegramMessage(chatId, `⚠️ Target *"${keyword}"* tidak ditemukan.`);
        return NextResponse.json({ ok: true });
      }

      await supabaseAdmin.from('target_tabungan').delete().eq('id', matchedGoals[0].id);
      await sendTelegramMessage(
        chatId,
        `🗑️ Target tabungan *${matchedGoals[0].nama_target}* telah dihapus.`
      );
      return NextResponse.json({ ok: true });
    }

    // 4. Perintah /limit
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
              'Contoh:\n' +
              '• `/limit fun 15rb`\n' +
              '• `/limit kebutuhan 500rb bulanan`'
          );
          return NextResponse.json({ ok: true });
        }

        const lines = ['🎯 *Status Jatah Anggaranmu*\n'];
        for (const b of budgets) {
          const status = await checkCategoryBudgetStatus(b.kategori);
          if (!status) continue;

          const ikon =
            status.sisa < 0 ? '🚨' : status.sisa <= status.limit * 0.2 ? '⚠️' : '🟢';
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
          '⚠️ Format belum tepat. Contoh:\n• `/limit fun 15rb`\n• `/limit kebutuhan 500rb bulanan`'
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
        `✅ *Jatah Anggaran Disimpan!*\n\n*Pos:* ${kategori}\n*Batas:* ${formatRupiah(nominal)} / ${periode}`
      );
      return NextResponse.json({ ok: true });
    }

    // 5. Perintah /hapuslimit
    if (command.startsWith('/hapuslimit')) {
      const arg = userText.slice(11).trim();
      const kategori = mapKeywordToCategory(arg);

      if (!kategori) {
        await sendTelegramMessage(
          chatId,
          '⚠️ Contoh: `/hapuslimit fun` atau `/hapuslimit kebutuhan`'
        );
        return NextResponse.json({ ok: true });
      }

      await supabaseAdmin.from('anggaran_kategori').delete().eq('kategori', kategori);
      await sendTelegramMessage(chatId, `🗑️ Batas anggaran untuk *${kategori}* telah dihapus.`);
      return NextResponse.json({ ok: true });
    }

    // 6. Perintah /saldo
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
        if (item.tipe === 'pemasukan') totalUangMasuk += nilai;
        else if (item.tipe === 'menabung') totalUangTabungan += nilai;
        else if (item.tipe === 'pengeluaran') {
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

    // 7. Perintah /hapus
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
      await supabaseAdmin.from('kas_tunai').delete().eq('id', lastTx.id);

      await sendTelegramMessage(
        chatId,
        `🗑️ *Transaksi Terakhir Dihapus!*\n\n` +
          `*Nominal:* ${formatRupiah(lastTx.nominal)}\n` +
          `*Keterangan:* ${lastTx.deskripsi}\n` +
          `*Pos:* ${lastTx.kategori}`
      );
      return NextResponse.json({ ok: true });
    }

    // 8. Pencatatan Transaksi Otomatis + Inline Keyboard Koreksi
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

    const { data: insertedTx, error: dbError } = await supabaseAdmin
      .from('kas_tunai')
      .insert([
        {
          nominal: parsed.nominal,
          kategori: parsed.kategori,
          tipe: parsed.tipe,
          deskripsi: cleanDeskripsi,
        },
      ])
      .select()
      .single();

    if (dbError || !insertedTx) {
      throw new Error(`Database Error: ${dbError?.message || 'Gagal menyimpan data'}`);
    }

    const badge = getBadgeByKategori(parsed.kategori);
    const budgetAlert = await buildBudgetAlertText(parsed.kategori, parsed.tipe);
    const goalProgress =
      parsed.kategori === 'Uang Tabungan'
        ? await syncSavingGoalByKeyword(`${userText} ${cleanDeskripsi}`, parsed.nominal)
        : '';

    const modeNote = parsed.isFallback ? '\n_⚡ Dicatat via mode cepat_' : '';
    const inlineKeyboard = buildTxInlineKeyboard(insertedTx.id, parsed.kategori);

    await sendTelegramMessage(
      chatId,
      `✅ *Tercatat di Kas Tunai!*\n\n${badge}\n*Nominal:* ${formatRupiah(parsed.nominal)}\n*Keterangan:* ${cleanDeskripsi}${budgetAlert}${goalProgress}${modeNote}`,
      'Markdown',
      inlineKeyboard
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