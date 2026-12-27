import type { PlaceCandidate } from '../types';
import { prepareOcrCanvasDataUrls, prepareOcrTileDataUrls } from './image';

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
  fr: [48.8566, 2.3522],
  it: [41.9028, 12.4964],
  ae: [24.4539, 54.3773],
  us: [38.8951, -77.0364],
  gb: [51.5074, -0.1278],
  in: [28.6139, 77.209],
  eg: [30.0444, 31.2357],
  de: [52.52, 13.405],
  es: [40.4168, -3.7038],
  nl: [52.3676, 4.9041],
  my: [3.139, 101.6869],
  pl: [52.2297, 21.0122],
  at: [48.2082, 16.3738],
  be: [50.8503, 4.3517],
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
  { name: 'Fransa', code: 'fr', aliases: ['fransa', 'france'] },
  { name: 'İtaliya', code: 'it', aliases: ['italiya', 'italy', 'italia'] },
  { name: 'Birləşmiş Ərəb Əmirlikləri', code: 'ae', aliases: ['bae', 'birləşmiş ərəb əmirlikləri', 'birləsmis ereb emirlikleri', 'uae', 'united arab emirates', 'dubai', 'dubay'] },
  { name: 'ABŞ', code: 'us', aliases: ['abs', 'abd', 'usa', 'united states', 'amerika', 'america'] },
  { name: 'Böyük Britaniya', code: 'gb', aliases: ['boyuk britaniya', 'böyük britaniya', 'great britain', 'united kingdom', 'uk', 'england', 'ingiltere'] },
  { name: 'Hindistan', code: 'in', aliases: ['hindistan', 'india'] },
  { name: 'Misir', code: 'eg', aliases: ['misir', 'egypt'] },
  { name: 'Almaniya', code: 'de', aliases: ['almaniya', 'germany', 'deutschland'] },
  { name: 'İspaniya', code: 'es', aliases: ['ispaniya', 'spain', 'espana'] },
  { name: 'Niderland', code: 'nl', aliases: ['niderland', 'hollandiya', 'netherlands', 'holland'] },
  { name: 'Malayziya', code: 'my', aliases: ['malayziya', 'malaysia'] },
  { name: 'Polşa', code: 'pl', aliases: ['polsa', 'poland', 'polska'] },
  { name: 'Avstriya', code: 'at', aliases: ['avstriya', 'austria', 'osterreich'] },
  { name: 'Belçika', code: 'be', aliases: ['belcika', 'belgium', 'belgie'] },
];

