import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const app = express();
app.use(express.json({ limit: '16mb' }));

interface PlaceCandidate {
  name: string;
  displayName: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  source: 'photon' | 'nominatim';
  queryUsed: string;
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/ə/g, 'e')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ş/g, 's')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/q/g, 'k')
    .replace(/\bbaku\b/g, 'baki')
    .replace(/\bazerbaijan\b/g, 'azerbaycan')
    .replace(/\bazerbaycan\b/g, 'azerbaycan')
    .replace(/\bazerbeycan\b/g, 'azerbaycan')
    .replace(/\bistanbul\b/g, 'istanbul')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function clampRadius(radius: unknown, fallback: number): number {
  if (typeof radius !== 'number' || !Number.isFinite(radius)) return fallback;
  return Math.max(25, Math.min(2_500_000, Math.round(radius)));
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function extractRetryDelay(attempt: number): number {
  return 500 * Math.pow(2, attempt);
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (status === 503 || status === 500 || status === 504) return true;
  const msg = String((err as { message?: string })?.message || '').toLowerCase();
  return msg.includes('timeout') || msg.includes('unavailable') || msg.includes('econnreset');
}

function buildLocalizedVariants(baseQuery: string, cityHint: string, countryHint: string): string[] {
  const q = cleanText(baseQuery, 160);
  if (!q) return [];
  const results = new Set<string>();
  const hintSuffix = [cityHint, countryHint].filter(Boolean).join(' ');
  const normQ = normalizeForMatch(q);

  const hasCity = cityHint && normQ.includes(normalizeForMatch(cityHint));
  const hasCountry = countryHint && normQ.includes(normalizeForMatch(countryHint));
  if (hintSuffix && !hasCity && !hasCountry) {
    results.add(`${q} ${hintSuffix}`.trim());
  }
  results.add(q);

  // Common Turkish / Azerbaijani cross-spelling swaps for landmark signs
  const swaps: Array<[RegExp, string]> = [
    [/bayrak\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayraq\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayrağı\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayrak/gi, 'bayraq'],
    [/deniz/gi, 'dəniz'],
    [/dəniz/gi, 'deniz'],
    [/devlet/gi, 'dövlət'],
    [/bakü/gi, 'Bakı'],
    [/baku/gi, 'Bakı'],
  ];

  const prioritized: string[] = [];
  for (const [pattern, replacement] of swaps) {
    if (pattern.test(q)) {
      const swapped = q.replace(pattern, replacement);
      const entry = hintSuffix && !hasCity && !hasCountry ? `${swapped} ${hintSuffix}`.trim() : swapped;
      prioritized.push(entry);
    }
  }

  return Array.from(new Set([...prioritized, ...results])).slice(0, 6);
}

async function queryPhoton(query: string, limit = 4): Promise<PlaceCandidate[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('q', query);

    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KonumIzci/2.0',
      },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: Record<string, string | undefined>;
      }>;
    };

    const hits: PlaceCandidate[] = [];
    for (const f of data.features ?? []) {
      const coords = f.geometry?.coordinates;
      const p = f.properties ?? {};
      if (!coords || coords.length < 2) continue;
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      if (!isValidLatLon(lat, lon)) continue;

      const name = cleanText(p.name || p.street || p.locality || p.city, 120);
      if (!name) continue;
      const city = cleanText(p.city || p.county || p.state, 80);
      const country = cleanText(p.country, 80);
      const displayParts = [name, p.street && p.street !== name ? p.street : '', city, country].filter(Boolean);

      hits.push({
        name,
        displayName: cleanText(displayParts.join(', '), 240),
        city,
        country,
        latitude: lat,
        longitude: lon,
        radiusMeters: p.type === 'city' || p.type === 'state' ? 12000 : 180,
        source: 'photon',
        queryUsed: query,
      });
    }
    return hits;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function queryNominatim(query: string, limit = 3): Promise<PlaceCandidate[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('accept-language', 'tr');
    url.searchParams.set('q', query);

    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KonumIzci/2.0 (https://github.com)',
      },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{
      name?: string;
      display_name?: string;
      lat?: string;
      lon?: string;
      addresstype?: string;
      address?: Record<string, string | undefined>;
    }>;

    const hits: PlaceCandidate[] = [];
    for (const item of data ?? []) {
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (!isValidLatLon(lat, lon)) continue;
      const addr = item.address ?? {};
      const name = cleanText(
        item.name || item.display_name?.split(',')[0] || addr.road,
        120,
      );
      if (!name) continue;
      const city = cleanText(addr.city || addr.province || addr.town || addr.county, 80);
      const country = cleanText(addr.country, 80);

      hits.push({
        name,
        displayName: cleanText(item.display_name || name, 240),
        city,
        country,
        latitude: lat,
        longitude: lon,
        radiusMeters:
          item.addresstype === 'city' || item.addresstype === 'state' ? 12000 : 180,
        source: 'nominatim',
        queryUsed: query,
      });
    }
    return hits;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function scorePlaceCandidate(
  candidate: PlaceCandidate,
  cityHint: string,
  countryHint: string,
  referenceTokens: string[],
): number {
  let score = 0;
  const hay = normalizeForMatch(`${candidate.name} ${candidate.displayName} ${candidate.city} ${candidate.country}`);
  const nameNorm = normalizeForMatch(candidate.name);

  if (cityHint) {
    const cNorm = normalizeForMatch(cityHint);
    if (cNorm && hay.includes(cNorm)) score += 35;
  }
  if (countryHint) {
    const coNorm = normalizeForMatch(countryHint);
    if (coNorm && hay.includes(coNorm)) score += 20;
  }

  for (const token of referenceTokens) {
    if (token.length < 3) continue;
    if (nameNorm.includes(token)) {
      score += 18;
    } else if (hay.includes(token)) {
      score += 8;
    }
  }

  if (candidate.radiusMeters <= 500) score += 5;
  return score;
}

async function resolveVerifiedPlaces(
  queries: string[],
  cityHint: string,
  countryHint: string,
  referencePhrases: string[],
): Promise<PlaceCandidate[]> {
  const uniqueQueries = Array.from(
    new Set(
      queries
        .map((q) => cleanText(q, 140))
        .filter((q) => q.length >= 3),
    ),
  ).slice(0, 6);

  if (uniqueQueries.length === 0) return [];

  const settled = await Promise.allSettled([
    ...uniqueQueries.map((q) => queryPhoton(q, 4)),
    ...uniqueQueries.slice(0, 4).map((q) => queryNominatim(q, 3)),
  ]);

  const rawHits: PlaceCandidate[] = [];
  for (const s of settled) {
    if (s.status === 'fulfilled') {
      rawHits.push(...s.value);
    }
  }

  const referenceTokens = Array.from(
    new Set(
      referencePhrases
        .flatMap((p) => normalizeForMatch(p).split(' '))
        .filter((w) => w.length >= 3),
    ),
  );

  // Deduplicate close coordinates (keep higher-scored or Nominatim/more descriptive entry)
  const scored = rawHits
    .map((candidate) => ({
      candidate,
      score: scorePlaceCandidate(candidate, cityHint, countryHint, referenceTokens),
    }))
    .sort((a, b) => b.score - a.score);

  const deduped: PlaceCandidate[] = [];
  for (const entry of scored) {
    const isDuplicate = deduped.some(
      (existing) =>
        distanceMeters(
          existing.latitude,
          existing.longitude,
          entry.candidate.latitude,
          entry.candidate.longitude,
        ) < 90 &&
        normalizeForMatch(existing.name) === normalizeForMatch(entry.candidate.name),
    );
    if (!isDuplicate) {
      deduped.push(entry.candidate);
    }
    if (deduped.length >= 6) break;
  }

  return deduped;
}

const LOCATE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    found: {
      type: 'boolean',
      description: 'Whether a plausible landmark, sign, venue, or geographic area could be identified.',
    },
    country: { type: 'string', description: 'Country name in Turkish.' },
    city: { type: 'string', description: 'City or province name in Turkish.' },
    district: { type: 'string', description: 'District, neighborhood, boulevard, or street name.' },
    landmark: { type: 'string', description: 'Specific square, building, monument, mall, cafe, or venue name.' },
    latitude: { type: 'number', description: 'Estimated latitude (-90 to 90), 0 if completely unknown.' },
    longitude: { type: 'number', description: 'Estimated longitude (-180 to 180), 0 if completely unknown.' },
    radiusMeters: { type: 'number', description: 'Uncertainty radius in meters.' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    confidenceLabel: { type: 'string', description: 'Short Turkish confidence label.' },
    summary: { type: 'string', description: 'Concise Turkish explanation citing exact signs/words seen.' },
    detectedTexts: {
      type: 'array',
      description: 'EVERY visible word, phrase, sign, billboard, building name, plaque, or partial text seen anywhere in the photo including the background.',
      items: { type: 'string' },
    },
    searchQueries: {
      type: 'array',
      description: 'Up to 5 exact map search queries in BOTH native local language (e.g. Azerbaijani, Russian, Turkish) and English to pinpoint this exact spot on OpenStreetMap/Photon.',
      items: { type: 'string' },
    },
    clues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          observation: { type: 'string' },
        },
        required: ['category', 'observation'],
      },
    },
    alternatives: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          city: { type: 'string' },
          country: { type: 'string' },
          latitude: { type: 'number' },
          longitude: { type: 'number' },
          radiusMeters: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['label', 'city', 'country', 'latitude', 'longitude', 'radiusMeters', 'reason'],
      },
    },
    searchQuery: { type: 'string', description: 'Single best text query for Google Maps/OpenStreetMap.' },
    honestNote: { type: 'string', description: 'Short candid Turkish note about ambiguity if any.' },
  },
  required: [
    'found',
    'country',
    'city',
    'district',
    'landmark',
    'latitude',
    'longitude',
    'radiusMeters',
    'confidence',
    'confidenceLabel',
    'summary',
    'detectedTexts',
    'searchQueries',
    'clues',
    'alternatives',
    'searchQuery',
    'honestNote',
  ],
};

