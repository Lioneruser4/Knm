import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Upload, X, AlertCircle, MapPin, RotateCcw, ImagePlus, Search } from 'lucide-react';
import type {
  AiDetectionResult,
  ExifMetadata,
  MapTarget,
  PixelScanReport,
  NearbyPhoto,
  PlaceCandidate,
  PlaceSuggestion,
  ReverseAddress,
  VisualAnalysisResult,
} from './types';
import { extractExifMetadata } from './utils/exif';
import { formatCoords, formatFileSize, formatRadius, prepareImageForAnalysis } from './utils/image';
import {
  KNOWN_CITY_NAMES,
  KNOWN_COUNTRY_NAMES,
  buildCountryMatches,
  detectDeviceWatermark,
  detectLicensePlates,
  findLandmarkCandidates,
  findPartialPlaceHint,
  findPlaceHint,
  findTowerCandidates,
  hasDistinctiveOverlap,
  hintFromCountryCode,
  isGenericWord,
  normalizeForMatch,
  resolvePlaceHint,
  runBrowserOcr,
  searchCemeteriesNear,
  searchFreeMapDirect,
} from './utils/ocr';
import type { DetectedPlate, PlaceHint } from './utils/ocr';
import { analyzePixels } from './utils/pixelScan';
import { runGeoClip } from './utils/geoclip';
import { runAiCheck } from './utils/aiDetect';
import type { GeoClipResult } from './utils/geoclip';
import { searchNearbyPhotos } from './utils/nearby';
import { LocationMap } from './components/LocationMap';

interface LocateOutcome {
  title: string;
  subtitle: string;
  candidates: PlaceSuggestion[];
  confidence: 'high' | 'medium' | 'low';
  confidenceLabel: string;
  summary: string;
  honestNote: string;
  isExif: boolean;
}

const ACCEPTED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const SCAN_STEPS = [
  'Piksellər yoxlanılır — binalar, naxışlar, yazılar…',
  'Yazılar oxunur və yarımçıq hərflər tamamlanır…',
  'Məşhur yerlər və açıq xəritə uyğunlaşdırılır…',
  'İkinci keçid: daha dərin axtarış…',
  'GeoCLIP AI: dünya koordinatları ilə müqayisə…',
  'AI yoxlaması: şəkil AI ilə yaradılıb, yoxsa real foto…',
];

function isValidCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseReverseAddress(data: {
  display_name?: string;
  displayName?: string;
  road?: string | null;
  neighbourhood?: string | null;
  suburb?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  postcode?: string | null;
  address?: Record<string, string | undefined>;
}): ReverseAddress {
  // The local server returns an already flattened object; Nominatim returns nested `address`.
  if (typeof data.displayName === 'string' && data.displayName) {
    return {
      displayName: data.displayName,
      road: data.road ?? null,
      neighbourhood: data.neighbourhood ?? null,
      suburb: data.suburb ?? null,
      city: data.city ?? null,
      state: data.state ?? null,
      country: data.country ?? null,
      postcode: data.postcode ?? null,
    };
  }
  const addr = data.address ?? {};
  return {
    displayName: data.display_name || '',
    road: addr.road || addr.pedestrian || addr.footway || null,
    neighbourhood: addr.neighbourhood || addr.quarter || null,
    suburb: addr.suburb || addr.city_district || addr.town || null,
    city: addr.city || addr.town || addr.municipality || addr.village || addr.county || null,
    state: addr.state || addr.region || null,
    country: addr.country || null,
    postcode: addr.postcode || null,
  };
}

async function fetchReverseAddress(lat: number, lon: number): Promise<ReverseAddress | null> {
  // 1) Server proxy when available
  try {
    const res = await fetch(
      `/api/reverse-geocode?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}`,
    );
    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        return parseReverseAddress(await res.json());
      }
    }
  } catch {
    // Fall through to direct OpenStreetMap lookup
  }

  // 2) Direct Nominatim call (works on static hosting like GitHub Pages)
  try {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('zoom', '18');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('accept-language', 'az');
    const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return parseReverseAddress(await res.json());
  } catch {
    return null;
  }
}

function buildExifOutcome(address: ReverseAddress | null, lat: number, lon: number): LocateOutcome {
  const title =
    address?.road ||
    address?.neighbourhood ||
    address?.suburb ||
    address?.city ||
    address?.country ||
    'GPS koordinatı';
  const subtitleParts = [
    address?.suburb && address.suburb !== title ? address.suburb : null,
    address?.city && address.city !== title ? address.city : null,
    address?.country && address.country !== title ? address.country : null,
  ].filter(Boolean);

  return {
    title,
    subtitle: subtitleParts.join(', ') || formatCoords(lat, lon),
    candidates: [
      {
        label: title,
        city: address?.city || '',
        country: address?.country || '',
        latitude: lat,
        longitude: lon,
        radiusMeters: 35,
        reason: 'GPS',
        source: 'ai',
      },
    ],
    confidence: 'high',
    confidenceLabel: 'Dəqiq GPS',
    summary: '',
    honestNote: '',
    isExif: true,
  };
}

function buildVisualOutcome(visual: VisualAnalysisResult): LocateOutcome {
  const candidates: PlaceSuggestion[] = [];
  const push = (s: PlaceSuggestion) => {
    if (candidates.length >= 4) return;
    if (!isValidCoord(s.latitude, s.longitude)) return;
    const dup = candidates.some(
      (c) => distanceMeters(c.latitude, c.longitude, s.latitude, s.longitude) < 120,
    );
    if (!dup) candidates.push(s);
  };

  if (visual.latitude !== null && visual.longitude !== null) {
    push({
      label: visual.landmark || visual.district || visual.city || visual.country || 'Naməlum yer',
      city: visual.city,
      country: visual.country,
      latitude: visual.latitude,
      longitude: visual.longitude,
      radiusMeters: visual.radiusMeters,
      reason: visual.confidenceLabel,
      source: 'ai',
    });
  }

  for (const c of visual.candidates ?? []) {
    push({
      label: c.label,
      city: c.city,
      country: c.country,
      latitude: c.latitude,
      longitude: c.longitude,
      radiusMeters: c.radiusMeters,
      reason: c.reason,
      source: c.source,
    });
  }
  for (const a of visual.alternatives ?? []) {
    push({
      label: a.label,
      city: a.city,
      country: a.country,
      latitude: a.latitude,
      longitude: a.longitude,
      radiusMeters: a.radiusMeters,
      reason: a.reason,
      source: a.source,
    });
  }
  for (const p of visual.verifiedPlaces ?? []) {
    push({
      label: p.name,
      city: p.city,
      country: p.country,
      latitude: p.latitude,
      longitude: p.longitude,
      radiusMeters: p.radiusMeters,
      reason: 'Xəritə ilə uyğunlaşdı',
      source:
        p.source === 'overpass'
          ? 'overpass'
          : p.source === 'photon'
            ? 'photon'
            : p.source === 'landmark'
              ? 'ai'
              : 'nominatim',
    });
  }

  const primary = candidates[0];
  const subtitleParts = [
    visual.city && visual.city !== primary?.label ? visual.city : null,
    visual.country && visual.country !== primary?.label ? visual.country : null,
  ].filter(Boolean);

  return {
    title: primary?.label || visual.landmark || visual.city || visual.country || 'Naməlum yer',
    subtitle:
      subtitleParts.join(', ') ||
      primary?.reason ||
      visual.confidenceLabel ||
      '',
    candidates,
    confidence: visual.confidence,
    confidenceLabel: visual.confidenceLabel,
    summary: visual.summary || '',
    honestNote: visual.honestNote || '',
    isExif: false,
  };
}