// Well-known landmarks. A photo can show only part of their name (a head or a
// pole can cover the last letters), so matching also accepts fuzzy and partial words.
const KNOWN_LANDMARKS: Array<{
  name: string;
  city: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
  radiusMeters: number;
  aliases: string[];
  tower?: boolean;
}> = [
  {
    name: 'Dövlət Bayrağı Meydanı',
    city: 'Bakı',
    country: 'Azərbaycan',
    countryCode: 'az',
    lat: 40.3792,
    lon: 49.8736,
    radiusMeters: 160,
    aliases: ['dovlet bayragi meydani', 'bayraq meydani', 'bayrak meydani', 'milli bayraq meydani', 'flag square', 'national flag square', 'bayraq']},
  { name: 'Qız Qalası', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3664, lon: 49.8372, radiusMeters: 90, aliases: ['qiz qalasi', 'maiden tower', 'kiz kulesi'] },
  { name: 'İçərişəhər', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3667, lon: 49.8352, radiusMeters: 350, aliases: ['iceriseher', 'iceri seher', 'icherisheher', 'old city baku', 'old city'] },
  { name: 'Heydər Əliyev Mərkəzi', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3958, lon: 49.8677, radiusMeters: 160, aliases: ['heyder eliyev merkezi', 'heydar aliyev center', 'heydar aliyev centre'] },
  { name: 'Alov Qüllələri', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3606, lon: 49.8347, radiusMeters: 130,     aliases: ['alov qulleleri', 'alov qullaleri', 'flame towers', 'flame tower', 'alov qulle', 'flame'],
    tower: true,
  },
  {
    name: 'Petronas İkiz Qüllələri',
    city: 'Kuala Lumpur',
    country: 'Malayziya',
    countryCode: 'my',
    lat: 3.1579,
    lon: 101.7116,
    radiusMeters: 140,
    aliases: ['petronas', 'petronas towers', 'petronas twin towers', 'petronas ikiz qulleleri', 'twin towers kuala lumpur'],
    tower: true,
  },
  { name: 'Dənizkənarı Milli Park', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3683, lon: 49.8467, radiusMeters: 900, aliases: ['denizkenari milli park', 'baki bulvari', 'baku boulevard', 'baku bulvar', 'deniz kenari'] },
  { name: 'Azadlıq Meydanı', city: 'Bakı', country: 'Azərbaycan', countryCode: 'az', lat: 40.3719, lon: 49.8539, radiusMeters: 160, aliases: ['azadliq meydani', 'azadlig meydani', 'freedom square baku'] },
  { name: 'Eiffel Qülləsi', city: 'Paris', country: 'Fransa', countryCode: 'fr', lat: 48.8584, lon: 2.2945, radiusMeters: 120, aliases: ['eiffel qullesi', 'eiffel tower', 'eyfel qullesi', 'eyfel tower', 'eiffel', 'eyfel'], tower: true },
  { name: 'Kolizey', city: 'Roma', country: 'İtaliya', countryCode: 'it', lat: 41.8902, lon: 12.4922, radiusMeters: 120, aliases: ['kolizey', 'colosseum', 'coliseum'] },
  { name: 'Tac Mahal', city: 'Aqra', country: 'Hindistan', countryCode: 'in', lat: 27.1751, lon: 78.0421, radiusMeters: 150, aliases: ['tac mahal', 'taj mahal'] },
  { name: 'Bürc Xəlifə', city: 'Dubay', country: 'Birləşmiş Ərəb Əmirlikləri', countryCode: 'ae', lat: 25.1972, lon: 55.2744, radiusMeters: 130, aliases: ['burc xelife', 'burj khalifa', 'burj dubai'], tower: true },
  { name: 'Azadlıq Heykəli', city: 'Nyu-York', country: 'ABŞ', countryCode: 'us', lat: 40.6892, lon: -74.0445, radiusMeters: 120, aliases: ['azadliq heykeli', 'statue of liberty'] },
  { name: 'Biq Ben', city: 'London', country: 'Böyük Britaniya', countryCode: 'gb', lat: 51.5007, lon: -0.1246, radiusMeters: 100, aliases: ['biq ben', 'big ben'] },
  { name: 'Kreml', city: 'Moskva', country: 'Rusiya', countryCode: 'ru', lat: 55.752, lon: 37.6175, radiusMeters: 300, aliases: ['kreml', 'kremlin', 'moskva kremli'] },
];

export const KNOWN_CITY_NAMES = Array.from(new Set(KNOWN_PLACES.map((p) => p.name)));
export const KNOWN_COUNTRY_NAMES = COUNTRY_ALIASES.map((c) => c.name);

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

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function fuzzyTokenMatch(token: string, target: string): boolean {
  if (!token || !target) return false;
  if (token === target) return true;
  if (token.length < 4 || target.length < 4) return false;
  if (target.startsWith(token) || token.startsWith(target)) return true;
  if (token.length >= 5 && target.length >= 5) {
    const allowed = Math.max(1, Math.floor(Math.min(token.length, target.length) / 4));
    if (levenshtein(token, target) <= allowed) return true;
  }
  return false;
}

