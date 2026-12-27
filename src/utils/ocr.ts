import type { PlaceCandidate } from '../types';
import { prepareOcrCanvasDataUrls } from './image';

export interface OcrExtractionResult {
  rawText: string;
  phrases: string[];
  words: string[];
  lines: string[];
}

export interface PlaceHint {
  name: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
}

const STOP_WORDS = new Set([
  've', 'ile', 'bir', 'bu', 'da', 'de', 'də', 'və', 'üçün', 'ucun', 'olan', 'kimi',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'you', 'your',
  'our', 'all', 'not', 'but', 'have', 'has', 'can', 'will', 'için', 'gibi', 'daha',
  'çox', 'cox', 'ən', 'en', 'ki', 'mi', 'mı', 'mu', 'mü',
]);

const GENERIC_PLACE_WORDS = new Set([
  'meydan', 'meydani', 'meydanı', 'park', 'parki', 'parkı', 'bulvar', 'bulvari', 'bulvarı',
  'caddesi', 'kuc', 'kuce', 'kucesi', 'küçə', 'küçəsi', 'prospekt', 'prospekti', 'avenue',
  'street', 'road', 'square', 'plaza', 'mall', 'center', 'merkez', 'merkezi', 'cafe', 'kafe',
  'restoran', 'restaurant', 'hotel', 'otel', 'bina', 'deniz', 'dəniz', 'sahil', 'sehir', 'şəhər',
  'azerbaycan', 'azərbaycan', 'baki', 'bakı', 'baku', 'istanbul', 'turkiye', 'türkiyə', 'ankara',
  'dovlet', 'dövlət', 'milli', 'xalq', 'böyük', 'boyuk', 'kicik', 'kiçik', 'yeni', 'köhnə', 'kohne',
  'mərkəz', 'markaz', 'ticarət', 'ticaret', 'mərkəzi', 'şirkət', 'sirket', 'bank', 'market',
]);

const COUNTRY_CAPITALS: Record<string, [number, number]> = {
  az: [40.4093, 49.8671],
  tr: [39.9334, 32.8597],
  ge: [41.7151, 44.8271],
  ru: [55.7558, 37.6173],
  ir: [35.6892, 51.389],
  kz: [51.1694, 71.4491],
  am: [40.1792, 44.4991],
  uz: [41.2995, 69.2401],
  tm: [37.95, 58.3833],
  ua: [50.4501, 30.5234],
};

