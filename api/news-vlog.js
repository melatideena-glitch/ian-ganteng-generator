const ALLOWED_MODELS = {
  'gemini-3.1-flash-lite': true,
  'gemini-3-flash': true,
  'gemma-4-31b-it': true,
  'gemma-4-26b-it': true
};

const GEMINI_HOST = 'https://generativelanguage.googleapis.com';
const GEMINI_PATH_PREFIX = '/v1beta/models/';
const GEMINI_ACTION = ':generateContent?key=';

const DEFAULT_VOICE_LOCK =
  'consistent voice profile: same Indonesian female vlogger voice in her late 20s, warm friendly tone, clear articulation, natural conversational pacing, consistent pitch and timbre across all scenes, clean studio-like vocal clarity with no background noise or echo';

function extractJson(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error('Format hasil dari AI tidak terbaca sebagai JSON. Coba klik generate lagi.');
    }
    return JSON.parse(match[0]);
  }
}

function stripHtmlToText(html) {
  if (!html || typeof html !== 'string') return '';
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(header|footer|nav|aside|form)[\s\S]*?<\/\1>/gi, ' ');

  const paragraphs = [];
  const pMatches = text.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  for (let i = 0; i < pMatches.length; i++) {
    const cleanP = pMatches[i]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanP.length >= 35) {
      paragraphs.push(cleanP);
    }
  }

  if (paragraphs.length >= 2) {
    return paragraphs.join('\n\n').slice(0, 9000);
  }

  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 7000);
}

function fetchWithTimeout(url, options, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () {
      reject(new Error('Waktu pengambilan link habis (timeout)'));
    }, timeoutMs || 9000);

    fetch(url, options)
      .then(function (res) {
        clearTimeout(timer);
        resolve(res);
      })
      .catch(function (err) {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function fetchArticleFromUrl(url) {
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
        }
      },
      9000
    );

    if (!res.ok) {
      return { ok: false, reason: 'HTTP ' + res.status };
    }

    const html = await res.text();
    const extracted = stripHtmlToText(html);

    if (!extracted || extracted.length < 180) {
      return {
        ok: false,
        reason: 'Isi berita dari link tidak terbaca atau terblokir proteksi situs'
      };
    }

    return { ok: true, content: extracted };
  } catch (err) {
    return {
      ok: false,
      reason: err && err.message ? err.message : 'Gagal mengakses URL'
    };
  }
}

async function callGeminiWithParts(params) {
  const apiKey = params.apiKey;
  const model = params.model;
  const parts = params.parts;

  const endpoint = GEMINI_HOST + GEMINI_PATH_PREFIX + model + GEMINI_ACTION + encodeURIComponent(apiKey);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: parts }],
      generationConfig: {
        temperature: 0.7
      }
    })
  });

  const rawBody = await response.text();
  let data;
  try {
    data = JSON.parse(rawBody);
  } catch (e) {
    throw new Error('Respons bukan JSON dari Gemini API: ' + rawBody.slice(0, 140));
  }

  if (!response.ok) {
    let reason = '';
    if (data && data.error && Array.isArray(data.error.details) && data.error.details[0]) {
      reason = data.error.details[0].reason || '';
    }
    const baseMsg = (data && data.error && data.error.message) || 'Gagal memanggil Gemini API';
    throw new Error(reason ? (baseMsg + ' (' + reason + ')') : baseMsg);
  }

  let resParts = [];
  if (data && data.candidates && data.candidates[0] && data.candidates[0].content && Array.isArray(data.candidates[0].content.parts)) {
    resParts = data.candidates[0].content.parts;
  }
  const rawText = resParts.map(function (p) { return (p && p.text) || ''; }).join('').trim();
  if (!rawText) {
    throw new Error('Respons kosong dari Gemini API.');
  }

  return rawText;
}

function buildVoiceLockString(userVoiceLock, tone) {
  const custom = String(userVoiceLock || '').trim();
  if (custom) {
    return 'Locked voice (' + custom + ', matching ' + tone + ')';
  }
  return 'Locked voice (' + DEFAULT_VOICE_LOCK + ', matching ' + tone + ')';
}