/** Guesses a city/country when the last letters are covered or blurred, e.g. "Bak" -> Bakı. */
export function findPartialPlaceHint(text: string): PlaceHint | null {
  const norm = normalizeForMatch(text);
  if (!norm) return null;
  const tokens = norm.split(' ').filter((t) => t.length >= 3);
  if (tokens.length === 0) return null;

  let best: { place: (typeof KNOWN_PLACES)[number]; score: number } | null = null;
  for (const place of KNOWN_PLACES) {
    const names = [place.name, ...place.aliases].map((x) => normalizeForMatch(x));
    for (const alias of names) {
      for (const token of tokens) {
        if (token.length < 3 || alias.length <= token.length) continue;
        if (alias.startsWith(token) && alias.length - token.length <= 4) {
          const score = token.length * 10 - (alias.length - token.length);
          if (!best || score > best.score) best = { place, score };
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

  for (const country of COUNTRY_ALIASES) {
    const names = [country.name, ...country.aliases].map((x) => normalizeForMatch(x));
    for (const alias of names) {
      for (const token of tokens) {
        if (token.length < 4 || alias.length <= token.length) continue;
        if (alias.startsWith(token) && alias.length - token.length <= 3) {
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
  }
  return null;
}

/** Finds known landmarks in OCR text, including partially readable names. */
export function findLandmarkCandidates(text: string, hint: PlaceHint | null): PlaceCandidate[] {
  const norm = normalizeForMatch(text);
  if (!norm) return [];
  const tokens = norm.split(' ').filter(Boolean);
  const tokenSet = new Set(tokens);
  const tokenList = Array.from(tokenSet);

  const hits: Array<{ landmark: (typeof KNOWN_LANDMARKS)[number]; score: number }> = [];
  for (const landmark of KNOWN_LANDMARKS) {
    if (hint && !buildCountryMatches(landmark.country, hint)) continue;
    let best = 0;
    for (const alias of landmark.aliases) {
      const aliasNorm = normalizeForMatch(alias);
      const aliasTokens = aliasNorm.split(' ').filter((t) => t.length >= 4);
      if (aliasTokens.length === 0) continue;
      let matched = 0;
      for (const at of aliasTokens) {
        if (tokenList.some((tt) => fuzzyTokenMatch(tt, at))) matched++;
      }
      const required = aliasTokens.length <= 2 ? aliasTokens.length : aliasTokens.length - 1;
      if (matched >= required && matched > 0) {
        best = Math.max(best, matched * 10 + aliasNorm.length);
      }
    }
    if (best > 0) hits.push({ landmark, score: best });
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .map(({ landmark }) => ({
      name: landmark.name,
      displayName: [landmark.name, landmark.city, landmark.country].filter(Boolean).join(', '),
      city: landmark.city,
      country: landmark.country,
      latitude: landmark.lat,
      longitude: landmark.lon,
      radiusMeters: landmark.radiusMeters,
      source: 'landmark' as const,
      queryUsed: 'landmark',
    }));
}

export interface DetectedPlate {
  plate: string;
  country: string;
  countryCode: string;
}

/** Builds a country-level hint from an ISO country code (used by plate and tower clues). */
export function hintFromCountryCode(code: string): PlaceHint | null {
  const entry = COUNTRY_ALIASES.find((c) => c.code === code);
  if (!entry) return null;
  const cap = COUNTRY_CAPITALS[entry.code] ?? [0, 0];
  return { name: entry.name, country: entry.name, countryCode: entry.code, lat: cap[0], lon: cap[1] };
}

// Licence plates carry a country strip (AZ, TR, RUS, GE, ...) and a numeric layout.
// A plate can be the only readable clue in a photo, so its country becomes a hint.
const PLATE_COUNTRY_TOKENS: Record<string, string> = {
  AZ: 'az',
  TR: 'tr',
  RUS: 'ru',
  RUSSIA: 'ru',
  GE: 'ge',
  IR: 'ir',
  KZ: 'kz',
  UA: 'ua',
  USA: 'us',
  UAE: 'ae',
  PL: 'pl',
  D: 'de',
  A: 'at',
  B: 'be',
  F: 'fr',
  I: 'it',
  NL: 'nl',
};

export function detectLicensePlates(text: string): DetectedPlate[] {
  const upper = text.toUpperCase();
  if (!upper) return [];
  const found: DetectedPlate[] = [];
  const seen = new Set<string>();
  const push = (plate: string, countryCode: string | null) => {
    const key = plate.replace(/\s+/g, ' ').trim();
    if (seen.has(key)) return;
    seen.add(key);
    const code = countryCode ?? '';
    const entry = code ? COUNTRY_ALIASES.find((c) => c.code === code) : null;
    found.push({ plate: key, countryCode: code, country: entry?.name ?? '' });
  };

  // Country strip token nearest to a plate-shaped string.
  const stripCode = (index: number): string | null => {
    const window = upper.slice(Math.max(0, index - 26), index + 26);
    const tokens = window.match(/\b[A-Z]{1,5}\b/g) ?? [];
    for (const token of tokens) {
      const code = PLATE_COUNTRY_TOKENS[token];
      if (code) return code;
    }
    return null;
  };

  // Azerbaijani layout: 2 digits + 2 letters + 3 digits (e.g. 90 AA 123 / 10-XA-100)
  const azLayout = /\b(\d{2})[\s-]?([A-Z]{2})[\s-]?(\d{3})\b/g;
  for (const m of upper.matchAll(azLayout)) {
    const idx = m.index ?? 0;
    const strip = stripCode(idx);
    const code = strip ?? (/\bAZ\b/.test(upper) ? 'az' : null);
    push(`${m[1]} ${m[2]} ${m[3]}`, code);
  }

  // Turkish layout: province code 01-81 + 1-3 letters + 2-4 digits
  const trLayout = /\b(0[1-9]|[1-7][0-9]|8[01])[\s-]?([A-Z]{1,3})[\s-]?(\d{2,4})\b/g;
  for (const m of upper.matchAll(trLayout)) {
    const idx = m.index ?? 0;
    const strip = stripCode(idx);
    if (strip !== 'tr' && !/\bTR\b/.test(upper)) continue;
    push(`${m[1]} ${m[2]} ${m[3]}`, 'tr');
  }

  // Russian layout: letter + 3 digits + 2 letters + region
  const ruLayout = /\b([A-Z])\s?(\d{3})\s?([A-Z]{2})\s?(\d{2,3})\b/g;
  for (const m of upper.matchAll(ruLayout)) {
    push(`${m[1]}${m[2]}${m[3]} ${m[4]}`, 'ru');
  }

  // Georgian layout: 3 letters + 3 digits
  const geLayout = /\b([A-Z]{3})\s?(\d{3})\b/g;
  for (const m of upper.matchAll(geLayout)) {
    const idx = m.index ?? 0;
    if (stripCode(idx) !== 'ge' && !/\bGE\b/.test(upper)) continue;
    push(`${m[1]} ${m[2]}`, 'ge');
  }

  return found.slice(0, 4);
}

// Phone/camera watermark that is burned into the picture ("HUAWEI P40", "Shot on iPhone", ...).
const DEVICE_BRANDS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Huawei', pattern: /\bhuawei\b/i },
  { label: 'Honor', pattern: /\bhonor\b/i },
  { label: 'Xiaomi / Redmi', pattern: /\b(xiaomi|redmi|poco)\b/i },
  { label: 'Samsung Galaxy', pattern: /\b(samsung|galaxy)\b/i },
  { label: 'iPhone', pattern: /\b(iphone|shot on iphone|apple)\b/i },
  { label: 'OPPO', pattern: /\boppo\b/i },
  { label: 'vivo', pattern: /\bvivo\b/i },
  { label: 'realme', pattern: /\brealme\b/i },
  { label: 'OnePlus', pattern: /\boneplus\b/i },
  { label: 'Google Pixel', pattern: /\b(pixel|google pixel)\b/i },
  { label: 'Nothing', pattern: /\bnothing phone\b/i },
  { label: 'GoPro', pattern: /\bgopro\b/i },
  { label: 'DJI', pattern: /\bdji\b/i },
  { label: 'Canon', pattern: /\bcanon\b/i },
  { label: 'Nikon', pattern: /\bnikon\b/i },
  { label: 'Sony', pattern: /\bsony\b/i },
  { label: 'Fujifilm', pattern: /\bfujifilm\b/i },
];

export function detectDeviceWatermark(text: string): string | null {
  for (const brand of DEVICE_BRANDS) {
    if (brand.pattern.test(text)) return brand.label;
  }
  return null;
}

/** Picks tower landmarks of the hinted country when the skyline shows tower peaks. */
export function findTowerCandidates(
  towerPeaks: number,
  hint: PlaceHint | null,
): PlaceCandidate[] {
  if (towerPeaks < 2 || !hint) return [];
  return KNOWN_LANDMARKS.filter((l) => l.tower && l.countryCode === hint.countryCode).map((l) => ({
    name: l.name,
    displayName: [l.name, l.city, l.country].filter(Boolean).join(', '),
    city: l.city,
    country: l.country,
    latitude: l.lat,
    longitude: l.lon,
    radiusMeters: l.radiusMeters,
    source: 'landmark' as const,
    queryUsed: 'landmark',
  }));
}

function findCountryByName(countryText: string): { name: string; code: string } | null {
  const n = normalizeForMatch(countryText);
  if (!n) return null;
  for (const c of COUNTRY_ALIASES) {
    const names = [c.name, ...c.aliases].map((x) => normalizeForMatch(x));
    if (names.some((x) => x === n || (n.length >= 4 && (x.startsWith(n) || x.includes(n))))) {
      return { name: c.name, code: c.code };
    }
  }
  return null;
}

function findKnownPlaceByName(cityText: string): (typeof KNOWN_PLACES)[number] | null {
  const n = normalizeForMatch(cityText);
  if (!n) return null;
  for (const p of KNOWN_PLACES) {
    const names = [p.name, ...p.aliases].map((x) => normalizeForMatch(x));
    if (names.some((x) => x === n || (n.length >= 3 && x.startsWith(n)))) return p;
  }
  return null;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | undefined>;
}

async function photonSearchFirst(query: string): Promise<PhotonFeature | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = new URL('https://photon.komoot.io/api/');
      url.searchParams.set('limit', '1');
      url.searchParams.set('q', query);
      const res = await fetch(url.toString(), { signal: controller.signal });
      if (!res.ok) return null;
      const data = (await res.json()) as { features?: PhotonFeature[] };
      return data.features?.[0] ?? null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/** Turns optional manual country/city fields into a map hint without any API key. */
export async function resolvePlaceHint(
  cityText: string,
  countryText: string,
): Promise<PlaceHint | null> {
  const city = cityText.trim();
  const country = countryText.trim();
  if (!city && !country) return null;

  const countryInfo = country ? findCountryByName(country) : null;
  const knownCity = city ? findKnownPlaceByName(city) : null;
  if (knownCity) {
    return {
      name: knownCity.name,
      country: countryInfo?.name ?? knownCity.country,
      countryCode: countryInfo?.code ?? knownCity.countryCode,
      lat: knownCity.lat,
      lon: knownCity.lon,
    };
  }

  if (city) {
    const feature = await photonSearchFirst([city, countryInfo?.name ?? country].filter(Boolean).join(' '));
    const coords = feature?.geometry?.coordinates;
    if (coords && coords.length >= 2) {
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const p = feature?.properties ?? {};
        const hitCountry = (p.country || '').trim();
        return {
          name: city,
          country: countryInfo?.name ?? hitCountry,
          countryCode: countryInfo?.code ?? '',
          lat,
          lon,
        };
      }
    }
    if (countryInfo) {
      const cap = COUNTRY_CAPITALS[countryInfo.code] ?? [0, 0];
      if (cap[0] !== 0 || cap[1] !== 0) {
        return {
          name: city,
          country: countryInfo.name,
          countryCode: countryInfo.code,
          lat: cap[0],
          lon: cap[1],
        };
      }
    }
    return null;
  }

  if (countryInfo) {
    const cap = COUNTRY_CAPITALS[countryInfo.code] ?? [0, 0];
    const feature = cap[0] === 0 ? await photonSearchFirst(countryInfo.name) : null;
    const coords = feature?.geometry?.coordinates;
    const lat = coords ? Number(coords[1]) : cap[0];
    const lon = coords ? Number(coords[0]) : cap[1];
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
      return {
        name: countryInfo.name,
        country: countryInfo.name,
        countryCode: countryInfo.code,
        lat,
        lon,
      };
    }
  }
  return null;
}

/** Finds cemeteries near a city hint via open Overpass data (no API key). */
export async function searchCemeteriesNear(
  hint: PlaceHint | null,
  fallbackQueries: string[] = [],
): Promise<PlaceCandidate[]> {
  const hits: PlaceCandidate[] = [];
  const seen = new Set<string>();
  const add = (hit: PlaceCandidate) => {
    if (!Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) return;
    const key = `${normalizeForMatch(hit.name)}|${hit.latitude.toFixed(3)}|${hit.longitude.toFixed(3)}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  if (hint && Number.isFinite(hint.lat) && Number.isFinite(hint.lon) && (hint.lat !== 0 || hint.lon !== 0)) {
    const radius = hint.name === hint.country ? 50000 : 30000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const query = `[out:json][timeout:6];(nwr["landuse"="cemetery"](around:${radius},${hint.lat},${hint.lon});nwr["amenity"="grave_yard"](around:${radius},${hint.lat},${hint.lon});nwr["name"~"qəbiristanlıq|qebiristanliq|məzarlıq|mezarlik|cemetery|grave",i](around:${radius},${hint.lat},${hint.lon}););out center tags 15;`;
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          elements?: Array<{
            lat?: number;
            lon?: number;
            center?: { lat?: number; lon?: number };
            tags?: Record<string, string>;
          }>;
        };
        for (const el of data.elements ?? []) {
          const lat = el.lat ?? el.center?.lat;
          const lon = el.lon ?? el.center?.lon;
          if (typeof lat !== 'number' || typeof lon !== 'number') continue;
          const tags = el.tags ?? {};
          const name = (tags.name || tags['name:az'] || tags['name:en'] || '').trim();
          if (!name) continue;
          const city = hint.name !== hint.country ? hint.name : (tags['addr:city'] || '').trim();
          add({
            name,
            displayName: [name, city, hint.country].filter(Boolean).join(', '),
            city,
            country: hint.country,
            latitude: lat,
            longitude: lon,
            radiusMeters: 120,
            source: 'overpass',
            queryUsed: 'qəbiristanlıq',
          });
        }
      }
    } catch {
      // Network failure: fall back to Photon/Nominatim below
    } finally {
      clearTimeout(timer);
    }
  }

  if (hits.length === 0) {
    for (const q of fallbackQueries.slice(0, 2)) {
      const found = await searchFreeMapDirect(
        q,
        hint?.name && hint.name !== hint.country ? hint.name : '',
        hint?.country ?? '',
        hint && (hint.lat !== 0 || hint.lon !== 0) ? { lat: hint.lat, lon: hint.lon } : undefined,
        hint?.countryCode,
      );
      for (const f of found) {
        if (/qəbir|qebir|qabir|məzar|mezar|cemet|grave/i.test(f.name)) add(f);
      }
    }
  }

  if (hint && (hint.lat !== 0 || hint.lon !== 0)) {
    hits.sort(
      (a, b) =>
        Math.hypot(a.latitude - hint.lat, a.longitude - hint.lon) -
        Math.hypot(b.latitude - hint.lat, b.longitude - hint.lon),
    );
  }
  return hits.slice(0, 6);
}

export async function runBrowserOcr(
  file: File,
  options?: { onProgress?: (label: string) => void; includeTiles?: boolean },
): Promise<OcrExtractionResult> {
  const onProgress = options?.onProgress;
  onProgress?.('Yazı tanıma motoru yüklənir…');
  const [{ createWorker }, preparedUrls, tileUrls] = await Promise.all([
    import('tesseract.js'),
    prepareOcrCanvasDataUrls(file),
    options?.includeTiles ? prepareOcrTileDataUrls(file).catch(() => [] as string[]) : Promise.resolve([] as string[]),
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
    const allUrls = [...preparedUrls, ...tileUrls];
    let pass = 0;
    for (const url of allUrls) {
      pass++;
      try {
        if (tileUrls.length > 0 && pass > preparedUrls.length) {
          onProgress?.(`Yaxın sahələr oxunur (${pass - preparedUrls.length}/${tileUrls.length})…`);
        }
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

  const namesOf = (entry: { name: string; aliases: string[] }) =>
    [entry.name, ...entry.aliases].map((x) => normalizeForMatch(x)).filter(Boolean);
  const matchesAny = (value: string, names: string[]) =>
    names.some((n) => value === n || value.includes(n) || n.includes(value));

  const hintEntry = COUNTRY_ALIASES.find((c) => matchesAny(b, namesOf(c)));
  if (hintEntry) return matchesAny(a, namesOf(hintEntry));
  const hitEntry = COUNTRY_ALIASES.find((c) => matchesAny(a, namesOf(c)));
  if (hitEntry) return matchesAny(b, namesOf(hitEntry));
  return false;
}
