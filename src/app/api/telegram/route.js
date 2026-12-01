import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

// Menggunakan Service Role Key agar server bot bisa membaca & menulis ke database
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-3.8-flash' });

// Fungsi pembantu jeda waktu (delay)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fungsi format angka ke Rupiah
function formatRupiah(nominal) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(Number(nominal) || 0);
}

// Fungsi pemanggil Gemini dengan fitur Auto-Retry saat server padat (503 / 429)
async function generateWithRetry(prompt, maxRetries = 3, baseDelay = 1500) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await model.generateContent(prompt);
    } catch (error) {
      const msg = error?.message || String(error);
      const isOverloaded =
        msg.includes('503') ||
        msg.includes('429') ||
        msg.toLowerCase().includes('high demand') ||
        msg.toLowerCase().includes('overloaded');

      if (!isOverloaded || attempt === maxRetries) {
        throw error;
      }

      console.warn(
        `Gemini padat (percobaan ${attempt}/${maxRetries}), mengulang dalam ${baseDelay * attempt}ms...`
      );
      await sleep(baseDelay * attempt);
    }
  }
}

// Fungsi pembantu untuk membalas pesan ke Telegram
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

    // Abaikan jika update bukan berupa pesan teks
    if (!body.message || !body.message.text) {
      return NextResponse.json({ ok: true });
    }

    chatId = body.message.chat.id;
    const userText = body.message.text.trim();
    const command = userText.toLowerCase();

    // Keamanan: Tolak pesan jika bukan dari Chat ID milikmu
    if (String(chatId) !== String(process.env.TELEGRAM_CHAT_ID)) {
      await sendTelegramMessage(chatId, '⛔ Akses ditolak. Bot ini bersifat pribadi.');
      return NextResponse.json({ ok: true });
    }

    // 1. Perintah /start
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

    // 2. Perintah /saldo
    if (command === '/saldo') {
      const { data, error: fetchError } = await supabaseAdmin
        .from('kas_tunai')
        .select('nominal, tipe');

      if (fetchError) {
        throw new Error(`Database Error: ${fetchError.message}`);
      }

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

    // 3. Perintah /hapus (Membatalkan transaksi paling terakhir)
    if (command === '/hapus') {
      const { data: latestData, error: findError } = await supabaseAdmin
        .from('kas_tunai')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(1);

      if (findError) {
        throw new Error(`Database Error: ${findError.message}`);
      }

      if (!latestData || latestData.length === 0) {
        await sendTelegramMessage(chatId, 'ℹ️ Belum ada data transaksi yang bisa dihapus.');
        return NextResponse.json({ ok: true });
      }

      const lastTx = latestData[0];

      const { error: deleteError } = await supabaseAdmin
        .from('kas_tunai')
        .delete()
        .eq('id', lastTx.id);

      if (deleteError) {
        throw new Error(`Gagal menghapus data: ${deleteError.message}`);
      }

      await sendTelegramMessage(
        chatId,
        `🗑️ *Transaksi Terakhir Dihapus!*\n\n` +
          `*Nominal:* ${formatRupiah(lastTx.nominal)}\n` +
          `*Keterangan:* ${lastTx.deskripsi}\n` +
          `*Kategori:* ${lastTx.kategori} (${lastTx.tipe})`
      );
      return NextResponse.json({ ok: true });
    }

    // 4. Pencatatan Transaksi Otomatis via Gemini AI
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

    const result = await generateWithRetry(prompt);
    const rawResponse = result.response.text().replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(rawResponse);

    if (parsed.error) {
      await sendTelegramMessage(
        chatId,
        '⚠️ Pesan tidak dikenali sebagai transaksi. Sertakan keterangan dan nominal uangnya.'
      );
      return NextResponse.json({ ok: true });
    }

    // Simpan ke tabel kas_tunai di Supabase
    const { error: dbError } = await supabaseAdmin.from('kas_tunai').insert([
      {
        nominal: parsed.nominal,
        kategori: parsed.kategori,
        tipe: parsed.tipe,
        deskripsi: parsed.deskripsi,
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

    await sendTelegramMessage(
      chatId,
      `✅ *Tercatat di Kas Tunai!*\n\n${badge}\n*Nominal:* ${formatRupiah(parsed.nominal)}\n*Keterangan:* ${parsed.deskripsi}\n*Kategori:* ${parsed.kategori}`
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Webhook Error:', error);

    if (chatId) {
      const errorDetail = error?.message || String(error);
      const isBusy =
        errorDetail.includes('503') || errorDetail.toLowerCase().includes('high demand');

      const userMessage = isBusy
        ? '⏳ Server AI Google sedang sangat padat setelah 3x percobaan otomatis. Silakan kirim ulang pesanmu beberapa saat lagi.'
        : `⚠️ Terjadi Error pada Server:\n\n${errorDetail}`;

      await sendTelegramMessage(chatId, userMessage, null);
    }

    return NextResponse.json({ ok: true });
  }
}