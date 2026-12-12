const ALLOWED_MODELS = new Set([
  'gemini-3.1-flash-lite',
  'gemini-3-flash',
  'gemma-4-31b-it',
  'gemma-4-26b-it',
  'gemini-3.5-flash-lite'
]);

const GEMINI_HOST = 'https://generativelanguage.googleapis.com';
const GEMINI_PATH_PREFIX = '/v1beta/models/';
const GEMINI_ACTION = ':generateContent?key=';

function extractJson(rawText) {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error('Format hasil dari AI tidak terbaca sebagai JSON. Coba klik lagi.');
    }
    return JSON.parse(match[0]);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
  }

  try {
    const body = req.body || {};
    const step = body.step || 'search';
    const selectedModel = ALLOWED_MODELS.has(body.model) ? body.model : 'gemini-3.1-flash-lite';
    const isGemma = selectedModel.startsWith('gemma-');
    const useSearch = Boolean(body.useSearch) && step === 'search' && !isGemma;

    let prompt = '';

    if (step === 'search') {
      const query = (body.query || 'berita viral Indonesia hari ini').trim();
      prompt = [
        'Kamu adalah kurator berita dan ide konten viral Indonesia.',
        useSearch
          ? 'Gunakan Google Search untuk mencari 4 berita paling hangat, populer, dan terpercaya terkait kata kunci: "' + query + '".'
          : 'Buatkan 4 ide topik berita/pembahasan hangat yang paling relevan, realistis, dan menarik bagi penonton Indonesia terkait kata kunci: "' + query + '".',
        '',
        'Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown) dengan struktur persis seperti ini:',
        '{',
        '  "articles": [',
        '    {',
        '      "title": "Judul berita / topik yang menarik dan jelas",',
        '      "snippet": "Ringkasan isi berita dalam 2-3 kalimat padat dan informatif",',
        '      "sourceName": "Kategori / Sumber Berita",',
        '      "publishedHint": "Terkini"',
        '    }',
        '  ]',
        '}'
      ].join('\n');
    } else if (step === 'generate') {
      const articleTitle = (body.articleTitle || '').trim();
      const articleSnippet = (body.articleSnippet || '').trim();
      const totalScenes = Math.min(Math.max(Number(body.sceneCount) || 4, 2), 8);
      const tone = body.tone || 'santai, ekspresif, seperti ngobrol sama teman';
      const dasterStyle = body.dasterStyle || 'daster batik rumahan motif bunga yang nyaman';

      if (!articleTitle) {
        return res.status(400).json({ error: 'Pilih salah satu berita terlebih dahulu sebelum generate.' });
      }

      prompt = [
        'Kamu adalah penulis naskah video pendek (Reels/Shorts/TikTok) dan sutradara visual AI.',
        '',
        'Berdasarkan berita pilihan berikut:',
        '- Judul Berita: "' + articleTitle + '"',
        '- Ringkasan Isi Berita: "' + articleSnippet + '"',
        '',
        'Tugasmu:',
        '1. Susun ringkasan lengkap artikel berita tersebut (3-4 kalimat informatif).',
        '2. Ubah berita tersebut menjadi naskah video vlog vertikal (9:16) yang dibagi menjadi TEPAT ' + totalScenes + ' adegan.',
        '3. Setiap adegan berdurasi TEPAT 8 detik (sekitar 15-22 kata dialog bahasa Indonesia per adegan agar pas diucapkan natural dalam 8 detik).',
        '4. Gaya pembawaan dialog: ' + tone + '.',
        '5. Untuk SETIAP adegan, buatkan juga prompt video dalam Bahasa Inggris (siap pakai untuk Google Flow / Veo) yang menggambarkan:',
        '   - Karakter konsisten: A charismatic Indonesian woman in her late 20s wearing a ' + dasterStyle + ', holding a smartphone or talking directly to the camera in a casual front-facing vlog style.',
        '   - Latar belakang: Solid bright chroma-key green screen background (#00FF00) with clean, even studio lighting and no background clutter.',
        '   - Ekspresi & gestur tangan menyesuaikan isi dialog di adegan tersebut (misal: terkejut, antusias, menggelengkan kepala, menunjuk ke samping, tersenyum).',
        '   - Kualitas visual: Photorealistic live-action footage, 9:16 vertical aspect ratio, natural skin texture, crisp focus, NO overlaid text, NO subtitles, NO watermarks, NO UI icons.',
        '',
        'Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown) dengan struktur persis seperti ini:',
        '{',
        '  "headline": ' + JSON.stringify(articleTitle) + ',',
        '  "sourceSummary": "Ringkasan lengkap inti artikel berita (3-4 kalimat)",',
        '  "scenes": [',
        '    {',
        '      "sceneNumber": 1,',
        '      "duration": "00:00 - 00:08 (8 detik)",',
        '      "narration": "Dialog bahasa Indonesia yang diucapkan pembawa acara pada 8 detik ini",',
        '      "emotion": "Ekspresi & gestur singkat",',
        '      "videoPrompt": "Prompt video detail dalam Bahasa Inggris untuk adegan 8 detik ini"',
        '    }',
        '  ]',
        '}'
      ].join('\n');
    } else {
      return res.status(400).json({ error: 'Parameter step tidak valid.' });
    }

    const apiPayload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.7
      }
    };

    if (useSearch) {
      apiPayload.tools = [{ google_search: {} }];
    }

    const endpoint = GEMINI_HOST + GEMINI_PATH_PREFIX + selectedModel + GEMINI_ACTION + encodeURIComponent(apiKey);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(apiPayload)
    });

    const rawBody = await response.text();
    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      return res.status(response.status || 500).json({
        error: 'Respons bukan JSON dari Gemini API: ' + rawBody.slice(0, 140)
      });
    }

    if (!response.ok) {
      const reason = data.error?.details?.[0]?.reason || '';
      const baseMsg = data.error?.message || 'Gagal memanggil Gemini API';
      return res.status(response.status).json({
        error: reason ? (baseMsg + ' (' + reason + ')') : baseMsg
      });
    }

    const parts = data.candidates?.[0]?.content?.parts || [];
    const rawText = parts.map(p => p.text || '').join('').trim();
    if (!rawText) {
      return res.status(500).json({ error: 'Respons kosong dari Gemini API.' });
    }

    const parsed = extractJson(rawText);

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