async function buildGeoClipOutcome(
  geo: GeoClipResult,
  extras: { texts: string[]; plates: DetectedPlate[]; deviceWatermark: string | null },
  fallbackCandidates: PlaceSuggestion[],
): Promise<LocateOutcome> {
  const top = geo.predictions.slice(0, 4);
  const addresses = await Promise.all(
    top.map((p) => fetchReverseAddress(p.latitude, p.longitude).catch(() => null)),
  );

  const candidates: PlaceSuggestion[] = [];
  const push = (s: PlaceSuggestion) => {
    if (candidates.length >= 4) return;
    if (!isValidCoord(s.latitude, s.longitude)) return;
    if (
      candidates.some(
        (c) => distanceMeters(c.latitude, c.longitude, s.latitude, s.longitude) < 120,
      )
    ) {
      return;
    }
    candidates.push(s);
  };

  top.forEach((p, i) => {
    const a = addresses[i];
    const label =
      a?.road || a?.neighbourhood || a?.suburb || a?.city || a?.country || 'GeoCLIP təxmini';
    push({
      label,
      city: a?.city || a?.state || '',
      country: a?.country || '',
      latitude: p.latitude,
      longitude: p.longitude,
      radiusMeters: p.probability >= 0.25 ? 12000 : 30000,
      reason: `GeoCLIP AI təxmini · %${Math.round(p.probability * 100)}`,
      source: 'ai',
    });
  });
  for (const c of fallbackCandidates) push(c);

  const best = top[0];
  const primary = candidates[0];
  const confidence: 'high' | 'medium' | 'low' = best && best.probability >= 0.2 ? 'medium' : 'low';

  const summaryParts: string[] = [
    `GeoCLIP AI: ${geo.gallerySize.toLocaleString('az-AZ')} koordinatla müqayisə · ən yüksək uyğunluq %${Math.round(
      (best?.probability ?? 0) * 100,
    )}`,
  ];
  if (extras.texts.length > 0) {
    summaryParts.push(`Oxunan yazılar: ${extras.texts.slice(0, 8).join(' · ')}`);
  }
  if (extras.plates.length) {
    summaryParts.push(
      `Nömrə nişanı: ${extras.plates
        .map((p) => (p.country ? `${p.plate} (${p.country})` : p.plate))
        .join(' · ')}`,
    );
  }
  if (extras.deviceWatermark) {
    summaryParts.push(`Şəkildəki cihaz izi: ${extras.deviceWatermark}`);
  }

  return {
    title: primary?.label || 'GeoCLIP təxmini',
    subtitle:
      [primary?.city, primary?.country].filter(Boolean).join(', ') ||
      (primary ? formatCoords(primary.latitude, primary.longitude) : ''),
    candidates,
    confidence,
    confidenceLabel: 'GeoCLIP AI təxmini',
    summary: summaryParts.join(' · '),
    honestNote:
      'GeoCLIP açıq AI modeli şəkli dünya üzrə koordinatlarla müqayisə etdi. Bu təxminidir: adətən şəhər və ya region səviyyəsində olur, dəqiq küçə olmaya bilər. Dəqiqləşdirmək üçün xəritəyə və yaxınlıqdakı şəkillərə baxın.',
    isExif: false,
  };
}

function reasonForCandidate(p: PlaceCandidate): string {
  if (p.queryUsed === 'landmark') return 'Şəkildəki məşhur yer';
  if (p.queryUsed === 'manual_center') return 'Yazdığınız şəhərin mərkəzi';
  if (p.queryUsed === 'center') return 'Şəhər mərkəzi';
  if (p.source === 'overpass') return 'Qəbiristanlıq formasına uyğun';
  if (p.queryUsed === 'qəbiristanlıq') return 'Qəbiristanlıq formasına uyğun';
  return 'Şəkildəki yazı ilə uyğunlaşdı';
}

function buildOcrOutcome(
  places: PlaceCandidate[],
  texts: string[],
  extras?: { plates?: DetectedPlate[]; deviceWatermark?: string | null },
): LocateOutcome {
  const candidates: PlaceSuggestion[] = [];
  for (const p of places) {
    if (candidates.length >= 4) break;
    if (!isValidCoord(p.latitude, p.longitude)) continue;
    if (candidates.some((c) => distanceMeters(c.latitude, c.longitude, p.latitude, p.longitude) < 120)) {
      continue;
    }
    candidates.push({
      label: p.name,
      city: p.city,
      country: p.country,
      latitude: p.latitude,
      longitude: p.longitude,
      radiusMeters: p.radiusMeters,
      reason: reasonForCandidate(p),
      source:
        p.source === 'overpass'
          ? 'overpass'
          : p.source === 'photon'
            ? 'photon'
            : p.source === 'landmark'
              ? 'ai'
              : 'nominatim',
    });
  }
  const primary = candidates[0];
  const primaryRaw = places[0];

  let confidence: 'high' | 'medium' | 'low' = 'medium';
  let confidenceLabel = 'Şəkildəki yazı ilə tapıldı';
  let honestNote = 'Yer şəkildəki yazılar və açıq xəritə (OpenStreetMap) ilə tapıldı.';

  if (primaryRaw?.queryUsed === 'landmark') {
    confidence = 'high';
    confidenceLabel = 'Şəkildəki məşhur yer';
    honestNote = 'Yer şəkildəki yazı və məşhur yer siyahısı ilə tapıldı.';
  } else if (primaryRaw?.queryUsed === 'manual_center' || primaryRaw?.queryUsed === 'center') {
    confidence = 'low';
    confidenceLabel = 'Şəhər mərkəzi';
    honestNote =
      primaryRaw?.queryUsed === 'manual_center'
        ? 'Şəkildən dəqiq yer tapılmadı; yazdığınız şəhərin mərkəzi göstərilir.'
        : 'Dəqiq obyekt tapılmadı; şəkildəki şəhərin mərkəzi göstərilir.';
  } else if (primaryRaw?.source === 'overpass' || primaryRaw?.queryUsed === 'qəbiristanlıq') {
    confidenceLabel = 'Qəbiristanlıq uyğunlaşdı';
    honestNote = 'Şəkildəki diziliş qəbiristanlığa uyğundur; yaxınlıqdakı qəbiristanlıqlar göstərilir.';
  }

  const summaryParts: string[] = [];
  if (texts.length > 0) summaryParts.push(`Oxunan yazılar: ${texts.slice(0, 8).join(' · ')}`);
  if (extras?.plates?.length) {
    summaryParts.push(
      `Nömrə nişanı: ${extras.plates
        .map((p) => (p.country ? `${p.plate} (${p.country})` : p.plate))
        .join(' · ')}`,
    );
  }
  if (extras?.deviceWatermark) {
    summaryParts.push(`Şəkildəki cihaz izi: ${extras.deviceWatermark}`);
  }

  return {
    title: primary?.label || 'Naməlum yer',
    subtitle: [primary?.city, primary?.country].filter(Boolean).join(', '),
    candidates,
    confidence,
    confidenceLabel,
    summary: summaryParts.join(' · '),
    honestNote,
    isExif: false,
  };
}

