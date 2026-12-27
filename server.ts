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
  source: 'photon' | 'nominatim' | 'overpass';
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
    url.searchParams.set('accept-language', 'az');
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

function escapeOverpassRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '');
}

async function queryOverpass(
  query: string,
  around?: { lat: number; lon: number },
): Promise<PlaceCandidate[]> {
  const tokens = normalizeForMatch(query)
    .split(' ')
    .filter((t) => t.length >= 4 && !/^\d+$/.test(t))
    .slice(0, 3);
  if (tokens.length === 0) return [];

  const pattern = tokens.map(escapeOverpassRegex).join('|');
  const scope = around ? `(around:60000,${around.lat},${around.lon})` : '';
  const ql = `[out:json][timeout:5];nwr["name"~"${pattern}",i]${scope};out center 6;`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'YerTap/3.0',
      },
      body: `data=${encodeURIComponent(ql)}`,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      elements?: Array<{
        lat?: number;
        lon?: number;
        center?: { lat?: number; lon?: number };
        tags?: Record<string, string | undefined>;
      }>;
    };

    const hits: PlaceCandidate[] = [];
    for (const el of data.elements ?? []) {
      const lat = Number(el.lat ?? el.center?.lat);
      const lon = Number(el.lon ?? el.center?.lon);
      if (!isValidLatLon(lat, lon)) continue;
      const tags = el.tags ?? {};
      const name = cleanText(tags.name, 120);
      if (!name) continue;
      const city = cleanText(tags['addr:city'] || tags['addr:district'] || '', 80);
      const country = cleanText(tags['addr:country'] || '', 80);
      hits.push({
        name,
        displayName: cleanText([name, city, country].filter(Boolean).join(', '), 240),
        city,
        country,
        latitude: lat,
        longitude: lon,
        radiusMeters: 80,
        source: 'overpass',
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
  around?: { lat: number; lon: number },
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
    ...(around ? uniqueQueries.slice(0, 3).map((q) => queryOverpass(q, around)) : []),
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
    country: { type: 'string', description: 'Ölkə adı Azərbaycan dilində.' },
    city: { type: 'string', description: 'Şəhər və ya rayon adı Azərbaycan dilində.' },
    district: { type: 'string', description: 'Rayon, məhəllə, bulvar və ya küçə adı.' },
    landmark: { type: 'string', description: 'Konkret eşsiz meydan, bina, qüllə, abidə, ticarət mərkəzi və ya məkanın adı (qısa).' },
    latitude: { type: 'number', description: 'Təxmini enlik (-90..90), tamamilə naməlumdursa 0.' },
    longitude: { type: 'number', description: 'Təxmini uzunluq (-180..180), tamamilə naməlumdursa 0.' },
    radiusMeters: { type: 'number', description: 'Qeyri-müəyyənlik radiusu metrlə.' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    confidenceLabel: { type: 'string', description: 'Qısa Azərbaycandilli etimad etiketi.' },
    summary: { type: 'string', description: 'Görünən dəqiq əlamətlərə/yazılara əsaslanan qısa Azərbaycandilli izah.' },
    detectedTexts: {
      type: 'array',
      description: 'Şəkildəki BÜTÜN görünən söz, lövhə, reklam, bina adı, plakat və ya qismən mətnlər (fon daxil).',
      items: { type: 'string' },
    },
    searchQueries: {
      type: 'array',
      description: 'Bu dəqiq nöqtəni OpenStreetMap/Photon/Nominatim-də tapmaq üçün 5-ə qədər dəqiq axtarış sorğusu — həm yerli rəsmi dildə (Azərbaycan, rus, türk), həm də ingiliscə.',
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
      description: 'Əmin deyilsənsə, bənzər 3–4 yer: qısa ad, şəhər, ölkə, koordinat, səbəb.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Qısa yer adı.' },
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
    searchQuery: { type: 'string', description: 'Google Maps/OpenStreetMap üçün ən yaxşı tək mətn sorğusu.' },
    honestNote: { type: 'string', description: 'Qeyri-müəyyənlik varsa qısa səmimi Azərbaycandilli qeyd.' },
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
    res.status(400).json({ error: 'Axtarış sorğusu ən azı 2 simvol olmalıdır.' });
    return;
  }

  try {
    const variants = buildLocalizedVariants(q, city, country);
    const places = await resolveVerifiedPlaces(variants, city, country, [q]);
    res.json({ places });
  } catch {
    res.status(502).json({ error: 'Xəritə axtarışı hazırda cavab vermir.' });
  }
});

app.post('/api/locate', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'Server API açarı təyin olunmayıb. GEMINI_API_KEY dəyərini yoxlayın.',
      });
      return;
    }

    const body = req.body ?? {};
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({
        error: 'Bu fayl növü dəstəklənmir. JPEG, PNG, WebP və ya GIF yükləyin.',
      });
      return;
    }

    if (typeof body.imageBase64 !== 'string' || body.imageBase64.trim().length === 0) {
      res.status(400).json({
        error: 'Şəkil məlumatı boşdur və ya oxunmadı.',
      });
      return;
    }

    const stripped = body.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(stripped)) {
      res.status(400).json({ error: 'Şəkil formatı yanlışdır.' });
      return;
    }

    const byteLength = Buffer.from(stripped, 'base64').byteLength;
    if (byteLength === 0 || byteLength > MAX_IMAGE_BYTES) {
      res.status(413).json({
        error: 'Şəkil çox böyükdür. 10 MB-dan kiçik şəkil istifadə edin.',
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
    if (countryHint) hintLines.push(`İstifadəçinin qeyd etdiyi ölkə: ${countryHint}`);
    if (cityHint) hintLines.push(`İstifadəçinin qeyd etdiyi şəhər / rayon: ${cityHint}`);
    if (extraHint) hintLines.push(`İstifadəçinin əlavə qeydi: ${extraHint}`);
    if (clientOcrTexts.length > 0) {
      hintLines.push(`Brauzer OCR ilə oxunan xam mətn parçaları: ${clientOcrTexts.join(' | ')}`);
    }

    const userPrompt = [
      'VƏZİFƏ: Bu şəklin çəkildiyi DƏQİQ yeri həm yazıları, həm də YAZI OLMASA BELƏ bütün memarlıq və mənzərə detallarını diqqətlə araşdıraraq tap.',
      hintLines.length > 0
        ? `\n${hintLines.join('\n')}\nİstifadəçinin verdiyi ölkə/şəhər ipucunu nəzərə al; amma vizual dəlillər açıq şəkildə başqa yeri göstərirsə, dürüstcə bildir.`
        : '\nİstifadəçi ölkə/şəhər qeyd etməyib; bütün vizual dəlilləri sıfırdan təhlil et.',
      '\nADDIM 1 — EŞSİZ DETALLARIN ARAŞDIRILMASI (YAZI OLMASA BELƏ):',
      '- Ən vacib sual: Bu yerdə NƏ EŞSİZ, TƏKRARLANMAZDIR? Eyni şəhərdə oxşar tikililərlə (eyni vaxtda tikilmiş qüllələr, eyni üslublu binalar) səhv salma. Dəqiq fərqləndirici detalları tap və onları `clues` içinə yaz.',
      '- Yüksək binalar və qüllələr üçün: qüllə sayı, hər qüllənin forması (alov, əyri, bükülmüş, piramida, silindr), fasad naxışı və örtüyü (şüşə, mərmər, ağ daş, alüminium panellər), tac/teppə hissəsi, dam örtüyü, künc bucaqları, tikmə materialı, tikilmə dövrünün üslubu.',
      '- Bina cəbhəsi: pəncərə ritmi və ölçüsü, eyvanlar, məhəccərlər, tağlar, sütunlar, kərpic/daş/panel işləməsi.',
      '- Uzaq fon silueti: dəniz/göl/dağ, qarşı sahil, körpü, nəhəng bayraq dirəyi, qüllə, dönər çarx, məscid minarəsi, abidə, tanınan yüksəklik siluetləri (məs. Flame Towers, Crystal Hall, Qız Qalası, Galata, Xəzər sahilləri və s.).',
      '- Küçə və zəmin: səki daşları, bordür, skamya, işıq dirəyi, maneə, yol nişanları, asfalt xətləri, avtomobillərin marka/model/plaka formatı.',
      '- Ərazinin bitki örtüyü, fəsili, günəş/kölgə istiqaməti, dəniz/göy rəngi.',
      '\nADDIM 2 — FONDAN YAZILARI OXU (VARSA):',
      '- Ön plandan ən uzaq fona kimi bütün lövhələri, meydan/ticarət mərkəzi/bina üstü hərfləri, mağaza/kafe loqosunu, avtobus/nömrə nişanlarını tam `detectedTexts` siyahısına yaz. Mətn yoxdursa `detectedTexts` boş burax (`[]`), əsla yazı uydurma.',
      '\nADDIM 3 — XƏRİTƏ ÜÇÜN DƏQİQ SORĞULAR:',
      '- `searchQueries` siyahısına tapdığın binanın/meydanın YERLİ RƏSMİ ADINI və İNGİLİSCƏ adını yaz (OpenStreetMap/Photon/Nominatim-də tapılacaq formada). Eyni şəhərdə oxşar adlı başqa yer varsa, onları qarışdırma — dəqiq adı yaz.',
      '- Yalnız əmin olduğun eşsiz bir yer varsa `confidence: "high"` qoy. Bir neçə oxşar yer mümkünsə, `confidence: "medium"` seçib `alternatives` siyahısına 3–4 oxşar yeri ayrı-ayrı qeyd et (hər biri üçün qısa ad, şəhər, ölkə, koordinat, səbəb).',
      '- Heç bir fərqləndirici dəlil yoxdursa uydurma ünvan vermə, `confidence: "low"` qoy və geniş radius istifadə et.',
      '- SÜRƏT: qısa və dəqiq yaz, uzun izah etmə.',
    ].join('\n');

    const systemInstruction =
      'Sən dünya səviyyəli memarlıq, coğrafiya və görüntü əsaslı yer tapma (GeoGuessr / OSINT) mütəxəssisisən. Həmişə Azərbaycan dilində cavab ver. Şəkildəki hər detalı — binaların eşsiz memarlığı, siluet, material, yazılar, işıq dirəkləri, səkilər və üfüq xəttini — diqqətlə araşdır. Eyni şəhərdəki oxşar tikililərlə qarışdırma; yalnız həqiqətən uyğun gələn yeri adlandır. Əmin olmadıqda dürüst ol və alternativləri göstər.';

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
            thinking_level: 'low',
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
        error: 'Vizual analiz bitdi, amma strukturlaşdırılmış yer cavabı yaradılmadı.',
      });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      res.status(502).json({
        error: 'Yer analizi cavabı oxunmadı. Yenidən cəhd edin.',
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
    const around =
      isValidLatLon(parsed.latitude, parsed.longitude) &&
      !(parsed.latitude === 0 && parsed.longitude === 0)
        ? { lat: Number(parsed.latitude), lon: Number(parsed.longitude) }
        : undefined;
    const verifiedPlaces =
      expandedQueries.length > 0
        ? await resolveVerifiedPlaces(
            expandedQueries,
            targetCity,
            targetCountry,
            referencePhrases,
            around,
          )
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
        ? 'Dəqiq uyğunluq'
        : confidence === 'medium'
          ? 'Orta ehtimal'
          : 'Geniş ərazi təxmini');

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
        finalLabel = 'Xəritə qeydi ilə uyğunlaşdı';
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
          finalLabel = 'Xəritədə təsdiqləndi';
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
            label: cleanText(item.label, 100) || 'Alternativ yer',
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
      source: 'ai' | 'photon' | 'nominatim' | 'overpass';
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
          reason: `Xəritə qeydi ilə "${hit.name}" kimi uyğunlaşdı.`,
          source: hit.source,
        });
      }
    }

    const candidateEntries: Array<{
      label: string;
      city: string;
      country: string;
      latitude: number;
      longitude: number;
      radiusMeters: number;
      reason: string;
      source: 'ai' | 'photon' | 'nominatim' | 'overpass';
    }> = [];

    if (finalLat !== null && finalLon !== null) {
      candidateEntries.push({
        label: finalLandmark || district || finalCity || finalCountry || 'Naməlum yer',
        city: finalCity,
        country: finalCountry,
        latitude: finalLat,
        longitude: finalLon,
        radiusMeters: finalRadius,
        reason: finalLabel,
        source: 'ai',
      });
    }

    for (const alt of mergedAlternatives) {
      if (candidateEntries.length >= 4) break;
      const alreadyHas = candidateEntries.some(
        (c) => distanceMeters(c.latitude, c.longitude, alt.latitude, alt.longitude) < 120,
      );
      if (!alreadyHas) candidateEntries.push({ ...alt });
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
      candidates: candidateEntries,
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
        error: 'API açarı yanlışdır və ya icazə yoxdur.',
      });
      return;
    }
    if (status === 429) {
      res.status(429).json({
        error: 'Sorğu limiti müvəqqəti doldu. Bir az gözləyib yenidən cəhd edin.',
      });
      return;
    }

    res.status(500).json({
      error: 'Vizual yer analizi zamanı xəta baş verdi. Yenidən cəhd edin.',
    });
  }
});

app.get('/api/reverse-geocode', async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);

  if (!isValidLatLon(lat, lon)) {
    res.status(400).json({ error: 'Enlik və ya uzunluq dəyəri yanlışdır.' });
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
    url.searchParams.set('accept-language', 'az');

    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KonumIzci/2.0 (https://github.com)',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      res.status(502).json({ error: 'Ünvan sorğusu cavab vermədi.' });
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
    res.status(502).json({ error: 'Ünvan məlumatı alınmadı.' });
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
