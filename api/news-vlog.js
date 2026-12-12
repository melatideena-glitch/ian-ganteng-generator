var ALLOWED_MODELS = {
  'gemini-3.1-flash-lite': true,
  'gemini-3-flash': true,
  'gemma-4-31b-it': true,
  'gemma-4-26b-it': true,
  'gemini-3.5-flash-lite': true
};

var GEMINI_HOST = 'https://generativelanguage.googleapis.com';
var GEMINI_PATH_PREFIX = '/v1beta/models/';
var GEMINI_ACTION = ':generateContent?key=';

function extractJson(rawText) {
  var cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    var match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error('Format hasil dari AI tidak terbaca sebagai JSON. Coba klik lagi.');
    }
    return JSON.parse(match[0]);
  }
}

function stripHtmlToText(html) {
  if (!html || typeof html !== 'string') return '';
  var text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(header|footer|nav|aside|form)[\s\S]*?<\/\1>/gi, ' ');

  var paragraphs = [];
  var pMatches = text.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  for (var i = 0; i < pMatches.length; i++) {
    var cleanP = pMatches[i]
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
    return paragraphs.join('\n\n').slice(0, 8000);
  }

  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

function fetchWithTimeout(url, options, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      reject(new Error('Waktu pengambilan halaman habis (timeout)'));
    }, timeoutMs || 8000);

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

function fetchArticleContent(url) {
  return fetchWithTimeout(
    url,
    {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    },
    8000
  )
    .then(function (res) {
      if (!res.ok) {
        return { ok: false, reason: 'HTTP ' + res.status };
      }
      var contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (
        contentType &&
        contentType.indexOf('text/html') === -1 &&
        contentType.indexOf('application/xhtml+xml') === -1 &&
        contentType.indexOf('text/plain') === -1
      ) {
        return { ok: false, reason: 'Tipe konten bukan halaman artikel (' + contentType + ')' };
      }
      return res.text().then(function (html) {
        var extracted = stripHtmlToText(html);
        if (!extracted || extracted.length < 180) {
          return { ok: false, reason: 'Isi teks artikel terlalu pendek atau terblokir proteksi situs' };
        }
        return { ok: true, content: extracted };
      });
    })
    .catch(function (err) {
      return {
        ok: false,
        reason: err && err.message ? err.message : 'Gagal mengakses URL'
      };
    });
}

