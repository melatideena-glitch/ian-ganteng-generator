const ALLOWED_MODELS = new Set([
  'gemini-3.1-flash-lite',
  'gemini-3-flash',
  'gemini-3.5-flash-lite'
]);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
  }

  try {
    const {
      query = 'berita viral Indonesia hari ini',
      sceneCount = 4,
      tone = 'santai, ekspresif, seperti ngobrol sama teman',
      dasterStyle = 'daster batik rumahan motif bunga yang nyaman',
      model = 'gemini-3.1-flash-lite'
    } = req.body || {};

    const selectedModel = ALLOWED_MODELS.has(model) ? model : 'gemini-3.1-flash-lite';
    const totalScenes = Math.min(Math.max(Number(sceneCount) || 4, 2), 8);

    const prompt = `Kamu adalah asisten riset berita dan sutradara konten video pendek (Reels/Shorts/TikTok).

Tugasmu:
1. Gunakan Google Search untuk mencari 1 berita paling populer/hangat dan terpercaya terkait kata kunci: "${query}".
2. Rangkum isi artikel berita tersebut secara akurat (judul berita, sumber/konteks waktu, dan poin-poin faktualnya).
3. Ubah berita tersebut menjadi naskah video vlog vertikal (9:16) yang dibagi menjadi TEPAT ${totalScenes} adegan.
4. Setiap adegan berdurasi TEPAT 8 detik (sekitar 15-22 kata dialog bahasa Indonesia per adegan agar pas diucapkan natural dalam 8 detik).
5. Gaya pembawaan dialog: ${tone}.
6. Untuk SETIAP adegan, buatkan juga prompt video dalam Bahasa Inggris (siap pakai untuk Google Flow / Veo) yang menggambarkan:
   - Karakter konsisten: A charismatic Indonesian woman in her late 20s wearing a ${dasterStyle}, holding a smartphone or talking directly to the camera in a casual front-facing vlog style.
   - Latar belakang: Solid bright chroma-key green screen background (#00FF00) with clean, even studio lighting and no background clutter.
   - Ekspresi & gestur tangan menyesuaikan isi dialog di adegan tersebut (misal: terkejut, antusias, menggelengkan kepala, menunjuk ke samping, tersenyum).
   - Kualitas visual: Photorealistic live-action footage, 9:16 vertical aspect ratio, natural skin texture, crisp focus, NO overlaid text, NO subtitles, NO watermarks, NO UI icons.

Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown \`\`\`json) dengan struktur persis seperti ini:
{
  "headline": "Judul berita yang ditemukan",
  "sourceSummary": "Ringkasan lengkap inti artikel berita (3-4 kalimat)",
  "scenes": [
    {
      "sceneNumber": 1,
      "duration": "00:00 - 00:08 (8 detik)",
      "narration": "Dialog bahasa Indonesia yang diucapkan pembawa acara pada 8 detik ini",
      "emotion": "Ekspresi & gestur singkat",
      "videoPrompt": "Prompt video detail dalam Bahasa Inggris untuk adegan 8 detik ini"
    }
  ]
}`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            temperature: 0.7
          }
        })
      }
    );

    const rawBody = await response.text();
    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      return res.status(response.status || 500).json({
        error: `Respons bukan JSON dari Gemini API: ${rawBody.slice(0, 140)}`
      });
    }

    if (!response.ok) {
      const reason = data.error?.details?.[0]?.reason || '';
      const baseMsg = data.error?.message || 'Gagal memanggil Gemini API';
      return res.status(response.status).json({
        error: reason ? `${baseMsg} (${reason})` : baseMsg
      });
    }

    const parts = data.candidates?.[0]?.content?.parts || [];
    const rawText = parts.map(p => p.text || '').join('').trim();

    if (!rawText) {
      return res.status(500).json({ error: 'Respons kosong dari Gemini API.' });
    }

    const cleanedJson = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let parsed;
    try {
      parsed = JSON.parse(cleanedJson);
    } catch {
      const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return res.status(500).json({ error: 'Format hasil tidak terbaca sebagai JSON. Coba klik cari lagi.' });
      }
      parsed = JSON.parse(jsonMatch[0]);
    }

    const groundingChunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources = groundingChunks
      .filter(c => c.web?.uri)
      .map(c => ({ title: c.web.title || c.web.uri, url: c.web.uri }))
      .slice(0, 4);

    return res.status(200).json({
      ...parsed,
      usedModel: selectedModel,
      sources
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Terjadi kesalahan server.' });
  }
}