const KNOWN_PLACES: Array<{
  name: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
  aliases: string[];
}> = [
  { name: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.4093, lon: 49.8671, aliases: ['baki', 'baku', 'baki city'] },
  { name: 'Gəncə', country: 'Azərbaycan', countryCode: 'az', lat: 40.6828, lon: 46.3606, aliases: ['gence', 'ganja', 'gandza'] },
  { name: 'Sumqayıt', country: 'Azərbaycan', countryCode: 'az', lat: 40.5855, lon: 49.6317, aliases: ['sumqayit', 'sumgait', 'sumgayit'] },
  { name: 'Mingəçevir', country: 'Azərbaycan', countryCode: 'az', lat: 40.77, lon: 47.0489, aliases: ['mingecevir', 'mingachevir', 'mingechaur'] },
  { name: 'Lənkəran', country: 'Azərbaycan', countryCode: 'az', lat: 38.7543, lon: 48.8506, aliases: ['lenkeran', 'lankaran', 'lenkoran'] },
  { name: 'Şəki', country: 'Azərbaycan', countryCode: 'az', lat: 41.1919, lon: 47.1706, aliases: ['seki', 'sheki', 'shaki'] },
  { name: 'Naxçıvan', country: 'Azərbaycan', countryCode: 'az', lat: 39.209, lon: 45.4117, aliases: ['naxcivan', 'nakhchivan', 'nakhichevan'] },
  { name: 'Şuşa', country: 'Azərbaycan', countryCode: 'az', lat: 39.7537, lon: 46.7465, aliases: ['susa', 'shusha', 'shushi'] },
  { name: 'Quba', country: 'Azərbaycan', countryCode: 'az', lat: 41.3611, lon: 48.5134, aliases: ['quba', 'guba', 'kuba'] },
  { name: 'Qəbələ', country: 'Azərbaycan', countryCode: 'az', lat: 40.9814, lon: 47.846, aliases: ['qebele', 'gabala', 'qabala'] },
  { name: 'Şamaxı', country: 'Azərbaycan', countryCode: 'az', lat: 40.6314, lon: 48.6414, aliases: ['samaxi', 'shamakhi', 'shemakha'] },
  { name: 'Xaçmaz', country: 'Azərbaycan', countryCode: 'az', lat: 41.4644, lon: 48.8056, aliases: ['xacmaz', 'khachmaz', 'khachmas'] },
  { name: 'Yevlax', country: 'Azərbaycan', countryCode: 'az', lat: 40.6183, lon: 47.1503, aliases: ['yevlax', 'yevlakh', 'evlakh'] },
  { name: 'Salyan', country: 'Azərbaycan', countryCode: 'az', lat: 39.5962, lon: 48.9847, aliases: ['salyan', 'saljan'] },
  { name: 'Masallı', country: 'Azərbaycan', countryCode: 'az', lat: 39.0328, lon: 48.4847, aliases: ['masalli', 'masally'] },
  { name: 'Astara', country: 'Azərbaycan', countryCode: 'az', lat: 38.456, lon: 48.876, aliases: ['astara'] },
  { name: 'Göyçay', country: 'Azərbaycan', countryCode: 'az', lat: 40.6531, lon: 47.7406, aliases: ['goycay', 'goychay', 'geokchay'] },
  { name: 'Ağdam', country: 'Azərbaycan', countryCode: 'az', lat: 39.991, lon: 46.9277, aliases: ['agdam', 'aghdam'] },
  { name: 'Xankəndi', country: 'Azərbaycan', countryCode: 'az', lat: 39.8155, lon: 46.752, aliases: ['xankendi', 'khankendi', 'stepanakert'] },
  { name: 'Zaqatala', country: 'Azərbaycan', countryCode: 'az', lat: 41.6316, lon: 46.6448, aliases: ['zaqatala', 'zagatala'] },
  { name: 'Qazax', country: 'Azərbaycan', countryCode: 'az', lat: 41.0933, lon: 45.3661, aliases: ['qazax', 'gazakh', 'kazakh'] },
  { name: 'Tovuz', country: 'Azərbaycan', countryCode: 'az', lat: 40.9926, lon: 45.6283, aliases: ['tovuz'] },
  { name: 'Şəmkir', country: 'Azərbaycan', countryCode: 'az', lat: 40.8297, lon: 46.0178, aliases: ['semkir', 'shamkir'] },
  { name: 'Naftalan', country: 'Azərbaycan', countryCode: 'az', lat: 40.5067, lon: 46.82, aliases: ['naftalan'] },
  { name: 'Şirvan', country: 'Azərbaycan', countryCode: 'az', lat: 39.9378, lon: 48.929, aliases: ['sirvan', 'shirvan', 'ali bayramli'] },
  { name: 'Ağcabədi', country: 'Azərbaycan', countryCode: 'az', lat: 40.0502, lon: 47.4593, aliases: ['agcabedi', 'agjabadi'] },
  { name: 'Bərdə', country: 'Azərbaycan', countryCode: 'az', lat: 40.3744, lon: 47.1267, aliases: ['berde', 'barda'] },
  { name: 'Beyləqan', country: 'Azərbaycan', countryCode: 'az', lat: 39.775, lon: 47.6156, aliases: ['beyleqan', 'beylagan'] },
  { name: 'Biləsuvar', country: 'Azərbaycan', countryCode: 'az', lat: 39.4583, lon: 48.545, aliases: ['bilesuvar', 'bilasuvar'] },
  { name: 'Cəlilabad', country: 'Azərbaycan', countryCode: 'az', lat: 39.2052, lon: 48.4971, aliases: ['celilabad', 'jalilabad'] },
  { name: 'Füzuli', country: 'Azərbaycan', countryCode: 'az', lat: 39.6009, lon: 47.1431, aliases: ['fuzuli', 'fizuli'] },
  { name: 'İmişli', country: 'Azərbaycan', countryCode: 'az', lat: 39.87, lon: 48.06, aliases: ['imisli', 'imishli'] },
  { name: 'Kürdəmir', country: 'Azərbaycan', countryCode: 'az', lat: 40.3429, lon: 48.155, aliases: ['kurdemir', 'kurdamir'] },
  { name: 'Qusar', country: 'Azərbaycan', countryCode: 'az', lat: 41.4275, lon: 48.4306, aliases: ['qusar', 'gusar'] },
  { name: 'Sabirabad', country: 'Azərbaycan', countryCode: 'az', lat: 40.0086, lon: 48.477, aliases: ['sabirabad'] },
  { name: 'Siyəzən', country: 'Azərbaycan', countryCode: 'az', lat: 41.0761, lon: 49.1136, aliases: ['siyezen', 'siyazan'] },
  { name: 'Ucar', country: 'Azərbaycan', countryCode: 'az', lat: 40.5189, lon: 47.6542, aliases: ['ucar', 'udjar'] },
  { name: 'Zərdab', country: 'Azərbaycan', countryCode: 'az', lat: 40.2139, lon: 47.7097, aliases: ['zerdab', 'zardab'] },
  { name: 'Neftçala', country: 'Azərbaycan', countryCode: 'az', lat: 39.3583, lon: 49.2464, aliases: ['neftcala', 'neftchala'] },
  { name: 'Saatlı', country: 'Azərbaycan', countryCode: 'az', lat: 39.9319, lon: 48.3589, aliases: ['saatli', 'saatly'] },
  { name: 'Xırdalan', country: 'Azərbaycan', countryCode: 'az', lat: 40.4417, lon: 49.75, aliases: ['xirdalan', 'khirdalan'] },
  { name: 'İstanbul', country: 'Türkiyə', countryCode: 'tr', lat: 41.0082, lon: 28.9784, aliases: ['istanbul', 'stambul'] },
  { name: 'Ankara', country: 'Türkiyə', countryCode: 'tr', lat: 39.9334, lon: 32.8597, aliases: ['ankara'] },
  { name: 'İzmir', country: 'Türkiyə', countryCode: 'tr', lat: 38.4237, lon: 27.1428, aliases: ['izmir', 'smyrna'] },
  { name: 'Tbilisi', country: 'Gürcüstan', countryCode: 'ge', lat: 41.7151, lon: 44.8271, aliases: ['tbilisi', 'tiflis'] },
  { name: 'Moskva', country: 'Rusiya', countryCode: 'ru', lat: 55.7558, lon: 37.6173, aliases: ['moskva', 'moscow', 'moskova'] },
  { name: 'Təbriz', country: 'İran', countryCode: 'ir', lat: 38.0962, lon: 46.2738, aliases: ['tebriz', 'tabriz'] },
];