function callGemini(params) {
  var apiKey = params.apiKey;
  var model = params.model;
  var prompt = params.prompt;
  var useSearch = Boolean(params.useSearch);

  var apiPayload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.7
    }
  };

  if (useSearch) {
    apiPayload.tools = [{ google_search: {} }];
  }

  var endpoint = GEMINI_HOST + GEMINI_PATH_PREFIX + model + GEMINI_ACTION + encodeURIComponent(apiKey);

  return fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(apiPayload)
  })
    .then(function (response) {
      return response.text().then(function (rawBody) {
        var data;
        try {
          data = JSON.parse(rawBody);
        } catch (e) {
          throw new Error('Respons bukan JSON dari Gemini API: ' + rawBody.slice(0, 140));
        }

        if (!response.ok) {
          var reason = '';
          if (data && data.error && Array.isArray(data.error.details) && data.error.details[0]) {
            reason = data.error.details[0].reason || '';
          }
          var baseMsg = (data && data.error && data.error.message) || 'Gagal memanggil Gemini API';
          throw new Error(reason ? (baseMsg + ' (' + reason + ')') : baseMsg);
        }

        var parts = [];
        if (data && data.candidates && data.candidates[0] && data.candidates[0].content && Array.isArray(data.candidates[0].content.parts)) {
          parts = data.candidates[0].content.parts;
        }
        var rawText = parts.map(function (p) { return (p && p.text) || ''; }).join('').trim();
        if (!rawText) {
          throw new Error('Respons kosong dari Gemini API.');
        }

        var chunks = [];
        if (data && data.candidates && data.candidates[0] && data.candidates[0].groundingMetadata && Array.isArray(data.candidates[0].groundingMetadata.groundingChunks)) {
          chunks = data.candidates[0].groundingMetadata.groundingChunks;
        }
        var webSources = [];
        for (var i = 0; i < chunks.length; i++) {
          var c = chunks[i];
          if (c && c.web && c.web.uri) {
            webSources.push({
              title: String(c.web.title || '').trim() || String(c.web.uri).trim(),
              url: String(c.web.uri).trim()
            });
          }
        }

        return { rawText: rawText, webSources: webSources };
      });
    });
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    var apiKey = String((process.env && process.env.GEMINI_API_KEY) || '').trim();
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
    }

    var body = req.body || {};
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }

    var step = body.step || 'search';
    var selectedModel = ALLOWED_MODELS[body.model] ? body.model : 'gemini-3.1-flash-lite';
    var isGemma = String(selectedModel).indexOf('gemma-') === 0;

    if (step === 'search') {
      var query = String(body.query || 'berita viral Indonesia hari ini').trim();
      var useSearch = !isGemma;

      var searchPrompt = [
        'Kamu adalah asisten pencari link berita sesuai tema.',
        useSearch
          ? 'Gunakan Google Search untuk mencari 20 link artikel berita yang relevan dan sesuai dengan tema/kata kunci: "' + query + '". Prioritaskan link halaman berita asli dari media/situs berita.'
          : 'Buatkan 20 daftar link/situs berita yang relevan dengan tema: "' + query + '".',
        '',
        'Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown) dengan struktur persis seperti ini:',
        '{',
        '  "links": [',
        '    {',
        '      "title": "Judul artikel berita",',
        '      "url": "[https://contoh-situs-berita.com/artikel](https://contoh-situs-berita.com/artikel)",',
        '      "source": "Nama situs/sumber"',
        '    }',
        '  ]',
        '}'
      ].join('\n');

      var searchResult = await callGemini({
        apiKey: apiKey,
        model: selectedModel,
        prompt: searchPrompt,
        useSearch: useSearch
      });

      var parsedSearch = {};
      try {
        parsedSearch = extractJson(searchResult.rawText);
      } catch (e) {
        parsedSearch = { links: [] };
      }

      var seenUrls = {};
      var combined = [];
      var rawList = Array.isArray(parsedSearch.links) ? parsedSearch.links : [];

      for (var i = 0; i < rawList.length; i++) {
        var item = rawList[i] || {};
        var u = String(item.url || '').trim();
        if (!u || !/^https?:\/\//i.test(u) || seenUrls[u]) continue;
        seenUrls[u] = true;

        var hostName = String(item.source || '').trim();
        if (!hostName) {
          try {
            hostName = new URL(u).hostname.replace(/^www\./, '');
          } catch (e) {
            hostName = 'Sumber Berita';
          }
        }
        combined.push({
          title: String(item.title || '').trim() || hostName,
          url: u,
          source: hostName
        });
        if (combined.length >= 20) break;
      }

      if (combined.length < 20) {
        for (var j = 0; j < searchResult.webSources.length; j++) {
          var s = searchResult.webSources[j];
          if (!s.url || !/^https?:\/\//i.test(s.url) || seenUrls[s.url]) continue;
          seenUrls[s.url] = true;

          var sHost = '';
          try {
            sHost = new URL(s.url).hostname.replace(/^www\./, '');
          } catch (e) {
            sHost = 'Sumber Web';
          }
          combined.push({
            title: s.title,
            url: s.url,
            source: sHost
          });
          if (combined.length >= 20) break;
        }
      }

      return res.status(200).json({
        links: combined.slice(0, 20),
        usedModel: selectedModel
      });
    }

    if (step === 'fetch_article') {
      var targetUrl = String(body.url || '').trim();
      var targetTitle = String(body.title || '').trim();

      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        return res.status(200).json({
          readable: false,
          message: 'Format tautan tidak valid. Silakan pilih link berita lainnya atau cari berita dengan kata kunci lain.'
        });
      }

      var fetched = await fetchArticleContent(targetUrl);
      if (!fetched.ok) {
        return res.status(200).json({
          readable: false,
          message: 'Isi berita tidak bisa diambil (' + fetched.reason + '). Silakan pilih link berita lainnya atau cari berita dengan topik lain.'
        });
      }

      var cleanPrompt = [
        'Berikut adalah teks mentah yang diambil dari halaman berita "' + (targetTitle || targetUrl) + '":',
        '"""',
        fetched.content,
        '"""',
        '',
        'Tugasmu: rapikan dan sajikan inti isi berita ini secara jelas, terstruktur, dan faktual dalam Bahasa Indonesia (sekitar 2-4 paragraf ringkas yang mudah dibaca, tanpa menyertakan menu navigasi, iklan, atau komentar pembaca). Jika teks di atas ternyata bukan isi artikel berita yang jelas atau terpotong parah, jawab dengan {"readable": false, "message": "Isi berita tidak bisa diambil secara jelas dari halaman ini. Silakan pilih link berita lainnya atau cari berita lainnya."}.',
        '',
        'Kembalikan HANYA JSON murni tanpa markdown dengan format:',
        '{',
        '  "readable": true,',
        '  "headline": "Judul berita yang rapi",',
        '  "articleBody": "Isi berita yang sudah dirapikan"',
        '}'
      ].join('\n');

      var cleanResult = await callGemini({
        apiKey: apiKey,
        model: selectedModel,
        prompt: cleanPrompt,
        useSearch: false
      });

      var parsedArticle = extractJson(cleanResult.rawText);
      if (parsedArticle.readable === false || !parsedArticle.articleBody) {
        return res.status(200).json({
          readable: false,
          message: parsedArticle.message || 'Isi berita tidak bisa diambil dari tautan ini. Silakan pilih link berita lainnya atau cari berita lainnya.'
        });
      }

      return res.status(200).json({
        readable: true,
        headline: parsedArticle.headline || targetTitle || 'Berita Terpilih',
        articleBody: parsedArticle.articleBody,
        url: targetUrl,
        usedModel: selectedModel
      });
    }

    if (step === 'generate') {
      var headline = String(body.headline || '').trim();
      var articleBody = String(body.articleBody || '').trim();
      var articleUrl = String(body.url || '').trim();
      var numScenes = Number(body.sceneCount) || 4;
      if (numScenes < 2) numScenes = 2;
      if (numScenes > 8) numScenes = 8;
      var tone = body.tone || 'santai, ekspresif, seperti ngobrol sama teman';
      var dasterStyle = body.dasterStyle || 'daster batik rumahan motif bunga yang nyaman';

      if (!articleBody) {
        return res.status(400).json({ error: 'Isi berita belum tersedia. Pilih link berita yang bisa diambil isinya terlebih dahulu.' });
      }

      var genPrompt = [
        'Kamu adalah penulis naskah video pendek (9:16 Reels/Shorts/TikTok) dan sutradara visual AI.',
        '',
        'Berita yang akan dibahas:',
        '- Judul: ' + JSON.stringify(headline),
        '- Link: ' + articleUrl,
        '- Isi Berita: """' + articleBody.slice(0, 4500) + '"""',
        '',
        'Tugasmu:',
        '1. Ubah isi berita di atas menjadi naskah video vlog vertikal (9:16) yang dibagi menjadi TEPAT ' + numScenes + ' adegan.',
        '2. Setiap adegan berdurasi TEPAT 8 detik (sekitar 15-22 kata dialog Bahasa Indonesia per adegan agar pas diucapkan natural dalam 8 detik).',
        '3. Gaya pembawaan dialog: ' + tone + '.',
        '4. Untuk SETIAP adegan, buatkan juga prompt video dalam Bahasa Inggris (siap pakai untuk Google Flow / Veo) yang menggambarkan:',
        '   - Karakter konsisten: A charismatic Indonesian woman in her late 20s wearing a ' + dasterStyle + ', holding a smartphone or talking directly to the camera in a casual front-facing vlog style.',
        '   - Latar belakang: Solid bright chroma-key green screen background (#00FF00) with clean, even studio lighting and no background clutter.',
        '   - Ekspresi & gestur tangan menyesuaikan isi dialog di adegan tersebut (misal: terkejut, antusias, menggelengkan kepala, menunjuk ke samping, tersenyum).',
        '   - Kualitas visual: Photorealistic live-action footage, 9:16 vertical aspect ratio, natural skin texture, crisp focus, NO overlaid text, NO subtitles, NO watermarks, NO UI icons.',
        '',
        'Kembalikan jawaban HANYA dalam format JSON murni (tanpa markdown) dengan struktur persis seperti ini:',
        '{',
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

      var genResult = await callGemini({
        apiKey: apiKey,
        model: selectedModel,
        prompt: genPrompt,
        useSearch: false
      });

      var parsedGen = extractJson(genResult.rawText);

      return res.status(200).json({
        headline: headline || 'Berita Terpilih',
        url: articleUrl,
        scenes: Array.isArray(parsedGen.scenes) ? parsedGen.scenes : [],
        usedModel: selectedModel
      });
    }

    return res.status(400).json({ error: 'Parameter step tidak valid.' });
  } catch (err) {
    return res.status(500).json({ error: (err && err.message) || 'Terjadi kesalahan server.' });
  }
}