module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const apiKey = String((process.env && process.env.GEMINI_API_KEY) || '').trim();
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
    }

    let body = req.body || {};
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }

    const selectedModel = ALLOWED_MODELS[body.model] ? body.model : 'gemini-3.1-flash-lite';
    const newsUrl = String(body.newsUrl || '').trim();
    const pastedNews = String(body.pastedNews || '').trim();
    const characterNote = String(body.characterNote || '').trim();
    const voiceLockInput = String(body.voiceLock || '').trim();
    const tone = String(body.tone || 'santai, ekspresif, seperti ngobrol sama teman').trim();
    const characterImageBase64 = String(body.characterImageBase64 || '').trim();
    const characterImageMime = String(body.characterImageMime || 'image/jpeg').trim();

    let numScenes = Number(body.sceneCount) || 5;
    if (numScenes < 2) numScenes = 2;
    if (numScenes > 10) numScenes = 10;

    if (!characterImageBase64) {
      return res.status(400).json({ error: 'Upload foto karakter terlebih dahulu sebelum membuat naskah & prompt.' });
    }

    if (!newsUrl && !pastedNews) {
      return res.status(400).json({ error: 'Masukkan link berita atau tempel (paste) isi beritanya terlebih dahulu.' });
    }

    let combinedNewsText = '';

    if (newsUrl) {
      if (!/^https?:\/\//i.test(newsUrl)) {
        return res.status(400).json({ error: 'Format link berita tidak valid. Pastikan diawali http:// atau https://' });
      }
      const fetched = await fetchArticleFromUrl(newsUrl);
      if (fetched.ok) {
        combinedNewsText += fetched.content;
      } else if (!pastedNews) {
        return res.status(400).json({
          error: 'Isi berita dari link tidak bisa diambil (' + fetched.reason + '). Silakan copy-paste isi beritanya langsung ke kotak Teks Berita di bawah link.'
        });
      }
    }

    if (pastedNews) {
      if (combinedNewsText) {
        combinedNewsText += '\n\n--- Teks Berita Tambahan ---\n' + pastedNews;
      } else {
        combinedNewsText = pastedNews;
      }
    }

    if (combinedNewsText.trim().length < 60) {
      return res.status(400).json({ error: 'Teks berita terlalu singkat. Tempelkan isi berita yang lebih lengkap agar bisa dibuat menjadi ' + numScenes + ' adegan.' });
    }

    const lockedVoiceClause = buildVoiceLockString(voiceLockInput, tone);

    const promptText = [
      'Kamu adalah sutradara video pendek vertikal (9:16 Reels/Shorts/TikTok) dan penulis naskah berita viral.',
      '',
      'Perhatikan GAMBAR KARAKTER yang dilampirkan.',
      '1. Analisis detail penampilan fisik karakter pada gambar tersebut dalam Bahasa Inggris (usia perkiraan, gender, ciri wajah, gaya rambut/hijab, warna & motif pakaian/daster, aksesoris) agar karakter tetap KONSISTEN 100% di setiap adegan.',
      characterNote ? ('Catatan tambahan karakter dari pengguna: "' + characterNote + '".') : '',
      'Kunci suara karakter (WAJIB SAMA & KONSISTEN DI SETIAP ADEGAN): "' + lockedVoiceClause + '".',
      '',
      '2. Baca dan pahami isi berita berikut ini secara akurat:',
      '"""',
      combinedNewsText.slice(0, 7500),
      '"""',
      '',
      '3. Buatlah naskah video short vlog vertikal (9:16) yang dibagi menjadi TEPAT ' + numScenes + ' adegan.',
      '4. Aturan Naskah (Bahasa Indonesia):',
      '   - Setiap adegan berdurasi TEPAT 8 detik.',
      '   - Setiap adegan berisi 15–22 kata dialog Bahasa Indonesia agar pas diucapkan secara natural dalam 8 detik.',
      '   - Gaya bicara: ' + tone + '.',
      '   - Adegan 1 harus berupa hook yang kuat untuk menarik perhatian penonton, adegan tengah membahas fakta-fakta penting berita secara runtut, dan adegan terakhir berupa penutup/ajakan komentar.',
      '',
      '5. Aturan Prompt Video (Bahasa Inggris, WAJIB 1 baris tunggal tanpa enter/baris baru untuk setiap adegan):',
      '   - Deskripsikan karakter yang SAMA PERSIS dengan gambar yang di-upload sedang membawakan vlog berita menghadap kamera (front-facing casual vlog style, mid-shot / chest-up framing).',
      '   - WAJIB sertakan kunci suara yang IDENTIK di setiap adegan: ' + lockedVoiceClause + '.',
      '   - WAJIB sertakan dialog karakter di dalam prompt dalam format: Speaking Indonesian: "<dialog karakter persis pada adegan ini>".',
      '   - Latar belakang WAJIB: solid bright chroma-key green screen background (#00FF00) with clean even studio lighting and zero background objects.',
      '   - Sesuaikan ekspresi wajah, gerakan alis/mata, dan gestur tangan pembawa acara dengan emosi isi dialog di adegan tersebut.',
      '   - Sertakan spesifikasi teknis: photorealistic live-action footage, 9:16 vertical aspect ratio, 8 seconds duration, natural skin texture, crisp focus, no overlaid text, no subtitles, no captions, no watermarks, no UI icons.',
      '',
      '6. Buatkan juga judul, deskripsi, dan hashtag yang TERPISAH khusus untuk FACEBOOK dan YOUTUBE berdasarkan isi berita dan naskah vlog ini (dalam Bahasa Indonesia yang menarik).',
      '',
      'Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown ```json) dengan struktur persis seperti ini:',
      '{',
      '  "headline": "Judul singkat berita yang dibahas",',
      '  "characterDescription": "Deskripsi visual konsisten karakter dalam Bahasa Inggris berdasarkan foto",',
      '  "voiceLockSummary": "' + lockedVoiceClause.replace(/"/g, "'") + '",',
      '  "facebook": {',
      '    "title": "Judul / Hook utama untuk postingan Facebook",',
      '    "description": "Deskripsi/caption menarik untuk Facebook",',
      '    "hashtags": ["#hashtag1", "#hashtag2", "#hashtag3"]',
      '  },',
      '  "youtube": {',
      '    "title": "Judul SEO menarik untuk YouTube Shorts / Video",',
      '    "description": "Deskripsi lengkap untuk YouTube",',
      '    "hashtags": ["#hashtag1", "#hashtag2", "#hashtag3"]',
      '  },',
      '  "scenes": [',
      '    {',
      '      "sceneNumber": 1,',
      '      "duration": "00:00 - 00:08 (8 detik)",',
      '      "narration": "Dialog Bahasa Indonesia untuk 8 detik ini",',
      '      "emotion": "Ekspresi & gestur singkat",',
      '      "videoPrompt": "Satu baris prompt video detail dalam Bahasa Inggris termasuk ' + lockedVoiceClause.replace(/"/g, "'") + ' dan Speaking Indonesian: \\"...\\" tanpa line break"',
      '    }',
      '  ]',
      '}'
    ].filter(Boolean).join('\n');

    const rawResponse = await callGeminiWithParts({
      apiKey: apiKey,
      model: selectedModel,
      parts: [
        {
          inline_data: {
            mime_type: characterImageMime,
            data: characterImageBase64
          }
        },
        {
          text: promptText
        }
      ]
    });

    const parsed = extractJson(rawResponse);
    const scenes = Array.isArray(parsed.scenes) ? parsed.scenes.map(function (s, idx) {
      const narrationText = String(s.narration || '').trim();
      let cleanPrompt = String(s.videoPrompt || '').replace(/\s+/g, ' ').trim();

      if (cleanPrompt.toLowerCase().indexOf(lockedVoiceClause.toLowerCase()) === -1) {
        cleanPrompt = cleanPrompt + ' ' + lockedVoiceClause + '.';
      }
      if (narrationText && cleanPrompt.toLowerCase().indexOf('speaking indonesian') === -1) {
        cleanPrompt = cleanPrompt + ' Speaking Indonesian: "' + narrationText.replace(/"/g, "'") + '".';
      }
      cleanPrompt = cleanPrompt.replace(/\s+/g, ' ').trim();

      return {
        sceneNumber: s.sceneNumber || (idx + 1),
        duration: s.duration || '8 Detik',
        narration: narrationText,
        emotion: String(s.emotion || '').trim(),
        videoPrompt: cleanPrompt
      };
    }) : [];

    const fbRaw = parsed.facebook || {};
    const ytRaw = parsed.youtube || {};

    const fbTags = Array.isArray(fbRaw.hashtags)
      ? fbRaw.hashtags.map(function (t) { return String(t || '').trim(); }).filter(Boolean)
      : [];
    const ytTags = Array.isArray(ytRaw.hashtags)
      ? ytRaw.hashtags.map(function (t) { return String(t || '').trim(); }).filter(Boolean)
      : [];

    return res.status(200).json({
      headline: parsed.headline || 'Naskah Vlog Berita',
      characterDescription: parsed.characterDescription || '',
      voiceLockSummary: parsed.voiceLockSummary || lockedVoiceClause,
      facebook: {
        title: String(fbRaw.title || parsed.headline || '').trim(),
        description: String(fbRaw.description || '').trim(),
        hashtags: fbTags
      },
      youtube: {
        title: String(ytRaw.title || parsed.headline || '').trim(),
        description: String(ytRaw.description || '').trim(),
        hashtags: ytTags
      },
      scenes: scenes,
      usedModel: selectedModel
    });
  } catch (err) {
    return res.status(500).json({ error: (err && err.message) || 'Terjadi kesalahan server.' });
  }
};
