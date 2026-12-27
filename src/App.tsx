import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Upload, X, Search, AlertCircle } from 'lucide-react';
import type {
  AnalysisMode,
  AnalysisRecord,
  ExifMetadata,
  MapTarget,
  PlaceCandidate,
  ReverseAddress,
  VisualAnalysisResult,
} from './types';
import { extractExifMetadata } from './utils/exif';
import { formatFileSize, prepareImageForAnalysis } from './utils/image';
import { runBrowserOcr, searchFreeMapDirect } from './utils/ocr';
import { LocationMap } from './components/LocationMap';
import { ResultPanel } from './components/ResultPanel';
import { HistoryView } from './components/HistoryView';

type TabKey = 'analyze' | 'history';

const STORAGE_KEY = 'konum_izci_history_v2';
const MAX_HISTORY_ITEMS = 15;
const ACCEPTED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

function loadHistory(): AnalysisRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AnalysisRecord[]) : [];
  } catch {
    return [];
  }
}

function saveHistory(items: AnalysisRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

async function fetchReverseAddress(lat: number, lon: number): Promise<ReverseAddress | null> {
  try {
    const res = await fetch(
      `/api/reverse-geocode?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}`,
    );
    if (!res.ok) return null;
    return (await res.json()) as ReverseAddress;
  } catch {
    return null;
  }
}

async function searchPlacesSmart(
  query: string,
  cityHint: string,
  countryHint: string,
): Promise<PlaceCandidate[]> {
  // Prefer direct Photon CORS lookup first (API-free, works on GitHub Pages too!)
  const direct = await searchFreeMapDirect(query, cityHint, countryHint);
  if (direct.length > 0) return direct;

  // Fallback to server proxy which combines Photon + OSM Nominatim
  try {
    const url = new URL('/api/search-places', window.location.origin);
    url.searchParams.set('q', query);
    if (cityHint) url.searchParams.set('city', cityHint);
    if (countryHint) url.searchParams.set('country', countryHint);
    const res = await fetch(url.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as { places?: PlaceCandidate[] };
    return Array.isArray(data.places) ? data.places : [];
  } catch {
    return [];
  }
}

function buildExifTitle(address: ReverseAddress | null): { title: string; subtitle: string } {
  if (!address) {
    return {
      title: 'GPS Koordinatı Bulundu',
      subtitle: 'Fotoğrafın gömülü konum verisinden okundu',
    };
  }
  const title =
    address.road ||
    address.neighbourhood ||
    address.suburb ||
    address.city ||
    address.country ||
    'GPS Koordinatı Bulundu';
  const subtitleParts = [
    address.suburb && address.suburb !== title ? address.suburb : null,
    address.city && address.city !== title ? address.city : null,
    address.country && address.country !== title ? address.country : null,
  ].filter(Boolean);
  return {
    title,
    subtitle: subtitleParts.join(', ') || 'EXIF verisinden doğrudan tespit',
  };
}

function buildVisualTitle(visual: VisualAnalysisResult): { title: string; subtitle: string } {
  const title =
    visual.landmark ||
    visual.district ||
    visual.city ||
    visual.country ||
    'Konum tespit edilemedi';
  const subtitleParts = [
    visual.district && visual.district !== title ? visual.district : null,
    visual.city && visual.city !== title ? visual.city : null,
    visual.country && visual.country !== title ? visual.country : null,
  ].filter(Boolean);
  return {
    title,
    subtitle: subtitleParts.join(', '),
  };
}

function dedupeTargets(targets: MapTarget[]): MapTarget[] {
  const out: MapTarget[] = [];
  for (const t of targets) {
    const dup = out.some(
      (existing) =>
        Math.abs(existing.latitude - t.latitude) < 0.0008 &&
        Math.abs(existing.longitude - t.longitude) < 0.0008 &&
        existing.label.toLowerCase() === t.label.toLowerCase(),
    );
    if (!dup) out.push(t);
  }
  return out;
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('analyze');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [countryHint, setCountryHint] = useState('');
  const [cityHint, setCityHint] = useState('');
  const [extraHint, setExtraHint] = useState('');
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('auto');

  const [quickPlaceQuery, setQuickPlaceQuery] = useState('');
  const [isSearchingWord, setIsSearchingWord] = useState(false);

  const [isBusy, setIsBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [activeRecord, setActiveRecord] = useState<AnalysisRecord | null>(null);
  const [extraSearchTargets, setExtraSearchTargets] = useState<MapTarget[]>([]);
  const [activeTargetIndex, setActiveTargetIndex] = useState(0);
  const [history, setHistory] = useState<AnalysisRecord[]>(() => loadHistory());

  useEffect(() => {
    saveHistory(history);
  }, [history]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const mapTargets = useMemo<MapTarget[]>(() => {
    if (extraSearchTargets.length > 0 && !activeRecord) {
      return extraSearchTargets;
    }

    const list: MapTarget[] = [];
    if (activeRecord) {
      if (activeRecord.latitude !== null && activeRecord.longitude !== null) {
        list.push({
          label: activeRecord.title,
          subtitle: activeRecord.subtitle || activeRecord.confidenceLabel,
          latitude: activeRecord.latitude,
          longitude: activeRecord.longitude,
          radiusMeters: activeRecord.radiusMeters,
          isPrimary: true,
          isExif: activeRecord.method === 'exif',
        });
      }
      if (activeRecord.visual?.alternatives) {
        activeRecord.visual.alternatives.forEach((alt) => {
          list.push({
            label: alt.label,
            subtitle: alt.reason || [alt.city, alt.country].filter(Boolean).join(', '),
            latitude: alt.latitude,
            longitude: alt.longitude,
            radiusMeters: alt.radiusMeters,
            isPrimary: false,
            isExif: false,
          });
        });
      }
      if (activeRecord.verifiedPlaces) {
        activeRecord.verifiedPlaces.forEach((place) => {
          list.push({
            label: place.name,
            subtitle: place.displayName || [place.city, place.country].filter(Boolean).join(', '),
            latitude: place.latitude,
            longitude: place.longitude,
            radiusMeters: place.radiusMeters,
            isPrimary: false,
            isExif: false,
          });
        });
      }
    }

    return dedupeTargets([...extraSearchTargets, ...list]).slice(0, 7);
  }, [activeRecord, extraSearchTargets]);

  const handleOpenPicker = () => {
    setActiveTab('analyze');
    fileInputRef.current?.click();
  };

  const applySelectedFile = (file: File) => {
    const typeOk =
      ACCEPTED_TYPES.has((file.type || '').toLowerCase()) ||
      /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '');

    if (!typeOk) {
      setErrorText('Lütfen geçerli bir fotoğraf dosyası seçin (JPEG, PNG, WebP, GIF, HEIC).');
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      setErrorText('Dosya boyutu 25 MB sınırını aşıyor. Daha küçük bir görsel seçin.');
      return;
    }

    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }

    const nextBlobUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(nextBlobUrl);
    setActiveRecord(null);
    setExtraSearchTargets([]);
    setActiveTargetIndex(0);
    setErrorText(null);
    setStatusText(null);
    setActiveTab('analyze');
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

  const handleClearPhoto = () => {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setActiveRecord(null);
    setExtraSearchTargets([]);
    setActiveTargetIndex(0);
    setErrorText(null);
    setStatusText(null);
  };

  const pushToHistory = (record: AnalysisRecord) => {
    setHistory((prev) =>
      [record, ...prev.filter((item) => item.id !== record.id)].slice(0, MAX_HISTORY_ITEMS),
    );
  };

  const runLocalOcrPipeline = async (
    file: File,
    exif: ExifMetadata,
  ): Promise<AnalysisRecord> => {
    const [ocr, encoded] = await Promise.all([
      runBrowserOcr(file, (msg) => setStatusText(msg)),
      prepareImageForAnalysis(file).catch(() => null),
    ]);

    const searchPool = Array.from(
      new Set([
        ...ocr.phrases.slice(0, 5),
        ...ocr.words.filter((w) => w.length >= 5).slice(0, 4),
        ...(extraHint.trim() ? [extraHint.trim()] : []),
      ]),
    );

    const allHits: PlaceCandidate[] = [];
    if (searchPool.length > 0) {
      setStatusText(`"${searchPool[0]}" ve diğer kelimeler haritada aranıyor…`);
      const results = await Promise.allSettled(
        searchPool.slice(0, 4).map((q) => searchPlacesSmart(q, cityHint, countryHint)),
      );
      for (const r of results) {
        if (r.status === 'fulfilled') allHits.push(...r.value);
      }
    }

    const dedupedHits: PlaceCandidate[] = [];
    const seenKeys = new Set<string>();
    for (const h of allHits) {
      const k = `${h.name.toLowerCase()}|${h.latitude.toFixed(3)}|${h.longitude.toFixed(3)}`;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        dedupedHits.push(h);
      }
    }

    const topHit = dedupedHits[0] ?? null;
    const allTexts = Array.from(new Set([...ocr.phrases, ...ocr.words])).slice(0, 20);

    return {
      id: createId(),
      createdAt: new Date().toISOString(),
      fileName: file.name || 'foto.jpg',
      thumbnailDataUrl: encoded?.thumbnailDataUrl || '',
      method: 'ocr_map',
      countryHint,
      cityHint,
      extraHint,
      title: topHit ? topHit.name : allTexts.length > 0 ? 'Yazılar okundu, eşleşme yok' : 'Okunabilir yazı bulunamadı',
      subtitle: topHit
        ? topHit.displayName
        : allTexts.length > 0
          ? 'Aşağıdaki kelimelerden birine tıklayıp veya düzelterek arayabilirsiniz'
          : "API'siz OCR bu fotoğrafta net harf seçemedi",
      latitude: topHit ? topHit.latitude : null,
      longitude: topHit ? topHit.longitude : null,
      radiusMeters: topHit ? topHit.radiusMeters : 0,
      confidence: topHit ? 'medium' : 'low',
      confidenceLabel: topHit ? "API'siz OCR + Harita eşleşti" : 'Doğrulanamadı',
      exif,
      address: null,
      visual: null,
      ocrTexts: allTexts,
      verifiedPlaces: dedupedHits.slice(0, 5),
    };
  };

  const runVisualLocate = async (
    file: File,
    exif: ExifMetadata,
    extraOcrTexts: string[] = [],
  ): Promise<AnalysisRecord> => {
    setStatusText('Görsel yüksek çözünürlükte hazırlanıyor…');
    const encoded = await prepareImageForAnalysis(file);

    setStatusText(
      cityHint || countryHint
        ? `Arka plan yazıları ve görsel ipuçları (${[cityHint, countryHint].filter(Boolean).join(', ')}) taranıyor…`
        : 'Arka plan yazıları ve görsel ipuçları analiz ediliyor…',
    );

    const response = await fetch('/api/locate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: encoded.base64,
        mimeType: encoded.mimeType,
        countryHint,
        cityHint,
        extraHint,
        ocrTexts: extraOcrTexts,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        typeof data?.error === 'string'
          ? data.error
          : 'Görsel konum analizi tamamlanamadı.',
      );
    }

    const visual = data as VisualAnalysisResult;
    const { title, subtitle } = buildVisualTitle(visual);

    return {
      id: createId(),
      createdAt: new Date().toISOString(),
      fileName: file.name || 'foto.jpg',
      thumbnailDataUrl: encoded.thumbnailDataUrl,
      method: 'visual',
      countryHint,
      cityHint,
      extraHint,
      title,
      subtitle,
      latitude: visual.latitude,
      longitude: visual.longitude,
      radiusMeters: visual.radiusMeters,
      confidence: visual.confidence,
      confidenceLabel: visual.confidenceLabel,
      exif,
      address: null,
      visual,
      ocrTexts: visual.detectedTexts ?? [],
      verifiedPlaces: visual.verifiedPlaces ?? [],
    };
  };

  const handleAnalyze = async (overrideMode?: AnalysisMode) => {
    if (!selectedFile) {
      setErrorText('Lütfen önce bir fotoğraf seçin.');
      return;
    }

    const mode = overrideMode ?? analysisMode;
    setIsBusy(true);
    setErrorText(null);
    setExtraSearchTargets([]);
    setActiveTargetIndex(0);

    try {
      setStatusText('GPS / EXIF verisi okunuyor…');
      const exif = await extractExifMetadata(selectedFile);

      // Always prioritize real embedded GPS data first (works for gallery & file sends!)
      if (
        !overrideMode &&
        exif.hasGps &&
        exif.latitude !== null &&
        exif.longitude !== null
      ) {
        setStatusText('GPS koordinatı bulundu, adres çözümleniyor…');
        const [address, encoded] = await Promise.all([
          fetchReverseAddress(exif.latitude, exif.longitude),
          prepareImageForAnalysis(selectedFile).catch(() => null),
        ]);
        const { title, subtitle } = buildExifTitle(address);

        const record: AnalysisRecord = {
          id: createId(),
          createdAt: new Date().toISOString(),
          fileName: selectedFile.name || 'foto.jpg',
          thumbnailDataUrl: encoded?.thumbnailDataUrl || '',
          method: 'exif',
          countryHint,
          cityHint,
          extraHint,
          title,
          subtitle,
          latitude: exif.latitude,
          longitude: exif.longitude,
          radiusMeters: 35,
          confidence: 'high',
          confidenceLabel: 'Kesin GPS kaydı',
          exif,
          address,
          visual: null,
          ocrTexts: [],
          verifiedPlaces: [],
        };

        setActiveRecord(record);
        pushToHistory(record);
        setStatusText(null);
        return;
      }

      if (mode === 'exif_only') {
        const encoded = await prepareImageForAnalysis(selectedFile).catch(() => null);
        const record: AnalysisRecord = {
          id: createId(),
          createdAt: new Date().toISOString(),
          fileName: selectedFile.name || 'foto.jpg',
          thumbnailDataUrl: encoded?.thumbnailDataUrl || '',
          method: 'exif',
          countryHint,
          cityHint,
          extraHint,
          title: 'GPS verisi bulunamadı',
          subtitle: 'Yalnızca GPS tarama modu açık',
          latitude: null,
          longitude: null,
          radiusMeters: 0,
          confidence: 'low',
          confidenceLabel: 'Veri yok',
          exif,
          address: null,
          visual: null,
          ocrTexts: [],
          verifiedPlaces: [],
        };
        setActiveRecord(record);
        pushToHistory(record);
        setStatusText(null);
        return;
      }

      if (mode === 'local_ocr') {
        const record = await runLocalOcrPipeline(selectedFile, exif);
        setActiveRecord(record);
        pushToHistory(record);
        setStatusText(null);
        return;
      }

      // Full auto Sherlock mode: high-res visual + full background OCR + Photon/OSM verification
      const record = await runVisualLocate(selectedFile, exif, activeRecord?.ocrTexts ?? []);
      setActiveRecord(record);
      pushToHistory(record);
      setStatusText(null);
    } catch (err) {
      setStatusText(null);
      setErrorText(
        err instanceof Error
          ? err.message
          : 'Fotoğraf analiz edilirken beklenmeyen bir hata oluştu.',
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleSearchWord = async (query: string) => {
    const cleaned = query.trim();
    if (cleaned.length < 2) return;

    setIsSearchingWord(true);
    setErrorText(null);
    try {
      const places = await searchPlacesSmart(cleaned, cityHint, countryHint);
      if (places.length === 0) {
        setErrorText(`"${cleaned}" için haritada eşleşen yer bulunamadı. Şehir veya ülke eklemeyi deneyin.`);
        return;
      }

      const nextTargets: MapTarget[] = places.map((place, idx) => ({
        label: place.name,
        subtitle: place.displayName || [place.city, place.country].filter(Boolean).join(', '),
        latitude: place.latitude,
        longitude: place.longitude,
        radiusMeters: place.radiusMeters,
        isPrimary: idx === 0,
        isExif: false,
      }));

      setExtraSearchTargets(nextTargets);
      setActiveTargetIndex(0);
    } catch {
      setErrorText('Harita araması şu anda yapılamadı.');
    } finally {
      setIsSearchingWord(false);
    }
  };

  const handleQuickPlaceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (quickPlaceQuery.trim().length >= 2) {
      handleSearchWord(quickPlaceQuery);
    }
  };

  const handleOpenHistoryRecord = (record: AnalysisRecord) => {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrl);
    }
    setSelectedFile(null);
    setPreviewUrl(record.thumbnailDataUrl || null);
    setCountryHint(record.countryHint || '');
    setCityHint(record.cityHint || '');
    setExtraHint(record.extraHint || '');
    setActiveRecord(record);
    setExtraSearchTargets([]);
    setActiveTargetIndex(0);
    setErrorText(null);
    setStatusText(null);
    setActiveTab('analyze');
  };

  const handleDeleteHistoryRecord = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
    if (activeRecord?.id === id) {
      setActiveRecord(null);
    }
  };

  const applyPreset = (country: string, city: string) => {
    setCountryHint(country);
    setCityHint(city);
  };

  const modeLabel: Record<AnalysisMode, string> = {
    auto: 'Otomatik',
    local_ocr: "API'siz OCR",
    exif_only: 'Sadece GPS',
  };

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-slate-50 text-slate-900">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
        className="sr-only"
        onChange={handleFileInputChange}
      />

      {/* Top Navigation Bar — strict 3-zone contract */}
      <header className="h-14 shrink-0 flex items-center justify-between gap-8 px-4 sm:px-6 bg-white border-b border-slate-200 z-20">
        <button
          type="button"
          onClick={() => setActiveTab('analyze')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Konum İzci
        </button>

        <nav className="flex items-center gap-6 text-sm font-medium h-full">
          <button
            type="button"
            onClick={() => setActiveTab('analyze')}
            className={`relative h-full inline-flex items-center whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeTab === 'analyze'
                ? 'text-slate-900'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            Analiz
            {activeTab === 'analyze' && (
              <span className="absolute bottom-0 inset-x-0 h-0.5 bg-blue-600" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`relative h-full inline-flex items-center whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeTab === 'history'
                ? 'text-slate-900'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            Geçmiş
            {activeTab === 'history' && (
              <span className="absolute bottom-0 inset-x-0 h-0.5 bg-blue-600" />
            )}
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleOpenPicker}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Fotoğraf Yükle
          </button>
        </div>
      </header>

      {/* Main Split Workbench */}
      <main className="flex-1 flex flex-col lg:flex-row min-h-0">
        {/* Left Control & Analysis Column */}
        <aside className="w-full lg:w-[424px] xl:w-[448px] shrink-0 bg-white lg:border-r border-b lg:border-b-0 border-slate-200 lg:overflow-y-auto px-4 sm:px-6 py-5">
          {activeTab === 'history' ? (
            <HistoryView
              items={history}
              activeId={activeRecord?.id ?? null}
              onOpenRecord={handleOpenHistoryRecord}
              onDeleteRecord={handleDeleteHistoryRecord}
              onClearAll={() => setHistory([])}
            />
          ) : (
            <div className="space-y-5">
              {/* Upload / Preview Zone */}
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`relative rounded-xl border transition-colors ${
                  isDragging
                    ? 'border-blue-500 bg-blue-50/70'
                    : previewUrl
                      ? 'border-slate-200 bg-slate-50 overflow-hidden'
                      : 'border-dashed border-slate-300 bg-slate-50/60 hover:border-slate-400'
                }`}
              >
                {previewUrl ? (
                  <div className="relative">
                    <div className="aspect-[16/10] w-full bg-slate-100 overflow-hidden">
                      <img
                        src={previewUrl}
                        alt={selectedFile?.name || activeRecord?.fileName || 'Yüklenen fotoğraf'}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white border-t border-slate-200">
                      <div className="min-w-0 text-xs text-slate-600 truncate">
                        <span className="font-medium text-slate-800">
                          {selectedFile?.name || activeRecord?.fileName}
                        </span>
                        {selectedFile && (
                          <span className="ml-1.5 font-mono text-slate-500 tabular-nums">
                            {formatFileSize(selectedFile.size)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={handleOpenPicker}
                          className="text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap cursor-pointer"
                        >
                          Değiştir
                        </button>
                        <button
                          type="button"
                          onClick={handleClearPhoto}
                          className="p-1 text-slate-400 hover:text-slate-700 rounded transition-colors cursor-pointer"
                          title="Fotoğrafı kaldır"
                          aria-label="Fotoğrafı kaldır"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenPicker}
                    className="w-full px-5 py-7 flex flex-col items-center text-center cursor-pointer"
                  >
                    <Upload className="w-6 h-6 text-slate-500 mb-2" aria-hidden="true" />
                    <span className="text-sm font-medium text-slate-900">
                      Fotoğraf seçin veya buraya bırakın
                    </span>
                    <span className="text-xs text-slate-500 mt-1">
                      JPEG, PNG, WebP veya HEIC galeri fotoğrafı
                    </span>
                  </button>
                )}
              </div>

              {/* Optional Region Hints */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-600">
                    Bölge ipucu (isteğe bağlı)
                  </span>
                  <div className="flex items-center gap-2.5 text-xs">
                    <button
                      type="button"
                      onClick={() => applyPreset('Azerbaycan', 'Bakü')}
                      className="text-slate-500 hover:text-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Bakü
                    </button>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => applyPreset('Türkiye', 'İstanbul')}
                      className="text-slate-500 hover:text-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      İstanbul
                    </button>
                    {(countryHint || cityHint || extraHint) && (
                      <>
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => {
                            setCountryHint('');
                            setCityHint('');
                            setExtraHint('');
                          }}
                          className="text-slate-500 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Temizle
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-600">Ülke</span>
                    <input
                      type="text"
                      value={countryHint}
                      onChange={(e) => setCountryHint(e.target.value)}
                      placeholder="Örn. Azerbaycan"
                      maxLength={120}
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-600">Şehir / Bölge</span>
                    <input
                      type="text"
                      value={cityHint}
                      onChange={(e) => setCityHint(e.target.value)}
                      placeholder="Örn. Bakü"
                      maxLength={120}
                      className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs text-slate-600">Arka planda gördüğünüz yazı / not</span>
                  <input
                    type="text"
                    value={extraHint}
                    onChange={(e) => setExtraHint(e.target.value)}
                    placeholder="Örn. Bayrak Meydanı, Deniz Mall, bulvar..."
                    maxLength={300}
                    className="w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                  />
                </label>

                {/* 3-way Analysis Mode Segmented Control */}
                <div className="space-y-1.5">
                  <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                    {(['auto', 'local_ocr', 'exif_only'] as AnalysisMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setAnalysisMode(mode)}
                        className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          analysisMode === mode
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {modeLabel[mode]}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    {analysisMode === 'auto' &&
                      'Önce GPS okur; yoksa tüm arka plan yazılarını ve görsel ipuçlarını tarayıp ücretsiz haritada doğrular.'}
                    {analysisMode === 'local_ocr' &&
                      "API anahtarı gerekmez: tarayıcıda Tesseract.js ile yazıları okur ve ücretsiz OpenStreetMap'te arar."}
                    {analysisMode === 'exif_only' &&
                      'Yalnızca fotoğrafın içindeki gömülü GPS/EXIF verisini okur.'}
                  </p>
                </div>
              </div>

              {/* Primary CTA */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => handleAnalyze()}
                  disabled={!selectedFile || isBusy}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  {isBusy ? (
                    <>
                      <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin shrink-0" />
                      <span className="truncate">{statusText || 'Konum aranıyor…'}</span>
                    </>
                  ) : (
                    <>
                      <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Konumu Bul</span>
                    </>
                  )}
                </button>

                {errorText && (
                  <div className="flex items-start gap-2 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2.5 text-xs text-rose-800">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-relaxed">{errorText}</span>
                  </div>
                )}
              </div>

              {/* Result or Quick Direct Free Place Search */}
              {activeRecord ? (
                <ResultPanel
                  record={activeRecord}
                  mapTargets={mapTargets}
                  activeTargetIndex={activeTargetIndex}
                  onSelectTarget={setActiveTargetIndex}
                  onRetryVisual={() => handleAnalyze('auto')}
                  onRunLocalOcr={() => handleAnalyze('local_ocr')}
                  onSearchWord={handleSearchWord}
                  isBusy={isBusy}
                  isSearchingWord={isSearchingWord}
                />
              ) : (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <form onSubmit={handleQuickPlaceSubmit} className="space-y-1.5">
                    <span className="text-xs font-medium text-slate-700">
                      Fotoğraftaki tabelayı doğrudan haritada dene (API&apos;siz)
                    </span>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={quickPlaceQuery}
                        onChange={(e) => setQuickPlaceQuery(e.target.value)}
                        placeholder="Örn. Bayrak Meydanı, Deniz Meydanı…"
                        maxLength={140}
                        className="flex-1 min-w-0 h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
                      />
                      <button
                        type="submit"
                        disabled={quickPlaceQuery.trim().length < 2 || isSearchingWord}
                        className="px-3 h-9 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {isSearchingWord ? 'Aranıyor…' : 'Ara'}
                      </button>
                    </div>
                  </form>

                  <p className="text-xs text-slate-500 leading-relaxed">
                    <strong>Otomatik</strong> mod arka plandaki tüm kelimeleri okuyup <strong>OpenStreetMap / Photon</strong> ile koordinat doğrular. <strong>API&apos;siz OCR</strong> modu ise tamamen tarayıcında (GitHub Pages&apos;e birebir uygun) çalışır.
                  </p>
                </div>
              )}
            </div>
          )}
        </aside>

        {/* Right Interactive Map Stage */}
        <section className="flex-1 w-full h-[460px] sm:h-[520px] lg:h-full relative shrink-0 lg:shrink" aria-label="Konum haritası">
          <LocationMap
            targets={mapTargets}
            activeIndex={activeTargetIndex}
            onSelectTarget={setActiveTargetIndex}
            hasActivePhoto={Boolean(previewUrl)}
            isLoading={isBusy || isSearchingWord}
          />
        </section>
      </main>
    </div>
  );
}