interface PipelineOptions {
  manualHint: PlaceHint | null;
  pixel: PixelScanReport | null;
  includeTiles: boolean;
  onProgress?: (label: string) => void;
}

interface PipelineExtras {
  texts: string[];
  places: PlaceCandidate[];
  hint: PlaceHint | null;
  plates: DetectedPlate[];
  deviceWatermark: string | null;
}

async function runOcrPipeline(
  file: File,
  options: PipelineOptions,
): Promise<PipelineExtras> {
  const { manualHint, pixel, includeTiles, onProgress } = options;
  const ocr = await runBrowserOcr(file, { includeTiles, onProgress });
  const allTexts = Array.from(new Set([...ocr.lines, ...ocr.phrases, ...ocr.words])).slice(0, 30);
  const joined = [ocr.rawText, ...allTexts].join(' ');
  // Licence plates and a burned-in phone watermark are clues too.
  const plates = detectLicensePlates(ocr.rawText || allTexts.join('\n'));
  const deviceWatermark = detectDeviceWatermark(joined);
  const plateCountry = plates.find((p) => p.countryCode);
  const plateHint = plateCountry ? hintFromCountryCode(plateCountry.countryCode) : null;
  const ocrHint = findPlaceHint(joined) ?? plateHint ?? findPartialPlaceHint(joined);
  const hint = manualHint ?? ocrHint;
  const cemeteryScene = pixel?.sceneType === 'cemetery';

  const picked: PlaceCandidate[] = [];
  const push = (hit: PlaceCandidate) => {
    if (picked.length >= 4) return;
    if (!isValidCoord(hit.latitude, hit.longitude)) return;
    if (!buildCountryMatches(hit.country, hint)) return;
    if (picked.some((x) => distanceMeters(x.latitude, x.longitude, hit.latitude, hit.longitude) < 120)) {
      return;
    }
    picked.push(hit);
  };

  // 1) Known landmark names in the photo text (including partial matches).
  for (const landmarkHit of findLandmarkCandidates(joined, hint)) push(landmarkHit);

  // 1b) Tower silhouette in the skyline (twin/triplet towers) + country hint.
  for (const towerHit of findTowerCandidates(pixel?.towerPeaks ?? 0, hint)) push(towerHit);

  // 2) Cemetery shape pattern: find cemeteries near the known city.
  if (cemeteryScene && !includeTiles && hint) {
    const cems = await searchCemeteriesNear(hint, []).catch(() => [] as PlaceCandidate[]);
    for (const c of cems) push(c);
  }

  // 3) Build text queries from OCR words, skipping the city/country hint itself.
  const queries: string[] = [];
  const addQuery = (q: string) => {
    const cleaned = q.trim();
    if (cleaned.length < 3) return;
    if (queries.some((x) => x.toLowerCase() === cleaned.toLowerCase())) return;
    queries.push(cleaned);
  };

  if (cemeteryScene && hint) {
    addQuery(`qəbiristanlıq ${hint.name !== hint.country ? hint.name : hint.country}`);
    addQuery(`cemetery ${hint.name !== hint.country ? hint.name : hint.country}`);
  }

  const hintWords = new Set<string>();
  if (hint) {
    for (const w of `${hint.name} ${hint.country}`.split(/\s+/)) {
      const n = normalizeForMatch(w);
      if (n) hintWords.add(n);
    }
  }

  const isUsefulPhrase = (phrase: string) => {
    const tokens = phrase
      .split(' ')
      .map((t) => normalizeForMatch(t))
      .filter((t) => t && !isGenericWord(t));
    if (tokens.length === 0) return false;
    return tokens.some((t) => !hintWords.has(t));
  };

  for (const line of ocr.lines) {
    if (isUsefulPhrase(line)) addQuery(line);
  }
  for (const phrase of ocr.phrases) {
    if (isUsefulPhrase(phrase)) addQuery(phrase);
  }
  for (const word of ocr.words) {
    const n = normalizeForMatch(word);
    if (word.length >= 5 && !isGenericWord(n) && !hintWords.has(n)) addQuery(word);
  }
  if (hint) addQuery(hint.name);

  const bias = hint && (hint.lat !== 0 || hint.lon !== 0) ? { lat: hint.lat, lon: hint.lon } : undefined;
  const searchQueries = queries.slice(0, includeTiles ? 6 : 4);
  const settled = await Promise.allSettled(
    searchQueries.map((q) =>
      searchFreeMapDirect(q, hint?.name ?? '', hint?.country ?? '', bias, hint?.countryCode),
    ),
  );

  for (let i = 0; i < settled.length; i++) {
    const r = settled[i];
    const q = searchQueries[i];
    if (r.status !== 'fulfilled') continue;
    for (const hit of r.value) {
      const cityMatch = Boolean(
        hint?.name &&
          normalizeForMatch(`${hit.city} ${hit.displayName}`).includes(normalizeForMatch(hint.name)),
      );
      if (!hasDistinctiveOverlap(hit.name, q) && !cityMatch) continue;
      push(hit);
    }
  }

  // Drop generic city-centre hits when a specific place was already found.
  if (hint) {
    const hintNorm = normalizeForMatch(hint.name);
    const hasSpecific = picked.some(
      (p) => p.radiusMeters <= 5000 && normalizeForMatch(p.name) !== hintNorm,
    );
    if (hasSpecific) {
      for (let i = picked.length - 1; i >= 0; i--) {
        if (
          normalizeForMatch(picked[i].name) === hintNorm &&
          picked[i].radiusMeters >= 10000
        ) {
          picked.splice(i, 1);
        }
      }
    }
  }

  // 4) Deep pass: if a cemetery is visible, search its layout in open map data.
  if (picked.length === 0 && cemeteryScene && hint) {
    const city = hint.name !== hint.country ? hint.name : hint.country;
    const cems = await searchCemeteriesNear(hint, [`qəbiristanlıq ${city}`, `cemetery ${city}`]).catch(
      () => [] as PlaceCandidate[],
    );
    for (const c of cems) push(c);
  }

  // 5) Final fallback: show the city/country centre when nothing specific matched.
  if (picked.length === 0 && hint && isValidCoord(hint.lat, hint.lon) && (hint.lat !== 0 || hint.lon !== 0)) {
    const isCountryOnly = hint.name === hint.country;
    picked.push({
      name: hint.name,
      displayName: [hint.name, hint.country]
        .filter((x, idx, arr) => x && arr.indexOf(x) === idx)
        .join(', '),
      city: hint.name,
      country: hint.country,
      latitude: hint.lat,
      longitude: hint.lon,
      radiusMeters: isCountryOnly ? 180000 : 12000,
      source: 'photon',
      queryUsed: manualHint ? 'manual_center' : 'center',
    });
  }

  return { texts: allTexts, places: picked.slice(0, 4), hint, plates, deviceWatermark };
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [scanStep, setScanStep] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<LocateOutcome | null>(null);
  const [exifInfo, setExifInfo] = useState<ExifMetadata | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [manualCountry, setManualCountry] = useState('');
  const [manualCity, setManualCity] = useState('');
  const [progressNote, setProgressNote] = useState('');
  const [scanReport, setScanReport] = useState<PixelScanReport | null>(null);
  const [plates, setPlates] = useState<DetectedPlate[]>([]);
  const [deviceWatermark, setDeviceWatermark] = useState<string | null>(null);
  const [nearbyPhotos, setNearbyPhotos] = useState<NearbyPhoto[]>([]);
  const [nearbyState, setNearbyState] = useState<'idle' | 'loading' | 'done' | 'empty'>('idle');
  const [aiReport, setAiReport] = useState<AiDetectionResult | null>(null);
  const [aiChecking, setAiChecking] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  const aiRunId = useRef(0);

  useEffect(() => {
    if (!isBusy) {
      setScanStep(0);
      return;
    }
    const timer = window.setInterval(() => {
      setScanStep((step) => (step + 1) % SCAN_STEPS.length);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isBusy]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  // Nearby photos of the located area (Wikimedia Commons geo search, no API key).
  useEffect(() => {
    if (!outcome || isBusy) {
      setNearbyPhotos([]);
      setNearbyState('idle');
      return;
    }
    const primary = outcome.candidates[Math.min(Math.max(0, selectedIndex), outcome.candidates.length - 1)];
    if (!primary) return;
    let cancelled = false;
    setNearbyPhotos([]);
    setNearbyState('loading');
    const radius = primary.radiusMeters <= 500 ? 400 : 1500;
    searchNearbyPhotos(primary.latitude, primary.longitude, radius)
      .then((photos) => {
        if (cancelled) return;
        setNearbyPhotos(photos);
        setNearbyState(photos.length > 0 ? 'done' : 'empty');
      })
      .catch(() => {
        if (cancelled) return;
        setNearbyState('empty');
      });
    return () => {
      cancelled = true;
    };
  }, [outcome, selectedIndex, isBusy]);

  const mapTargets = useMemo<MapTarget[]>(() => {
    if (!outcome) return [];
    return outcome.candidates.map((c, idx) => ({
      label: c.label,
      subtitle: [c.city, c.country].filter(Boolean).join(', ') || c.reason,
      latitude: c.latitude,
      longitude: c.longitude,
      radiusMeters: c.radiusMeters,
      isPrimary: idx === 0,
      isExif: outcome.isExif,
    }));
  }, [outcome]);

  const safeIndex =
    mapTargets.length > 0 ? Math.min(Math.max(0, selectedIndex), mapTargets.length - 1) : 0;
  const activeCandidate = outcome ? outcome.candidates[safeIndex] : null;

  const locateViaApi = async (file: File): Promise<VisualAnalysisResult | null> => {
    try {
      const encoded = await prepareImageForAnalysis(file);
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 45000);
      const response = await fetch('/api/locate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: encoded.base64,
          mimeType: encoded.mimeType,
        }),
        signal: controller.signal,
      }).finally(() => window.clearTimeout(timer));
      if (!response.ok) return null;
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) return null;
      const data = await response.json().catch(() => null);
      if (!data || typeof data !== 'object') return null;
      return data as VisualAnalysisResult;
    } catch {
      return null;
    }
  };

  const runAiCheckForFile = async (file: File) => {
    const runId = ++aiRunId.current;
    setAiReport(null);
    setAiChecking(true);
    setAiProgress('AI yoxlaması: faylın izləri oxunur…');
    try {
      const exif = await extractExifMetadata(file).catch(() => null);
      const report = await runAiCheck(file, {
        exif,
        onProgress: (label) => {
          if (aiRunId.current === runId) setAiProgress(label);
        },
      });
      if (aiRunId.current === runId) setAiReport(report);
    } catch {
      if (aiRunId.current === runId) setAiReport(null);
    } finally {
      if (aiRunId.current === runId) {
        setAiChecking(false);
        setAiProgress('');
      }
    }
  };

  const runAnalysis = async (file: File, manual?: { country: string; city: string }) => {
    setIsBusy(true);
    setErrorText(null);
    setOutcome(null);
    setExifInfo(null);
    setSelectedIndex(0);
    setScanReport(null);
    setProgressNote('');
    setPlates([]);
    setDeviceWatermark(null);

    try {
      const exif = await extractExifMetadata(file);
      setExifInfo(exif);
      if (exif.hasGps && exif.latitude !== null && exif.longitude !== null) {
        const address = await fetchReverseAddress(exif.latitude, exif.longitude);
        setOutcome(buildExifOutcome(address, exif.latitude, exif.longitude));
        return;
      }

      setProgressNote('Piksellər yoxlanılır — binalar, naxışlar, yazılar…');

      // Pixel-by-pixel scan, optional AI server and manual city/country hint run together.
      const [pixelReport, visual, manualHint] = await Promise.all([
        analyzePixels(file).catch(() => null),
        locateViaApi(file),
        resolvePlaceHint(manual?.city ?? '', manual?.country ?? '').catch(() => null),
      ]);
      setScanReport(pixelReport);

      // 1) Server AI result when a backend is present
      let outcome: LocateOutcome | null = null;
      if (visual) {
        const built = buildVisualOutcome(visual);
        if (built.candidates.length > 0) outcome = built;
      }

      // 2) Fast browser-only pass: OCR + plates + landmarks + open map search
      const emptyExtras: PipelineExtras = {
        texts: [],
        places: [],
        hint: manualHint,
        plates: [],
        deviceWatermark: null,
      };
      let texts: string[] = [];
      let hint: PlaceHint | null = manualHint;
      let allPlates: DetectedPlate[] = [];
      let watermark: string | null = null;
      if (!outcome) {
        const quick = await runOcrPipeline(file, {
          manualHint,
          pixel: pixelReport,
          includeTiles: false,
          onProgress: setProgressNote,
        }).catch(() => emptyExtras);
        texts = quick.texts;
        hint = quick.hint;
        allPlates = quick.plates;
        watermark = quick.deviceWatermark;
        setPlates(allPlates);
        setDeviceWatermark(watermark);
        if (quick.places.length > 0) {
          outcome = buildOcrOutcome(quick.places, quick.texts, {
            plates: allPlates,
            deviceWatermark: watermark,
          });
        }
      }

      // 3) Automatic second pass: tiles, partial words, plates, towers, cemetery shapes
      if (!outcome) {
        setProgressNote('İkinci keçid: daha dərin axtarış…');
        const deep = await runOcrPipeline(file, {
          manualHint,
          pixel: pixelReport,
          includeTiles: true,
          onProgress: setProgressNote,
        }).catch(() => ({ ...emptyExtras, hint: hint ?? manualHint }));
        texts = Array.from(new Set([...texts, ...deep.texts]));
        hint = deep.hint ?? hint;
        const known = new Set(allPlates.map((p) => p.plate));
        allPlates = [...allPlates, ...deep.plates.filter((p) => !known.has(p.plate))];
        watermark = watermark ?? deep.deviceWatermark;
        setPlates(allPlates);
        setDeviceWatermark(watermark);
        if (deep.places.length > 0) {
          outcome = buildOcrOutcome(deep.places, texts, {
            plates: allPlates,
            deviceWatermark: watermark,
          });
        }
      }

      // 4) GeoCLIP: open AI model in the browser as a visual check when the text clues are not sure.
      let geoClipTried = false;
      let geoClipFailed = false;
      const wantGeoClip = !outcome || outcome.confidence !== 'high';
      if (wantGeoClip) {
        geoClipTried = true;
        setProgressNote('GeoCLIP AI modeli hazırlanır…');
        const geo = await runGeoClip(file, { onProgress: setProgressNote }).catch(() => null);
        const geoBest = geo?.predictions[0];
        const geoStrong = Boolean(geoBest && geoBest.probability >= 0.25);
        if (geo && geo.predictions.length > 0) {
          const geoOutcome = await buildGeoClipOutcome(geo, {
            texts,
            plates: allPlates,
            deviceWatermark: watermark,
          }, []);
          if (!outcome) {
            outcome = geoOutcome;
          } else if (geoStrong) {
            // The visual model is surer than a loose text search: put it first and keep
            // the OCR hits as extra candidates below.
            const merged: PlaceSuggestion[] = [...geoOutcome.candidates];
            for (const c of outcome.candidates) {
              if (merged.length >= 4) break;
              if (
                merged.some(
                  (m) => distanceMeters(m.latitude, m.longitude, c.latitude, c.longitude) < 120,
                )
              ) {
                continue;
              }
              merged.push(c);
            }
            outcome = { ...geoOutcome, candidates: merged };
          } else {
            // Keep the text hit, add the GeoCLIP guesses as alternatives.
            const merged: PlaceSuggestion[] = [...outcome.candidates];
            for (const c of geoOutcome.candidates) {
              if (merged.length >= 4) break;
              if (
                merged.some(
                  (m) => distanceMeters(m.latitude, m.longitude, c.latitude, c.longitude) < 120,
                )
              ) {
                continue;
              }
              merged.push(c);
            }
            outcome = { ...outcome, candidates: merged };
          }
        } else {
          geoClipFailed = true;
        }
      }

      if (!outcome) {
        const geoNote =
          geoClipTried && geoClipFailed
            ? ' GeoCLIP AI modeli yüklənmədi (yavaş internet və ya köhnə brauzer ola bilər).'
            : '';
        const plateLine = allPlates.length
          ? ` Nömrə nişanı: ${allPlates
              .map((p) => (p.country ? `${p.plate} (${p.country})` : p.plate))
              .join(' · ')}.`
          : '';
        if (pixelReport?.sceneType === 'cemetery') {
          setErrorText(
            (manualHint || hint
              ? 'Qəbiristanlıq görünür, amma uyğun yer tapılmadı. Şəhəri dəqiq yazıb yenidən axtarın.'
              : 'Şəkildə qəbiristanlıq görünür. Aşağıda şəhər və ölkə yazıb yenidən axtarın.') + geoNote,
          );
        } else if (texts.length > 0 || plateLine) {
          setErrorText(
            `Yer tapılmadı.${texts.length ? ` Şəkildə oxunan yazılar: ${texts.slice(0, 8).join(' · ')}.` : ''}${plateLine}${geoNote}`,
          );
        } else if (pixelReport?.towerLabel) {
          setErrorText(
            `Şəkildə ${pixelReport.towerLabel.toLowerCase()} görünür, amma ölkə bəlli deyil. Aşağıda şəhər və ölkə yazıb yenidən axtarın.${geoNote}`,
          );
        } else {
          setErrorText(
            `Şəkildə yer tapmağa kömək edəcək yazı və ya ipucu tapılmadı. Aşağıda şəhər və ölkə yazıb yenidən axtarın.${geoNote}`,
          );
        }
        return;
      }
      setOutcome(outcome);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Şəkil analiz olunarkən xəta baş verdi.',
      );
    } finally {
      setIsBusy(false);
      setProgressNote('');
    }
  };

  const applySelectedFile = (file: File) => {
    const typeOk =
      ACCEPTED_TYPES.has((file.type || '').toLowerCase()) ||
      /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '');
    if (!typeOk) {
      setErrorText('Zəhmət olmasa şəkil seçin (JPEG, PNG, WebP, GIF, HEIC).');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setErrorText('Fayl 25 MB limitini keçir. Daha kiçik şəkil seçin.');
      return;
    }
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setPreviewUrl(URL.createObjectURL(file));
    setLastFile(file);
    void runAiCheckForFile(file);
    void runAnalysis(file, { country: manualCountry, city: manualCity });
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) applySelectedFile(file);
    e.target.value = '';
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) applySelectedFile(file);
  };

  const handleReset = () => {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setPreviewUrl(null);
    setLastFile(null);
    setOutcome(null);
    setExifInfo(null);
    setErrorText(null);
    setSelectedIndex(0);
    setScanReport(null);
    setProgressNote('');
    setPlates([]);
    setDeviceWatermark(null);
    aiRunId.current += 1;
    setAiReport(null);
    setAiChecking(false);
    setAiProgress('');
  };

  const openPicker = () => fileInputRef.current?.click();

  const isSure = Boolean(outcome && outcome.confidence === 'high');
  const showCandidateList = Boolean(outcome && !isSure && outcome.candidates.length > 1);

  const aiTone = aiReport
    ? aiReport.verdict === 'ai'
      ? {
          box: 'bg-rose-50 border-rose-200 text-rose-700',
          bar: 'bg-rose-500',
          chip: 'bg-rose-50 text-rose-700 border-rose-200',
        }
      : aiReport.verdict === 'real'
        ? {
            box: 'bg-emerald-50 border-emerald-200 text-emerald-700',
            bar: 'bg-emerald-500',
            chip: 'bg-emerald-50 text-emerald-700 border-emerald-200',
          }
        : {
            box: 'bg-amber-50 border-amber-200 text-amber-700',
            bar: 'bg-amber-500',
            chip: 'bg-amber-50 text-amber-700 border-amber-200',
          }
    : {
        box: 'bg-slate-50 border-slate-200 text-slate-600',
        bar: 'bg-slate-400',
        chip: 'bg-slate-100 text-slate-600 border-slate-200',
      };

  const exifRows: Array<{ label: string; value: string }> = [];
  if (exifInfo) {
    if (deviceWatermark) {
      exifRows.push({ label: 'Şəkildəki cihaz izi', value: deviceWatermark });
    }
    exifRows.push({
      label: 'Fayl',
      value: `${exifInfo.fileName} (${formatFileSize(exifInfo.fileSizeBytes)})`,
    });
    const camera = [exifInfo.cameraMake, exifInfo.cameraModel].filter(Boolean).join(' ');
    if (camera) exifRows.push({ label: 'Cihaz', value: camera });
    if (exifInfo.lensModel) exifRows.push({ label: 'Obyektiv', value: exifInfo.lensModel });
    if (exifInfo.dateTime) exifRows.push({ label: 'Çəkilmə tarixi', value: exifInfo.dateTime });
    if (exifInfo.width && exifInfo.height) {
      exifRows.push({ label: 'Ölçü', value: `${exifInfo.width} × ${exifInfo.height} px` });
    }
    const exposure = [
      exifInfo.focalLength,
      exifInfo.fNumber,
      exifInfo.exposureTime,
      exifInfo.iso ? `ISO ${exifInfo.iso}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    if (exposure) exifRows.push({ label: 'Kamera ayarları', value: exposure });
    if (exifInfo.altitude !== null) exifRows.push({ label: 'Yüksəklik', value: `${exifInfo.altitude} m` });
    if (exifInfo.hasGps && exifInfo.latitude !== null && exifInfo.longitude !== null) {
      exifRows.push({
        label: 'GPS',
        value: `${exifInfo.latitude.toFixed(5)}, ${exifInfo.longitude.toFixed(5)}`,
      });
    }
    if (exifInfo.software) exifRows.push({ label: 'Proqram', value: exifInfo.software });
  }
  for (const plate of plates) {
    exifRows.push({
      label: 'Nömrə nişanı',
      value: plate.country ? `${plate.plate} (${plate.country})` : plate.plate,
    });
  }

  return (
    <div
      className="min-h-screen bg-[#f4f6fb] text-slate-900"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
        className="sr-only"
        onChange={handleFileInputChange}
      />

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <button type="button" onClick={handleReset} className="flex items-center gap-2.5 cursor-pointer">
            <span className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-lg shadow-indigo-500/30">
              <MapPin className="w-5 h-5" aria-hidden="true" />
            </span>
            <span className="text-left leading-tight">
              <span className="block text-base font-extrabold tracking-tight">Yer Tap</span>
              <span className="block text-[11px] text-slate-500">Şəkli at, yerini tap</span>
            </span>
          </button>

          {previewUrl && (
            <button
              type="button"
              onClick={openPicker}
              className="inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-white rounded-xl bg-slate-900 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ImagePlus className="w-4 h-4" aria-hidden="true" />
              Başqa şəkil
            </button>
          )}
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 pt-6 pb-14 space-y-5">
        {!previewUrl ? (
          /* Upload hero */
          <section className="pt-6 sm:pt-14">
            <div className="text-center space-y-3 mb-8">
              <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight leading-[1.05]">
                Şəkli at,
                <span className="bg-gradient-to-r from-indigo-600 to-violet-600 bg-clip-text text-transparent">
                  {' '}
                  yerini tap
                </span>
              </h1>
              <p className="text-sm sm:text-base text-slate-600 max-w-md mx-auto">
                Şəkil seçin və ya buraya atın. Bina, siluet və yazıları araşdırıb dəqiq yeri xəritədə göstərəcəyik.
                Həm də şəklin AI ilə yaradılıb-yaradılmadığını faizlə yoxlayacağıq.
              </p>
            </div>

            <button
              type="button"
              onClick={openPicker}
              className={`group w-full rounded-3xl border-2 border-dashed bg-white px-6 py-14 sm:py-20 flex flex-col items-center text-center transition-all cursor-pointer ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50 scale-[1.01]'
                  : 'border-slate-300 hover:border-indigo-400 hover:bg-indigo-50/40 hover:shadow-xl hover:shadow-indigo-500/5'
              }`}
            >
              <span className="relative flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-xl shadow-indigo-500/30 mb-5 group-hover:scale-105 transition-transform">
                <span className="absolute inset-0 rounded-2xl ring-2 ring-indigo-400/50 radar-ping" />
                <Upload className="w-8 h-8" aria-hidden="true" />
              </span>
              <span className="text-lg font-bold text-slate-900">Şəkil seçin və ya buraya atın</span>
              <span className="text-sm text-slate-500 mt-1.5">JPEG, PNG, WebP, GIF və ya HEIC</span>
            </button>
            <p className="text-xs text-slate-400 text-center mt-4 max-w-md mx-auto">
              AI yoxlaması üçün ilk dəfə təxminən 36 MB, yer tapmaq üçün GeoCLIP modeli üçün təxminən
              250 MB yüklənir; sonra brauzerdə saxlanılır. Hamısı brauzerdə işləyir, API açarı lazım deyil.
            </p>
          </section>
        ) : (
          <>
            {/* Result card with photo, located word, or candidate list */}
            <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 overflow-hidden">
              <div className="flex flex-col sm:flex-row">
                {/* Photo with scan animation */}
                <div className="relative sm:w-64 md:w-72 shrink-0 bg-slate-900 aspect-[4/3] sm:aspect-auto sm:min-h-[260px]">
                  <img
                    src={previewUrl}
                    alt="Yüklənən şəkil"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  {isBusy && (
                    <div className="absolute inset-0 bg-slate-950/35 overflow-hidden">
                      <div className="scan-dots" />
                      <div className="pixel-scan-grid" />
                      <div className="scan-line" />
                      <div className="absolute inset-0 flex items-center justify-center">
                        <span className="w-14 h-14 rounded-full border-2 border-white/40 border-t-white animate-spin" />
                      </div>
                    </div>
                  )}
                  <div className="absolute top-3 right-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={openPicker}
                      className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900/70 backdrop-blur rounded-lg hover:bg-slate-900 transition-colors cursor-pointer"
                    >
                      Dəyiş
                    </button>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="p-1.5 text-white bg-slate-900/70 backdrop-blur rounded-lg hover:bg-rose-600 transition-colors cursor-pointer"
                      title="Şəkli sil"
                      aria-label="Şəkli sil"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Right: status / result */}
                <div className="flex-1 min-w-0 p-5 sm:p-7 flex flex-col justify-center">
                  {isBusy ? (
                    <div className="space-y-4">
                      <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
                        <span className="w-2 h-2 rounded-full bg-indigo-500 pulse-dot" />
                        Axtarılır
                      </div>
                      <p className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                        {progressNote || SCAN_STEPS[scanStep]}
                      </p>
                      <div className="h-1.5 w-full max-w-xs rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full w-full shimmer-bar rounded-full" />
                      </div>
                    </div>
                  ) : errorText ? (
                    <div className="space-y-4">
                      <div className="inline-flex items-center gap-2 text-red-600">
                        <AlertCircle className="w-5 h-5" aria-hidden="true" />
                        <span className="font-semibold">Alınmadı</span>
                      </div>
                      <p className="text-sm text-slate-700 leading-relaxed">{errorText}</p>
                      {lastFile && (
                        <button
                          type="button"
                          onClick={() => runAnalysis(lastFile)}
                          className="inline-flex items-center gap-2 px-4 h-10 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" aria-hidden="true" />
                          Yenidən cəhd et
                        </button>
                      )}
                    </div>
                  ) : outcome && showCandidateList ? (
                    <div className="space-y-3">
                      <div className="text-xs font-semibold uppercase tracking-wider text-amber-600">
                        Dəqiq deyil — bənzər yerlər
                      </div>
                      <div className="grid grid-cols-1 gap-2">
                        {outcome.candidates.map((c, idx) => {
                          const active = idx === safeIndex;
                          return (
                            <button
                              key={`${c.label}-${idx}`}
                              type="button"
                              onClick={() => setSelectedIndex(idx)}
                              className={`flex items-center justify-between gap-3 w-full text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
                                active
                                  ? 'border-indigo-500 bg-indigo-50 shadow-sm'
                                  : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'
                              }`}
                            >
                              <span className="min-w-0">
                                <span className="block text-base sm:text-lg font-bold text-slate-900 truncate">
                                  {c.label}
                                </span>
                                {(c.city || c.country) && (
                                  <span className="block text-xs text-slate-500 truncate">
                                    {[c.city, c.country].filter(Boolean).join(', ')}
                                  </span>
                                )}
                              </span>
                              <span
                                className={`text-xs font-mono shrink-0 ${
                                  active ? 'text-indigo-600' : 'text-slate-400'
                                }`}
                              >
                                #{idx + 1}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : outcome ? (
                    <div className="space-y-2.5">
                      <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-600">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        {outcome.confidenceLabel || 'Tapıldı'}
                      </div>
                      <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight leading-[1.05] break-words">
                        {outcome.title}
                      </h1>
                      {outcome.subtitle && (
                        <p className="text-sm sm:text-base text-slate-600">{outcome.subtitle}</p>
                      )}
                      {outcome.summary && (
                        <p className="text-xs sm:text-sm text-slate-500 leading-relaxed pt-1 max-w-xl">
                          {outcome.summary}
                        </p>
                      )}
                      {activeCandidate && (
                        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 text-xs">
                          <div className="rounded-xl bg-slate-50 px-3 py-2">
                            <dt className="text-slate-400">Şəhər</dt>
                            <dd className="font-semibold text-slate-800 break-words">
                              {activeCandidate.city || '—'}
                            </dd>
                          </div>
                          <div className="rounded-xl bg-slate-50 px-3 py-2">
                            <dt className="text-slate-400">Ölkə</dt>
                            <dd className="font-semibold text-slate-800 break-words">
                              {activeCandidate.country || '—'}
                            </dd>
                          </div>
                          <div className="rounded-xl bg-slate-50 px-3 py-2">
                            <dt className="text-slate-400">Mərkəz</dt>
                            <dd className="font-mono text-slate-800 break-words">
                              {formatCoords(activeCandidate.latitude, activeCandidate.longitude)}
                            </dd>
                          </div>
                        </dl>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>

            {/* AI photo check: works even when EXIF is stripped or the image was re-downloaded */}
            {previewUrl && (aiChecking || aiReport) && (
              <section
                className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 p-5 sm:p-6"
                aria-label="AI yoxlaması"
              >
                <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                  <div
                    className={`shrink-0 w-28 h-28 rounded-2xl border flex flex-col items-center justify-center text-center ${aiTone.box}`}
                  >
                    {aiReport ? (
                      <>
                        <span className="text-3xl font-extrabold leading-none tabular-nums">
                          {aiReport.aiPercent === null ? '—' : `%${aiReport.aiPercent}`}
                        </span>
                        <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider">
                          AI ehtimalı
                        </span>
                      </>
                    ) : (
                      <span
                        className="w-9 h-9 rounded-full border-2 border-slate-300 border-t-slate-700 animate-spin"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-bold text-slate-900">AI yoxlaması</h2>
                      {aiReport && (
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded-full border ${aiTone.chip}`}
                        >
                          {aiReport.verdictLabel}
                        </span>
                      )}
                    </div>
                    {aiChecking && !aiReport ? (
                      <p className="text-sm text-slate-600">
                        {aiProgress || 'AI modelləri şəkli yoxlayır…'}
                      </p>
                    ) : aiReport ? (
                      <>
                        {aiReport.aiPercent !== null && (
                          <div className="h-2 w-full max-w-md rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${aiTone.bar}`}
                              style={{ width: `${aiReport.aiPercent}%` }}
                            />
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          {aiReport.tamarilloPercent !== null && (
                            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-600">
                              Model 1 (Tamarillo): %{aiReport.tamarilloPercent} AI
                            </span>
                          )}
                          {aiReport.pePercent !== null && (
                            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-600">
                              Model 2 (Perception Encoder): %{aiReport.pePercent} AI
                            </span>
                          )}
                          {aiReport.metadataFlags.map((flag) => (
                            <span
                              key={flag}
                              className="px-2 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700"
                            >
                              Metaməlumat: {flag}
                            </span>
                          ))}
                          {aiReport.filenameHint && (
                            <span className="px-2 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">
                              Fayl adı: {aiReport.filenameHint}
                            </span>
                          )}
                          {aiReport.cameraEvidence && (
                            <span className="px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700">
                              Kamera izi: {aiReport.cameraEvidence}
                            </span>
                          )}
                          {aiReport.stripped && (
                            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-500">
                              EXIF silinib
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">{aiReport.note}</p>
                        {aiReport.modelWarning && (
                          <p className="text-xs text-amber-600 leading-relaxed">
                            {aiReport.modelWarning}
                          </p>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>
              </section>
            )}

            {/* Active candidate details + confidence */}
            {!isBusy && outcome && activeCandidate && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <MapPin className="w-3.5 h-3.5 text-indigo-600" aria-hidden="true" />
                  {activeCandidate.label}
                  {activeCandidate.city ? ` · ${activeCandidate.city}` : ''}
                </span>
                <span className="font-mono tabular-nums">
                  {formatCoords(activeCandidate.latitude, activeCandidate.longitude)} ·{' '}
                  {formatRadius(activeCandidate.radiusMeters)}
                </span>
              </div>
            )}

            {!isBusy && outcome?.honestNote && (
              <p className="px-1 text-xs text-slate-500 leading-relaxed">{outcome.honestNote}</p>
            )}

            {/* Map opens below */}
            <section
              className="rounded-3xl overflow-hidden border border-slate-200 shadow-xl shadow-slate-900/5 bg-white"
              aria-label="Xəritə"
            >
              <LocationMap
                targets={mapTargets}
                activeIndex={safeIndex}
                onSelectTarget={setSelectedIndex}
                hasActivePhoto={Boolean(previewUrl)}
                isLoading={isBusy}
                photos={!isBusy ? nearbyPhotos : []}
              />
            </section>

            {/* Other photos of the located area (Wikimedia Commons + Google Maps) */}
            {!isBusy && activeCandidate && (
              <section
                className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 p-5 sm:p-6 space-y-4"
                aria-label="Ərazinin digər şəkilləri"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Bu ərazidən başqa şəkillər</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {activeCandidate.label}
                      {activeCandidate.city ? ` · ${activeCandidate.city}` : ''}
                    </p>
                  </div>
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${activeCandidate.latitude.toFixed(6)},${activeCandidate.longitude.toFixed(6)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 h-8 text-xs font-semibold text-slate-700 rounded-lg border border-slate-200 hover:bg-slate-50"
                  >
                    Google Maps-da aç
                  </a>
                </div>
                {nearbyState === 'loading' ? (
                  <p className="text-xs text-slate-500">Ərazinin şəkilləri axtarılır…</p>
                ) : nearbyPhotos.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                    {nearbyPhotos.map((photo, idx) => (
                      <a
                        key={`${photo.pageUrl}-${idx}`}
                        href={photo.pageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group block rounded-xl overflow-hidden border border-slate-200 bg-slate-50 hover:border-indigo-400 transition-colors"
                      >
                        <img
                          src={photo.thumbUrl}
                          alt={photo.title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[4/3] object-cover"
                        />
                        <span className="block px-2 py-1.5 text-[11px] font-medium text-slate-700 truncate">
                          {photo.title}
                        </span>
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Bu nöqtə üçün açıq mənbədə yaxın şəkil tapılmadı. Google Maps düyməsi ilə
                    ərazinin şəkillərinə baxa bilərsiniz.
                  </p>
                )}
              </section>
            )}

            {/* Pixel scan summary */}
            {!isBusy && scanReport && (
              <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">Piksel analizi:</span>
                <span>{scanReport.sceneLabel}</span>
                <span>Bina {scanReport.buildingPercent}%</span>
                <span>Naxış {scanReport.patternPercent}%</span>
                <span>Yaşıllıq {scanReport.greenPercent}%</span>
                <span>Səma {scanReport.skyPercent}%</span>
                <span>Mətn {scanReport.textPercent}%</span>
                {scanReport.towerLabel && (
                  <span className="font-semibold text-indigo-700">{scanReport.towerLabel}</span>
                )}
                <span className="text-slate-400">
                  {scanReport.pixelsScanned.toLocaleString('az-AZ')} piksel
                </span>
              </section>
            )}

            {/* Device / file metadata (EXIF) */}
            {exifInfo && !isBusy && exifRows.length > 0 && (
              <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 p-5 sm:p-6 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">Cihaz və fayl məlumatı</h2>
                  <span
                    className={`text-xs font-semibold ${
                      exifInfo.hasGps ? 'text-emerald-600' : 'text-slate-400'
                    }`}
                  >
                    {exifInfo.hasGps ? 'GPS mövcuddur' : 'GPS yoxdur'}
                  </span>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-xs">
                  {exifRows.map((row) => (
                    <div
                      key={row.label}
                      className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-100"
                    >
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd className="text-slate-800 font-mono text-right break-all">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </>
        )}

        {/* Optional manual country/city hints (at the bottom) */}
        <section
          className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 p-5 sm:p-6 space-y-4"
          aria-label="Əl ilə axtarış"
        >
          <div>
            <h2 className="text-sm font-bold text-slate-900">Əl ilə axtarış (istəyə bağlı)</h2>
            <p className="text-xs text-slate-500 mt-1">
              Bilmirsinizsə boş saxlayın. Ölkə və şəhər yazsanız, axtarış daha sürətli və dəqiq olar.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-semibold text-slate-600 mb-1">Ölkə</span>
              <input
                list="country-list"
                value={manualCountry}
                onChange={(e) => setManualCountry(e.target.value)}
                placeholder="Məsələn: Azərbaycan"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-slate-600 mb-1">Şəhər</span>
              <input
                list="city-list"
                value={manualCity}
                onChange={(e) => setManualCity(e.target.value)}
                placeholder="Məsələn: Bakı"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:bg-white"
              />
            </label>
          </div>
          <datalist id="country-list">
            {KNOWN_COUNTRY_NAMES.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <datalist id="city-list">
            {KNOWN_CITY_NAMES.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!lastFile || isBusy}
              onClick={() => {
                if (lastFile) {
                  void runAnalysis(lastFile, { country: manualCountry, city: manualCity });
                }
              }}
              className="inline-flex items-center gap-2 px-4 h-10 text-sm font-semibold text-white rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              Yenidən axtar
            </button>
            {(manualCountry || manualCity) && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setManualCountry('');
                  setManualCity('');
                }}
                className="px-4 h-10 text-sm font-semibold text-slate-600 rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
              >
                Təmizlə
              </button>
            )}
            {!lastFile && (
              <span className="text-xs text-slate-400">Əvvəlcə şəkil seçin.</span>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
