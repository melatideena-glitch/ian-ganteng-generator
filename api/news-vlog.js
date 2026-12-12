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

function stripHtmlToText(html) {
  if (!html || typeof html !== 'string') return '';
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(header|footer|nav|aside|form)[\s\S]*?<\/\1>/gi, ' ');

  const paragraphs = [];
  const pMatches = text.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  for (const p of pMatches) {
    const cleanP = p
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

async function fetchArticleContent(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    });

    if (!res.ok) {
      return { ok: false, reason: 'HTTP ' + res.status };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml') && !contentType.includes('text/plain')) {
      return { ok: false, reason: 'Tipe konten bukan halaman artikel (' + contentType + ')' };
    }

    const html = await res.text();
    const extracted = stripHtmlToText(html);

    if (!extracted || extracted.length < 180) {
      return { ok: false, reason: 'Isi teks artikel terlalu pendek atau terblokir proteksi situs' };
    }

    return { ok: true, content: extracted };
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return {
      ok: false,
      reason: isAbort ? 'Waktu pengambilan halaman habis (timeout)' : (err && err.message ? err.message : 'Gagal mengakses URL')
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini({ apiKey, model, prompt, useSearch }) {
  const apiPayload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.7
    }
  };

  if (useSearch) {
    apiPayload.tools = [{ google_search: {} }];
  }

  const endpoint = GEMINI_HOST + GEMINI_PATH_PREFIX + model + GEMINI_ACTION + encodeURIComponent(apiKey);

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
    throw new Error('Respons bukan JSON dari Gemini API: ' + rawBody.slice(0, 140));
  }

  if (!response.ok) {
    const reason = data.error?.details?.[0]?.reason || '';
    const baseMsg = data.error?.message || 'Gagal memanggil Gemini API';
    throw new Error(reason ? (baseMsg + ' (' + reason + ')') : baseMsg);
  }

  const parts = data.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map(p => p.text || '').join('').trim();
  if (!rawText) {
    throw new Error('Respons kosong dari Gemini API.');
  }

  const groundingChunks = data.candidates