const COUNTRY_ALIASES: Array<{ name: string; code: string; aliases: string[] }> = [
  { name: 'Azərbaycan', code: 'az', aliases: ['azerbaycan', 'azerbaijan', 'azarbaijan'] },
  { name: 'Türkiyə', code: 'tr', aliases: ['turkiye', 'turkey', 'turchia'] },
  { name: 'Gürcüstan', code: 'ge', aliases: ['gurcustan', 'georgia', 'sakartvelo'] },
  { name: 'Rusiya', code: 'ru', aliases: ['rusiya', 'russia', 'rossiya'] },
  { name: 'İran', code: 'ir', aliases: ['iran'] },
  { name: 'Qazaxıstan', code: 'kz', aliases: ['qazaxistan', 'kazakhstan'] },
  { name: 'Ermənistan', code: 'am', aliases: ['ermenistan', 'armenia'] },
  { name: 'Özbəkistan', code: 'uz', aliases: ['ozbekistan', 'uzbekistan'] },
  { name: 'Türkmənistan', code: 'tm', aliases: ['turkmenistan'] },
  { name: 'Ukrayna', code: 'ua', aliases: ['ukrayna', 'ukraine'] },
];

function cleanPhrase(raw: string): string {
  return raw
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeForMatch(value: string): string {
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
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGenericWord(normalizedToken: string): boolean {
  return normalizedToken.length < 3 || STOP_WORDS.has(normalizedToken) || GENERIC_PLACE_WORDS.has(normalizedToken);
}

function hasWord(haystack: string, word: string): boolean {
  return ` ${haystack} `.includes(` ${word} `);
}

export function findPlaceHint(text: string): PlaceHint | null {
  const norm = normalizeForMatch(text);
  if (!norm) return null;

  let best: { place: (typeof KNOWN_PLACES)[number]; len: number } | null = null;
  for (const place of KNOWN_PLACES) {
    for (const alias of place.aliases) {
      const normAlias = normalizeForMatch(alias);
      if (normAlias.length >= 4 && hasWord(norm, normAlias)) {
        if (!best || normAlias.length > best.len) {
          best = { place, len: normAlias.length };
        }
      }
    }
  }

  if (best) {
    return {
      name: best.place.name,
      country: best.place.country,
      countryCode: best.place.countryCode,
      lat: best.place.lat,
      lon: best.place.lon,
    };
  }

  // Country-only fallback: keep the country, no fixed city.
  for (const country of COUNTRY_ALIASES) {
    for (const alias of country.aliases) {
      if (hasWord(norm, normalizeForMatch(alias))) {
        const cap = COUNTRY_CAPITALS[country.code] ?? [0, 0];
        return {
          name: country.name,
          country: country.name,
          countryCode: country.code,
          lat: cap[0],
          lon: cap[1],
        };
      }
    }
  }
  return null;
}

export async function runBrowserOcr(
  file: File,
  onProgress?: (label: string) => void,
): Promise<OcrExtractionResult> {
  onProgress?.('Yazı tanıma motoru yüklənir…');
  const [{ createWorker }, preparedUrls] = await Promise.all([
    import('tesseract.js'),
    prepareOcrCanvasDataUrls(file),
  ]);

  const logger = (msg: { status?: string; progress?: number }) => {
    if (msg.status === 'recognizing text' && typeof msg.progress === 'number') {
      onProgress?.(`Yazılar oxunur (%${Math.round(msg.progress * 100)})…`);
    } else if (msg.status === 'loading language traineddata') {
      onProgress?.('Dil paketi yüklənir…');
    }
  };

  let worker;
  try {
    worker = await createWorker('aze+tur+eng', 1, { logger });
  } catch {
    // If the Azerbaijani model fails to load, fall back to Turkish + English
    worker = await createWorker('tur+eng', 1, { logger });
  }

  try {
    const rawParts: string[] = [];
    for (const url of preparedUrls) {
      try {
        const result = await worker.recognize(url);
        if (result.data.text) rawParts.push(result.data.text);
      } catch {
        // Continue with the next pass
      }
    }
    const rawText = rawParts.join('\n');

    const phraseSet = new Set<string>();
    const wordSet = new Set<string>();
    const lineSet = new Set<string>();

    const lines = rawText
      .split(/\r?\n/)
      .map(cleanPhrase)
      .filter((line) => line.length >= 3);

    for (const line of lines) {
      const tokens = line
        .split(' ')
        .filter((t) => t.length >= 2 && /[a-zA-ZçğıöşüÇĞİÖŞÜəƏ0-9]/.test(t));

      const meaningful = tokens.filter(
        (t) => t.length >= 3 && !STOP_WORDS.has(t.toLowerCase()),
      );

      if (meaningful.length >= 2) {
        lineSet.add(meaningful.slice(0, 8).join(' '));
        phraseSet.add(meaningful.slice(0, 5).join(' '));
        for (let i = 0; i < meaningful.length - 1; i++) {
          phraseSet.add(`${meaningful[i]} ${meaningful[i + 1]}`);
        }
        for (let i = 0; i < meaningful.length - 2; i++) {
          phraseSet.add(`${meaningful[i]} ${meaningful[i + 1]} ${meaningful[i + 2]}`);
        }
      } else if (meaningful.length === 1) {
        wordSet.add(meaningful[0]);
      }

      for (const token of meaningful) {
        if (token.length >= 4 && !/^\d+$/.test(token)) {
          wordSet.add(token);
        }
      }
    }

    const phrases = Array.from(phraseSet).slice(0, 20);
    const words = Array.from(wordSet).slice(0, 24);
    const cleanLines = Array.from(lineSet).slice(0, 12);

    return { rawText, phrases, words, lines: cleanLines };
  } finally {
    await worker.terminate();
  }
}

export function buildLocalSearchVariants(
  baseQuery: string,
  cityHint: string,
  countryHint: string,
): string[] {
  const q = cleanPhrase(baseQuery);
  if (q.length < 2) return [];
  const out = new Set<string>();
  const hint = [cityHint.trim(), countryHint.trim()].filter(Boolean).join(' ');
  const qNorm = normalizeForMatch(q);

  const hasHint =
    (cityHint && qNorm.includes(normalizeForMatch(cityHint))) ||
    (countryHint && qNorm.includes(normalizeForMatch(countryHint)));

  const prioritized: string[] = [];

  // Common landmark naming variants for the photo caption/signs
  if (/(bayraq|bayrak|bayrağı|bayragi|flag)/i.test(q) && /(meydan|square|plaza)/i.test(q)) {
    prioritized.push('Dövlət Bayrağı Meydanı Bakı');
    prioritized.push('National Flag Square Baku');
  } else if (/(bayraq|bayrak|bayrağı|bayragi|flag)/i.test(q)) {
    prioritized.push(hint ? `Dövlət Bayrağı Meydanı ${hint}` : 'Dövlət Bayrağı Meydanı');
  }

  const swaps: Array<[RegExp, string]> = [
    [/bayrak\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayraq\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayrak/gi, 'bayraq'],
    [/bayrağı/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayragi/gi, 'Dövlət Bayrağı Meydanı'],
    [/deniz/gi, 'dəniz'],
    [/dəniz/gi, 'deniz'],
    [/devlet/gi, 'dövlət'],
    [/bakü/gi, 'Bakı'],
    [/baku/gi, 'Bakı'],
    [/gence/gi, 'Gəncə'],
    [/seki/gi, 'Şəki'],
  ];

  for (const [regex, replacement] of swaps) {
    if (regex.test(q)) {
      const alt = q.replace(regex, replacement);
      prioritized.push(hint && !hasHint ? `${alt} ${hint}` : alt);
    }
  }

  if (hint && !hasHint) {
    out.add(`${q} ${hint}`);
  } else {
    out.add(q);
  }
  out.add(q);

  return Array.from(new Set([...prioritized, ...out])).slice(0, 6);
}

export interface SearchBias {
  lat: number;
  lon: number;
}

export async function searchFreeMapDirect(
  query: string,
  cityHint = '',
  countryHint = '',
  bias?: SearchBias,
  countryCode?: string,
): Promise<PlaceCandidate[]> {
  const variants = buildLocalSearchVariants(query, cityHint, countryHint);
  if (variants.length === 0) return [];

  const allHits: PlaceCandidate[] = [];
  const seen = new Set<string>();

  await Promise.allSettled(
    variants.map(async (q) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const url = new URL('https://photon.komoot.io/api/');
        url.searchParams.set('limit', '6');
        url.searchParams.set('q', q);
        if (bias && bias.lat !== 0 && bias.lon !== 0) {
          url.searchParams.set('lat', String(bias.lat));
          url.searchParams.set('lon', String(bias.lon));
        }
        const res = await fetch(url.toString(), { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: Record<string, string | undefined>;
          }>;
        };

        for (const f of data.features ?? []) {
          const coords = f.geometry?.coordinates;
          const p = f.properties ?? {};
          if (!coords || coords.length < 2) continue;
          const lon = Number(coords[0]);
          const lat = Number(coords[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const name = (p.name || p.street || p.locality || p.city || '').trim();
          if (!name) continue;
          const dedupeKey = `${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);

          const city = (p.city || p.county || p.state || '').trim();
          const country = (p.country || '').trim();
          const displayName = [name, p.street && p.street !== name ? p.street : '', city, country]
            .filter(Boolean)
            .join(', ');

          allHits.push({
            name,
            displayName,
            city,
            country,
            latitude: lat,
            longitude: lon,
            radiusMeters: p.type === 'city' || p.type === 'state' ? 12000 : 180,
            source: 'photon',
            queryUsed: q,
          });
        }
      } catch {
        // Ignore individual network failures
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  // OpenStreetMap Nominatim directly (CORS-friendly, works on static hosting)
  await Promise.allSettled(
    variants.map(async (q) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('limit', '5');
        url.searchParams.set('addressdetails', '1');
        url.searchParams.set('accept-language', 'az');
        url.searchParams.set('q', q);
        if (countryCode) url.searchParams.set('countrycodes', countryCode);
        if (bias && bias.lat !== 0 && bias.lon !== 0) {
          const d = 0.6;
          url.searchParams.set(
            'viewbox',
            `${bias.lon - d},${bias.lat + d},${bias.lon + d},${bias.lat - d}`,
          );
        }
        const res = await fetch(url.toString(), {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) return;
        const data = (await res.json()) as Array<{
          name?: string;
          display_name?: string;
          lat?: string;
          lon?: string;
          addresstype?: string;
          address?: Record<string, string | undefined>;
        }>;

        for (const item of data ?? []) {
          const lat = Number(item.lat);
          const lon = Number(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const addr = item.address ?? {};
          const name = (item.name || item.display_name?.split(',')[0] || addr.road || '').trim();
          if (!name) continue;
          const dedupeKey = `${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);

          const city = (addr.city || addr.province || addr.town || addr.county || '').trim();
          const country = (addr.country || '').trim();

          allHits.push({
            name,
            displayName: item.display_name || [name, city, country].filter(Boolean).join(', '),
            city,
            country,
            latitude: lat,
            longitude: lon,
            radiusMeters:
              item.addresstype === 'city' || item.addresstype === 'state' ? 12000 : 180,
            source: 'nominatim',
            queryUsed: q,
          });
        }
      } catch {
        // Ignore individual network failures
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  // Rank hits prioritizing city/country hints and query token overlap
  const tokens = normalizeForMatch(query)
    .split(' ')
    .filter((t) => t.length >= 3 && !isGenericWord(t));
  const cityNorm = normalizeForMatch(cityHint);
  const countryNorm = normalizeForMatch(countryHint);

  return allHits
    .map((hit) => {
      let score = 0;
      const hay = normalizeForMatch(`${hit.name} ${hit.displayName} ${hit.city} ${hit.country}`);
      const nameNorm = normalizeForMatch(hit.name);
      if (cityNorm && hay.includes(cityNorm)) score += 35;
      if (countryNorm && hay.includes(countryNorm)) score += 20;
      for (const tok of tokens) {
        if (nameNorm.includes(tok)) score += 22;
        else if (hay.includes(tok)) score += 9;
      }
      if (bias && bias.lat !== 0 && bias.lon !== 0) {
        const dLat = Math.abs(hit.latitude - bias.lat);
        const dLon = Math.abs(hit.longitude - bias.lon);
        if (dLat < 0.6 && dLon < 0.8) score += 15;
        else if (dLat > 2 || dLon > 2) score -= 25;
      }
      if (hit.radiusMeters <= 500) score += 5;
      return { hit, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.hit)
    .slice(0, 8);
}

export function hasDistinctiveOverlap(hitName: string, query: string): boolean {
  const hitTokens = normalizeForMatch(hitName)
    .split(' ')
    .filter((t) => t.length >= 4 && !isGenericWord(t));
  if (hitTokens.length === 0) return false;

  const queryTokens = new Set(
    normalizeForMatch(query)
      .split(' ')
      .filter((t) => t.length >= 4 && !isGenericWord(t)),
  );
  if (queryTokens.size === 0) return false;

  const queryList = Array.from(queryTokens);
  const shared = hitTokens.filter((t) =>
    queryList.some(
      (qt) =>
        t === qt ||
        t.startsWith(qt) ||
        qt.startsWith(t) ||
        (t.length >= 4 && qt.length >= 4 && t.slice(0, 4) === qt.slice(0, 4)),
    ),
  );
  return shared.length >= 1;
}

export function buildCountryMatches(
  hitCountry: string,
  hint: PlaceHint | null,
): boolean {
  if (!hint) return true;
  if (!hitCountry) return true;
  const a = normalizeForMatch(hitCountry);
  const b = normalizeForMatch(hint.country);
  if (!a || !b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  // Common English/local country name pairs
  const pairs: Array<[string, string]> = [
    ['azerbaycan', 'azerbaijan'],
    ['turkiye', 'turkey'],
    ['gurcustan', 'georgia'],
    ['rusiya', 'russia'],
    ['qazaxistan', 'kazakhstan'],
    ['ermenistan', 'armenia'],
    ['ozbekistan', 'uzbekistan'],
    ['turkmenistan', 'turkmenistan'],
    ['ukrayna', 'ukraine'],
  ];
  for (const [x, y] of pairs) {
    if ((a.includes(x) && b.includes(y)) || (a.includes(y) && b.includes(x))) return true;
  }
  return false;
}
