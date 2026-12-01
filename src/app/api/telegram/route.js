import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Daftar model berurutan dari utama ke cadangan yang lebih ringan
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

// 1. Pemanggil Gemini dengan perpindahan otomatis antar-model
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
  return null; // Kembalikan null jika semua model AI sedang padat
}

// 2. Parser lokal otomatis (cadangan 0-detik jika semua server AI padat)
function parseTransactionLocally(text) {
  const regex = /(\d+(?:[.,]\d+)?)\s*(jt|juta|rb|ribu|k)?\b/gi;
  const matches = [...text.matchAll(regex)];

  if (matches.length === 0) {
    return { error: 'invalid' };
  }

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

    // Prioritaskan angka yang punya satuan (rb/k/jt) atau nilai terbesar >= 100
    if (val >= 100 && (!bestMatch || unit || val > nominal)) {
      bestMatch = m[0];
      nominal = val;
    }
  }

  if (!bestMatch || nominal < 100) {
    return { error: 'invalid' };
  }

  const lower = text.toLowerCase();
  let tipe = 'pengeluaran';
  let kategori = 'Lainnya';

  if (/\b(nabung|tabung|seabank|bibit|invest|rekening|simpan)\b/i.test(lower)) {
    tipe = 'menabung';
    kategori = 'Tabungan & Investasi';
  } else if (/\b(dapat|terima|gaji|bayaran|pemasukan|bonus|fee|cair|masuk)\b/i.test(lower)) {
    tipe = 'pemasukan';
    kategori = 'Pemasukan';
  } else if (/\b(kopi|makan|minum|nasi|es|jajan|ayam|bakso|mie|sarapan|roti|teh|galon|warung|cafe)\b/i.test(lower)) {
    kategori = 'Makanan & Minuman';
  } else if (/\b(bensin|pertalite|pertamax|parkir|ojek|gojek|grab|maxim|tol|servis|oli)\b/i.test(lower)) {
    kategori = 'Transportasi';
  } else if (/\b(obat|dokter|apotek|klinik|vitamin|sakit)\b/i.test(lower)) {
    kategori = 'Kesehatan';
  } else if (/\b(nonton|bioskop|game|netflix|spotify|hangout|main)\b/i.test(lower)) {
    kategori = 'Hiburan';
  } else if (/\b(beli|baju|celana|sepatu|shopee|tokopedia|sabun|skincare|paket|pulsa|kuota)\b/i.test(lower)) {
    kategori = 'Belanja';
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

    if (command === '/start') {
      await sendTelegramMessage(
        chatId,
        '👋 Halo! Bot Kas Tunai siap.\n\n' +
          '*Cara catat transaksi:*\n' +
          '• _Beli es kopi susu 18rb_\n' +
          '• _Nabung ke SeaBank 50rb_\n' +
          '• _Dapat bayaran desain 500rb_\n\n' +
          '*Perintah cepat:*\n' +
          '• `/saldo` — Cek sisa kas tunai & tabungan\n' +
          '• `/hapus` — Batalkan transaksi terakhir'
      );
      return NextResponse.json({ ok: true });
    }

    if (command === '/saldo') {
      const { data, error: fetchError } = await supabaseAdmin
        .from('kas_tunai')
        .select('nominal, tipe');

      if (fetchError) throw new Error(`Database Error: ${fetchError.message}`);

      let totalPemasukan = 0;
      let totalPengeluaran = 0;
      let totalTabungan = 0;

      for (const item of data || []) {
        const nilai = Number(item.nominal) || 0;
        if (item.tipe === 'pemasukan') totalPemasukan += nilai;
        else if (item.tipe === 'pengeluaran') totalPengeluaran += nilai;
        else if (item.tipe === 'menabung') totalTabungan += nilai;
      }

      const sisaKasTunai = totalPemasukan - totalPengeluaran - totalTabungan;

      await sendTelegramMessage(
        chatId,
        `📊 *Ringkasan Saldo Kas Tunai*\n\n` +
          `💵 *Sisa Kas Tunai:* ${formatRupiah(sisaKasTunai)}\n` +
          `🏦 *Total Tabungan:* ${formatRupiah(totalTabungan)}\n` +
          `───────────────\n` +
          `🟢 Total Pemasukan: ${formatRupiah(totalPemasukan)}\n` +
          `🔴 Total Pengeluaran: ${formatRupiah(totalPengeluaran)}`
      );
      return NextResponse.json({ ok: true });
    }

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
          `*Kategori:* ${lastTx.kategori} (${lastTx.tipe})`
      );
      return NextResponse.json({ ok: true });
    }

    const prompt = `
    Kamu adalah sistem backend pencatat keuangan kas tunai fisik. Ekstrak pesan pengguna menjadi JSON murni tanpa markdown.
    
    Format JSON wajib:
    {
      "nominal": angka integer (contoh: 25000),
      "kategori": "Makanan & Minuman" | "Transportasi" | "Hiburan" | "Belanja" | "Kesehatan" | "Tabungan & Investasi" | "Pemasukan" | "Lainnya",
      "tipe": "pengeluaran" | "pemasukan" | "menabung",
      "deskripsi": "deskripsi singkat dan rapi"
    }

    Aturan Logika:
    - Jika pesan bermakna memindahkan uang tunai ke rekening bank, menabung, atau investasi, gunakan tipe "menabung" dan kategori "Tabungan & Investasi".
    - Jika membelanjakan/mengeluarkan uang, gunakan tipe "pengeluaran".
    - Jika menerima uang tunai/pendapatan, gunakan tipe "pemasukan" dan kategori "Pemasukan".
    - Jika pesan tidak mengandung transaksi keuangan sama sekali, kembalikan: {"error": "invalid"}

    Pesan pengguna: "${userText}"
    `;

    // Coba rangkaian model Gemini terlebih dahulu; jika semua padat, pakai parser lokal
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
      parsed.tipe === 'pemasukan'
        ? '🟢 PEMASUKAN'
        : parsed.tipe === 'menabung'
        ? '🔵 MENABUNG'
        : '🔴 PENGELUARAN';

    const modeNote = parsed.isFallback ? '\n\n_⚡ Dicatat via mode cepat_' : '';

    await sendTelegramMessage(
      chatId,
      `✅ *Tercatat di Kas Tunai!*\n\n${badge}\n*Nominal:* ${formatRupiah(parsed.nominal)}\n*Keterangan:* ${cleanDeskripsi}\n*Kategori:* ${parsed.kategori}${modeNote}`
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