app.get('/api/search-places', async (req, res) => {
  const q = cleanText(req.query.q, 140);
  const city = cleanText(req.query.city, 80);
  const country = cleanText(req.query.country, 80);

  if (q.length < 2) {
    res.status(400).json({ error: 'Arama sorgusu en az 2 karakter olmalıdır.' });
    return;
  }

  try {
    const variants = buildLocalizedVariants(q, city, country);
    const places = await resolveVerifiedPlaces(variants, city, country, [q]);
    res.json({ places });
  } catch {
    res.status(502).json({ error: 'Harita araması şu anda yanıt vermedi.' });
  }
});

app.post('/api/locate', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'Sunucu API anahtarı yapılandırılmamış. Ayarlar > Secrets panelinden GEMINI_API_KEY değerini kontrol edin.',
      });
      return;
    }

    const body = req.body ?? {};
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({
        error: 'Desteklenmeyen dosya türü. Lütfen JPEG, PNG, WebP veya GIF yükleyin.',
      });
      return;
    }

    if (typeof body.imageBase64 !== 'string' || body.imageBase64.trim().length === 0) {
      res.status(400).json({
        error: 'Fotoğraf verisi boş veya okunamadı.',
      });
      return;
    }

    const stripped = body.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(stripped)) {
      res.status(400).json({ error: 'Geçersiz fotoğraf formatı.' });
      return;
    }

    const byteLength = Buffer.from(stripped, 'base64').byteLength;
    if (byteLength === 0 || byteLength > MAX_IMAGE_BYTES) {
      res.status(413).json({
        error: 'Fotoğraf boyutu çok büyük. Lütfen 10 MB altında bir görsel deneyin.',
      });
      return;
    }

    const countryHint = cleanText(body.countryHint, 120);
    const cityHint = cleanText(body.cityHint, 120);
    const extraHint = cleanText(body.extraHint, 300);
    const clientOcrTexts = Array.isArray(body.ocrTexts)
      ? body.ocrTexts
          .map((t: unknown) => cleanText(t, 80))
          .filter((t: string) => t.length >= 2)
          .slice(0, 25)
      : [];

    const hintLines: string[] = [];
    if (countryHint) hintLines.push(`Kullanıcının belirttiği ülke: ${countryHint}`);
    if (cityHint) hintLines.push(`Kullanıcının belirttiği şehir / bölge: ${cityHint}`);
    if (extraHint) hintLines.push(`Kullanıcının ek notu: ${extraHint}`);
    if (clientOcrTexts.length > 0) {
      hintLines.push(`Tarayıcı OCR ile okunan ham metin parçaları: ${clientOcrTexts.join(' | ')}`);
    }

    const userPrompt = [
      'GÖREV: Bu fotoğrafın çekildiği GERÇEK noktayı hem yazıları hem de YAZI OLMASA BİLE tüm bina, mimari ve manzara detaylarını didik didik inceleyerek bul.',
      hintLines.length > 0
        ? `\n${hintLines.join('\n')}\nKullanıcının verdiği ülke/şehir ipucunu temel al; ancak görsel kanıt açıkça başka bir yere işaret ediyorsa dürüstçe belirt.`
        : '\nKullanıcı ülke/şehir belirtmedi; tüm görsel kanıtları sıfırdan analiz et.',
      '\nADIM 1 — MİMARİ VE MANZARA İNCELEMESİ (YAZI OLMASA BİLE):',
      '- Bina cephe malzemesi ve rengi (örn. Bakü aqlay/sarı kireçtaşı, cam kule, Sovyet dönemi panel/stalinka, Osmanlı ahşap/taş, Avrupa tuğla).',
      '- Pencere, balkon, korkuluk, çatı, kubbe, kemer ve sütun biçimleri.',
      '- Arka plan ufuk çizgisi: deniz/göl/dağ açısı, karşı kıyı, köprü, dev bayrak direği, kule, dönme dolap, cami minaresi, anıt veya yüksek siluet binalar (örn. Flame Towers, Crystal Hall, Kız Kulesi, Galata, Haliç, Boğaz vb.).',
      '- Zemin ve sokak altyapısı: kaldırım taşları, bordür, bank, sokak lambası direği, bariyer, trafik levhası ve asfalt çizgileri.',
      '- Bitki örtüsü, mevsim, güneş/gölge açısı ve deniz/gökyüzü rengi.',
      '\nADIM 2 — ARKA PLAN YAZI OKUMA (VARSAYSA):',
      '- Ön plandan en uzak arka plana kadar tabelaları, meydan/AVM/bina üstü harfleri, dükkan/kafe logolarını, otobüs/plaka yazılarını eksiksiz `detectedTexts` içine yaz. Hiç yazı yoksa `detectedTexts` dizisini boş bırak (`[]`), asla yazı uydurma.',
      '\nADIM 3 — KESİN KOORDİNAT VE DÜRÜSTLÜK:',
      '- Yalnızca gerçekten eşleştirdiğin somut bir yer/bina/meydan varsa `searchQueries` dizisine yerel resmi adını ekle (genel "park", "meydan", "street", "cafe" gibi tekil belirsiz kelimeler EKLEME).',
      '- Eğer tekil/kesin bir yapı görünüyorsa `latitude`/`longitude` koordinatını o noktanın gerçek koordinatına yakın ver ve `radiusMeters` değerini gerçekçi tut.',
      '- Eğer ön planda kişi olsa bile arka plandaki bina/kıyı/manzaradan yer bulunabiliyorsa mutlaka değerlendir. Gerçekten ayırt edici hiçbir ipucu yoksa uydurma adres verme, `confidence: "low"` ve geniş `radiusMeters` kullan.',
    ].join('\n');

    const systemInstruction =
      'Sen dünya çapında mimari, coğrafya ve görsel konum (GeoGuessr / OSINT) uzmanısın. Her zaman Türkçe yanıt ver. Fotoğrafta yazı olmasa bile binaları, ufuk çizgisini, sokak lambalarını, kaldırımları, kıyıları ve simge yapıları didik didik incele. Asla ilgisiz bir meydan veya rastgele semt uydurma; emin olmadığın noktada açık ve dürüst ol.';

    let interaction;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: [
            {
              type: 'image',
              mime_type: mimeType,
              data: stripped,
            },
            {
              type: 'text',
              text: userPrompt,
            },
          ],
          generation_config: {
            thinking_level: 'medium',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: LOCATE_RESPONSE_SCHEMA,
          },
          store: false,
        });
        break;
      } catch (err) {
        lastError = err;
        if (attempt === 0 && isRetryableError(err)) {
          await new Promise((r) => setTimeout(r, extractRetryDelay(attempt)));
          continue;
        }
        throw err;
      }
    }

    if (!interaction) {
      throw lastError ?? new Error('Modelden yanıt alınamadı.');
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({
        error: 'Görsel analiz tamamlandı ancak yapılandırılmış konum yanıtı üretilemedi.',
      });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      res.status(502).json({
        error: 'Konum analizi yanıtı çözümlenemedi. Lütfen tekrar deneyin.',
      });
      return;
    }

    const aiDetectedTexts = Array.isArray(parsed.detectedTexts)
      ? parsed.detectedTexts
          .map((t: unknown) => cleanText(t, 120))
          .filter((t: string) => t.length >= 2)
          .slice(0, 20)
      : [];

    const allDetectedTexts = Array.from(new Set([...aiDetectedTexts, ...clientOcrTexts])).slice(0, 25);

    const aiSearchQueries = Array.isArray(parsed.searchQueries)
      ? parsed.searchQueries
          .map((q: unknown) => cleanText(q, 140))
          .filter((q: string) => q.length >= 4)
          .slice(0, 5)
      : [];

    const landmark = cleanText(parsed.landmark, 120);
    const district = cleanText(parsed.district, 120);
    const city = cleanText(parsed.city, 80);
    const country = cleanText(parsed.country, 80);
    const singleSearchQuery = cleanText(parsed.searchQuery, 180);

    // Filter out overly generic words so random unrelated places never hijack coordinates
    const GENERIC_WORDS = new Set([
      'meydan', 'meydani', 'park', 'parki', 'bulvar', 'bulvari', 'cadde', 'caddesi',
      'sokak', 'kuc', 'kuce', 'kucesi', 'prospekt', 'prospekti', 'avenue', 'street',
      'road', 'square', 'plaza', 'mall', 'center', 'merkez', 'merkezi', 'cafe', 'kafe',
      'restoran', 'restaurant', 'hotel', 'otel', 'bina', 'deniz', 'sahil', 'sehir',
      'baki', 'baku', 'azerbaycan', 'istanbul', 'turkiye', 'ankara', 'izmir', 'dovlet',
    ]);

    function hasDistinctiveOverlap(hitName: string, refList: string[]): boolean {
      const hitTokens = normalizeForMatch(hitName)
        .split(' ')
        .filter((t) => t.length >= 4 && !GENERIC_WORDS.has(t));
      if (hitTokens.length === 0) return false;

      const refTokens = new Set(
        refList
          .flatMap((p) => normalizeForMatch(p).split(' '))
          .filter((t) => t.length >= 4 && !GENERIC_WORDS.has(t)),
      );
      if (refTokens.size === 0) return false;

      const shared = hitTokens.filter((t) => refTokens.has(t));
      return shared.length >= 1 && shared.length / hitTokens.length >= 0.5;
    }

    // Only run Photon/OSM place lookup when we have a specific landmark or multi-word sign
    const targetCity = city || cityHint;
    const targetCountry = country || countryHint;
    const expandedQueries: string[] = [];

    if (landmark && landmark.length >= 4) {
      expandedQueries.push(...buildLocalizedVariants(landmark, targetCity, targetCountry));
    }
    for (const q of aiSearchQueries.slice(0, 3)) {
      if (q.includes(' ') || !GENERIC_WORDS.has(normalizeForMatch(q))) {
        expandedQueries.push(...buildLocalizedVariants(q, targetCity, targetCountry));
      }
    }
    for (const phrase of aiDetectedTexts.filter((t) => t.includes(' ') && t.length >= 6).slice(0, 2)) {
      expandedQueries.push(...buildLocalizedVariants(phrase, targetCity, targetCountry));
    }

    const referencePhrases = [landmark, ...aiSearchQueries, ...aiDetectedTexts].filter(Boolean);
    const verifiedPlaces =
      expandedQueries.length > 0
        ? await resolveVerifiedPlaces(expandedQueries, targetCity, targetCountry, referencePhrases)
        : [];

    // Keep ONLY verified places whose distinctive name genuinely matches the landmark/sign
    const strongVerifiedPlaces = verifiedPlaces.filter((hit) =>
      hasDistinctiveOverlap(hit.name, referencePhrases),
    );

    let confidence: 'high' | 'medium' | 'low' =
      parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
        ? parsed.confidence
        : 'low';

    let finalLat: number | null =
      Boolean(parsed.found) &&
      isValidLatLon(parsed.latitude, parsed.longitude) &&
      !(parsed.latitude === 0 && parsed.longitude === 0)
        ? Number(parsed.latitude)
        : null;
    let finalLon: number | null = finalLat !== null ? Number(parsed.longitude) : null;
    let finalRadius = clampRadius(
      parsed.radiusMeters,
      confidence === 'high' ? 250 : confidence === 'medium' ? 3500 : 50000,
    );
    let finalLandmark = landmark;
    let finalCity = city || cityHint;
    let finalCountry = country || countryHint;
    let finalLabel =
      cleanText(parsed.confidenceLabel, 60) ||
      (confidence === 'high'
        ? 'Yüksek eşleşme'
        : confidence === 'medium'
          ? 'Orta güven tahmini'
          : 'Geniş bölge tahmini');

    // Only snap AI coordinate to OSM/Photon when there is a STRONG distinctive name match AND close distance
    if (strongVerifiedPlaces.length > 0) {
      const topHit = strongVerifiedPlaces[0];
      if (finalLat === null) {
        finalLat = topHit.latitude;
        finalLon = topHit.longitude;
        finalRadius = Math.max(120, Math.min(topHit.radiusMeters, 1500));
        finalLandmark = finalLandmark || topHit.name;
        finalCity = finalCity || topHit.city;
        finalCountry = finalCountry || topHit.country;
        confidence = 'medium';
        finalLabel = 'Harita kaydıyla eşleşti';
      } else if (
        finalLon !== null &&
        distanceMeters(finalLat, finalLon, topHit.latitude, topHit.longitude) < 8000
      ) {
        finalLat = topHit.latitude;
        finalLon = topHit.longitude;
        finalRadius = Math.min(finalRadius, Math.max(120, topHit.radiusMeters));
        finalLandmark = finalLandmark || topHit.name;
        finalCity = finalCity || topHit.city;
        finalCountry = finalCountry || topHit.country;
        if (confidence === 'medium') {
          confidence = 'high';
          finalLabel = 'Haritada doğrulandı';
        }
      }
    }

    const clues = Array.isArray(parsed.clues)
      ? parsed.clues
          .filter(
            (item): item is { category?: unknown; observation?: unknown } =>
              typeof item === 'object' && item !== null,
          )
          .map((item) => ({
            category: cleanText(item.category, 60) || 'Görsel ipucu',
            observation: cleanText(item.observation, 300),
          }))
          .filter((item) => item.observation.length > 0)
          .slice(0, 8)
      : [];

    const aiAlternatives = Array.isArray(parsed.alternatives)
      ? parsed.alternatives
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === 'object' && item !== null && isValidLatLon(item.latitude, item.longitude),
          )
          .map((item) => ({
            label: cleanText(item.label, 100) || 'Alternatif konum',
            city: cleanText(item.city, 80),
            country: cleanText(item.country, 80),
            latitude: Number(item.latitude),
            longitude: Number(item.longitude),
            radiusMeters: clampRadius(item.radiusMeters, 15000),
            reason: cleanText(item.reason, 220),
            source: 'ai' as const,
          }))
          .filter((item) => !(item.latitude === 0 && item.longitude === 0))
          .slice(0, 3)
      : [];

    // Merge ONLY strong verified OSM/Photon hits as alternatives so unrelated places never clutter results
    const mergedAlternatives: Array<{
      label: string;
      city: string;
      country: string;
      latitude: number;
      longitude: number;
      radiusMeters: number;
      reason: string;
      source: 'ai' | 'photon' | 'nominatim';
    }> = [...aiAlternatives];
    for (const hit of strongVerifiedPlaces) {
      if (finalLat !== null && finalLon !== null) {
        if (distanceMeters(finalLat, finalLon, hit.latitude, hit.longitude) < 120) continue;
      }
      const alreadyExists = mergedAlternatives.some(
        (alt) => distanceMeters(alt.latitude, alt.longitude, hit.latitude, hit.longitude) < 120,
      );
      if (!alreadyExists && mergedAlternatives.length < 4) {
        mergedAlternatives.push({
          label: hit.name,
          city: hit.city,
          country: hit.country,
          latitude: hit.latitude,
          longitude: hit.longitude,
          radiusMeters: hit.radiusMeters,
          reason: `Harita kaydıyla "${hit.name}" olarak eşleşti.`,
          source: hit.source,
        });
      }
    }

    res.json({
      found: finalLat !== null && finalLon !== null,
      country: finalCountry,
      city: finalCity,
      district,
      landmark: finalLandmark,
      latitude: finalLat,
      longitude: finalLon,
      radiusMeters: finalRadius,
      confidence,
      confidenceLabel: finalLabel,
      summary: cleanText(parsed.summary, 650),
      clues,
      alternatives: mergedAlternatives.slice(0, 4),
      detectedTexts: allDetectedTexts,
      searchQueries: Array.from(new Set(expandedQueries)).slice(0, 6),
      verifiedPlaces: strongVerifiedPlaces.slice(0, 4),
      searchQuery: singleSearchQuery || [finalLandmark, finalCity, finalCountry].filter(Boolean).join(' '),
      honestNote: cleanText(parsed.honestNote, 360),
    });
  } catch (err) {
    const status = (err as { status?: number })?.status;
    const message = String((err as { message?: string })?.message || '');
    console.error('Locate error:', status, message);

    if (status === 403 || (status === 400 && /api[_ ]?key/i.test(message))) {
      res.status(403).json({
        error: 'API anahtarı geçersiz veya yetkisiz. Lütfen Settings > Secrets panelinden kontrol edin.',
      });
      return;
    }
    if (status === 429) {
      res.status(429).json({
        error: 'İstek kotası geçici olarak doldu. Biraz bekleyip tekrar deneyin.',
      });
      return;
    }

    res.status(500).json({
      error: 'Görsel konum analizi sırasında bir hata oluştu. Lütfen tekrar deneyin.',
    });
  }
});

