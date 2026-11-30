import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

// Menggunakan Service Role Key agar server bot bisa menulis ke database
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

// Fungsi pembantu untuk membalas pesan ke Telegram
async function sendTelegramMessage(chatId, text) {
  const url = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: text,
      parse_mode: 'Markdown',
    }),
  });
}

export async function POST(req) {
  try {
    const body = await req.json();

    // Abaikan jika update bukan berupa pesan teks
    if (!body.message || !body.message.text) {
      return NextResponse.json({ ok: true });
    }

    const chatId = body.message.chat.id;
    const userText = body.message.text;

    // Keamanan: Tolak pesan jika bukan dari Chat ID milikmu
    if (String(chatId) !== String(process.env.TELEGRAM_CHAT_ID)) {
      await sendTelegramMessage(chatId, '⛔ Akses ditolak. Bot ini bersifat pribadi.');
      return NextResponse.json({ ok: true });
    }

    if (userText === '/start') {
      await sendTelegramMessage(
        chatId,
        '👋 Halo! Bot Kas Tunai siap.\n\nKirim catatan keuanganmu kapan saja, contoh:\n• _Beli es kopi susu 18rb_\n• _Nabung ke SeaBank 50rb_\n• _Dapat bayaran desain 500rb_'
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

    const result = await model.generateContent(prompt);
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

    if (dbError) throw dbError;

    const formatRp = new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      minimumFractionDigits: 0,
    }).format(parsed.nominal);

    const badge =
      parsed.tipe === 'pemasukan'
        ? '🟢 PEMASUKAN'
        : parsed.tipe === 'menabung'
        ? '🔵 MENABUNG'
        : '🔴 PENGELUARAN';

    await sendTelegramMessage(
      chatId,
      `✅ *Tercatat di Kas Tunai!*\n\n${badge}\n*Nominal:* ${formatRp}\n*Keterangan:* ${parsed.deskripsi}\n*Kategori:* ${parsed.kategori}`
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Webhook Error:', error);
    return NextResponse.json({ ok: true });
  }
}