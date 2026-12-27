import type { PlaceCandidate } from '../types';
import { prepareOcrCanvasDataUrl } from './image';

export interface OcrExtractionResult {
  rawText: string;
  phrases: string[];
  words: string[];
}

const STOP_WORDS = new Set([
  've',
  'ile',
  'bir',
  'bu',
  'da',
  'de',
  'için',
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
]);

function cleanPhrase(raw: string): string {
  return raw
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
    .replace(/\bazerbeycan\b/g, 'azerbaycan')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function runBrowserOcr(
  file: File,
  onProgress?: (label: string) => void,
): Promise<OcrExtractionResult> {
  onProgress?.('Tarayıcı yazı tanıma motoru yükleniyor…');
  const [{ createWorker }, preparedUrl] = await Promise.all([
    import('tesseract.js'),
    prepareOcrCanvasDataUrl(file),
  ]);

  const worker = await createWorker('tur+eng', 1, {
    logger: (msg) => {
      if (msg.status === 'recognizing text' && typeof msg.progress === 'number') {
        onProgress?.(`Arka plan yazıları okunuyor (%${Math.round(msg.progress * 100)})…`);
      } else if (msg.status === 'loading language traineddata') {
        onProgress?.('Türkçe/İngilizce dil paketi yükleniyor…');
      }
    },
  });

  try {
    const result = await worker.recognize(preparedUrl);
    const rawText = result.data.text || '';

    const phraseSet = new Set<string>();
    const wordSet = new Set<string>();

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
        // Keep full readable line phrase and sliding 2-word / 3-word pairs
        phraseSet.add(meaningful.slice(0, 5).join(' '));
        for (let i = 0; i < meaningful.length - 1; i++) {
          phraseSet.add(`${meaningful[i]} ${meaningful[i + 1]}`);
        }
      }

      for (const token of meaningful) {
        if (token.length >= 4 && !/^\d+$/.test(token)) {
          wordSet.add(token);
        }
      }
    }

    const phrases = Array.from(phraseSet).slice(0, 14);
    const words = Array.from(wordSet).slice(0, 16);

    return {
      rawText,
      phrases,
      words,
    };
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

  if (hint && !hasHint) {
    out.add(`${q} ${hint}`);
  } else {
    out.add(q);
  }

  const swaps: Array<[RegExp, string]> = [
    [/bayrak\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayraq\s+meydan[ıi]/gi, 'Dövlət Bayrağı Meydanı'],
    [/bayrak/gi, 'bayraq'],
    [/deniz/gi, 'dəniz'],
    [/devlet/gi, 'dövlət'],
    [/bakü/gi, 'Bakı'],
    [/baku/gi, 'Bakı'],
  ];

  const prioritized: string[] = [];
  for (const [regex, replacement] of swaps) {
    if (regex.test(q)) {
      const alt = q.replace(regex, replacement);
      prioritized.push(hint && !hasHint ? `${alt} ${hint}` : alt);
    }
  }

  return Array.from(new Set([...prioritized, ...out])).slice(0, 5);
}

export async function searchFreeMapDirect(
  query: string,
  cityHint = '',
  countryHint = '',
): Promise<PlaceCandidate[]> {
  // Query Photon directly (free, CORS-friendly, fuzzy multilingual, zero API key — works on GitHub Pages!)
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
        url.searchParams.set('limit', '4');
        url.searchParams.set('q', q);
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

  // Also query OpenStreetMap Nominatim directly (CORS-friendly, works on static hosting)
  await Promise.allSettled(
    variants.map(async (q) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('limit', '4');
        url.searchParams.set('addressdetails', '1');
        url.searchParams.set('accept-language', 'az');
        url.searchParams.set('q', q);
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
    .filter((t) => t.length >= 3);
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
        if (nameNorm.includes(tok)) score += 18;
        else if (hay.includes(tok)) score += 8;
      }
      if (hit.radiusMeters <= 500) score += 5;
      return { hit, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.hit)
    .slice(0, 6);
}