app.get('/api/reverse-geocode', async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);

  if (!isValidLatLon(lat, lon)) {
    res.status(400).json({ error: 'Geçersiz enlem veya boylam değeri.' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('zoom', '18');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('accept-language', 'tr');

    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KonumIzci/2.0 (https://github.com)',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      res.status(502).json({ error: 'Adres sorgusu yanıt vermedi.' });
      return;
    }

    const data = (await response.json()) as {
      display_name?: string;
      address?: Record<string, string | undefined>;
    };
    const addr = data.address ?? {};

    res.json({
      displayName: cleanText(data.display_name, 300),
      road: cleanText(addr.road || addr.pedestrian || addr.footway, 120) || null,
      neighbourhood: cleanText(addr.neighbourhood || addr.quarter, 120) || null,
      suburb: cleanText(addr.suburb || addr.city_district || addr.town, 120) || null,
      city: cleanText(addr.city || addr.province || addr.municipality || addr.village, 120) || null,
      state: cleanText(addr.state || addr.region, 120) || null,
      country: cleanText(addr.country, 100) || null,
      postcode: cleanText(addr.postcode, 30) || null,
    });
  } catch {
    res.status(502).json({ error: 'Adres bilgisi alınamadı.' });
  } finally {
    clearTimeout(timeout);
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Konum İzci server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
