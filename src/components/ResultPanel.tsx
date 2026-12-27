import { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  MapPin,
  RefreshCw,
  AlertCircle,
  Camera,
  Eye,
  Search,
  Type,
} from 'lucide-react';
import type { AnalysisRecord, MapTarget } from '../types';
import {
  buildExternalLinks,
  formatCoords,
  formatFileSize,
  formatRadius,
  formatRawCoords,
} from '../utils/image';

interface ResultPanelProps {
  record: AnalysisRecord;
  mapTargets: MapTarget[];
  activeTargetIndex: number;
  onSelectTarget: (index: number) => void;
  onRetryVisual: () => void;
  onRunLocalOcr: () => void;
  onSearchWord: (query: string) => void;
  isBusy: boolean;
  isSearchingWord: boolean;
}

export function ResultPanel({
  record,
  mapTargets,
  activeTargetIndex,
  onSelectTarget,
  onRetryVisual,
  onRunLocalOcr,
  onSearchWord,
  isBusy,
  isSearchingWord,
}: ResultPanelProps) {
  const [copied, setCopied] = useState(false);
  const [customQuery, setCustomQuery] = useState('');

  const safeIndex =
    mapTargets.length > 0 ? Math.min(Math.max(0, activeTargetIndex), mapTargets.length - 1) : 0;
  const activeTarget = mapTargets.length > 0 ? mapTargets[safeIndex] : null;
  const isShowingAlternative = Boolean(activeTarget && !activeTarget.isPrimary);

  const displayLat = activeTarget ? activeTarget.latitude : record.latitude;
  const displayLon = activeTarget ? activeTarget.longitude : record.longitude;
  const displayRadius = activeTarget ? activeTarget.radiusMeters : record.radiusMeters;
  const displayTitle = activeTarget ? activeTarget.label : record.title;
  const displaySubtitle = activeTarget ? activeTarget.subtitle || '' : record.subtitle;

  const detectedWords = Array.from(
    new Set([
      ...(record.visual?.detectedTexts ?? []),
      ...(record.ocrTexts ?? []),
    ]),
  ).slice(0, 20);

  const externalLinks =
    displayLat !== null && displayLon !== null
      ? buildExternalLinks(displayLat, displayLon, record.visual?.searchQuery || displayTitle)
      : null;

  const handleCopy = async () => {
    if (displayLat === null || displayLon === null) return;
    try {
      await navigator.clipboard.writeText(formatRawCoords(displayLat, displayLon));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (customQuery.trim().length >= 2) {
      onSearchWord(customQuery.trim());
    }
  };

  const confidenceColor =
    record.method === 'exif'
      ? 'text-emerald-700'
      : record.confidence === 'high'
        ? 'text-emerald-700'
        : record.confidence === 'medium'
          ? 'text-amber-700'
          : 'text-slate-600';

  const methodText =
    record.method === 'exif'
      ? 'EXIF GPS verisi'
      : record.method === 'ocr_map'
        ? "API'siz OCR + Harita"
        : 'Görsel AI + Harita';

  const exifRows: Array<{ label: string; value: string }> = [
    {
      label: 'Dosya',
      value: `${record.exif.fileName} (${formatFileSize(record.exif.fileSizeBytes)})`,
    },
  ];
  if (record.exif.dateTime) {
    exifRows.push({ label: 'Çekim tarihi', value: record.exif.dateTime });
  }
  const cameraLabel = [record.exif.cameraMake, record.exif.cameraModel].filter(Boolean).join(' ');
  if (cameraLabel) {
    exifRows.push({ label: 'Cihaz / Kamera', value: cameraLabel });
  }
  if (record.exif.altitude !== null) {
    exifRows.push({ label: 'Yükseklik', value: `${record.exif.altitude} m` });
  }
  if (record.exif.heading !== null) {
    exifRows.push({ label: 'Bakış yönü', value: `${record.exif.heading}°` });
  }
  const exposureParts = [
    record.exif.focalLength,
    record.exif.fNumber,
    record.exif.exposureTime,
    record.exif.iso ? `ISO ${record.exif.iso}` : null,
  ].filter(Boolean);
  if (exposureParts.length > 0) {
    exifRows.push({ label: 'Lens / Pozlama', value: exposureParts.join(' · ') });
  }
  if (record.exif.width && record.exif.height) {
    exifRows.push({ label: 'Çözünürlük', value: `${record.exif.width} × ${record.exif.height} px` });
  }
  if (record.exif.software) {
    exifRows.push({ label: 'Yazılım', value: record.exif.software });
  }

  return (
    <div className="divide-y divide-slate-200 border-t border-slate-200">
      {/* Primary Location Summary */}
      <section className="py-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span className="font-medium text-slate-700">{methodText}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${confidenceColor}`}>{record.confidenceLabel}</span>
            </div>
            <h2 className="text-lg font-semibold text-slate-900 mt-1 leading-snug">
              {displayTitle || 'Konum tespit edilemedi'}
            </h2>
            {displaySubtitle && (
              <p className="text-sm text-slate-600 mt-0.5">{displaySubtitle}</p>
            )}
          </div>

          {isShowingAlternative && mapTargets[0]?.isPrimary && (
            <button
              type="button"
              onClick={() => onSelectTarget(0)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer pt-0.5"
            >
              Ana sonuca dön
            </button>
          )}
        </div>

        {displayLat !== null && displayLon !== null ? (
          <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5">
            <div className="min-w-0">
              <div className="font-mono text-xs font-medium text-slate-900 tabular-nums truncate">
                {formatRawCoords(displayLat, displayLon)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {formatCoords(displayLat, displayLon)} · {formatRadius(displayRadius)}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  <span>Kopyalandı</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Kopyala</span>
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 text-xs text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Net koordinat otomatik çıkmadı. Aşağıdaki okunan kelimelerden birine tıklayın veya arka plandaki tabelayı doğrudan aratın.
            </span>
          </div>
        )}

        {record.address?.displayName && !isShowingAlternative && (
          <p className="text-xs text-slate-600 leading-relaxed">
            {record.address.displayName}
          </p>
        )}

        {record.visual?.summary && !isShowingAlternative && (
          <p className="text-sm text-slate-700 leading-relaxed">{record.visual.summary}</p>
        )}

        {record.visual?.honestNote && !isShowingAlternative && (
          <p className="text-xs text-slate-500 leading-relaxed">{record.visual.honestNote}</p>
        )}

        {externalLinks && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs font-medium">
            <a
              href={externalLinks.googleMaps}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-900 whitespace-nowrap"
            >
              <span>Google Maps</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <a
              href={externalLinks.streetView}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 whitespace-nowrap"
            >
              <span>Street View</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <a
              href={externalLinks.openStreetMap}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 whitespace-nowrap"
            >
              <span>OpenStreetMap</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <a
              href={externalLinks.yandexMaps}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 whitespace-nowrap"
            >
              <span>Yandex</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        )}
      </section>

      {/* Detected Background Words & Instant Free Map Lookup */}
      <section className="py-5 space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
          <Type className="w-3.5 h-3.5" aria-hidden="true" />
          <h3>Arka plandan okunan yazılar ve kelime arama</h3>
        </div>

        {detectedWords.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {detectedWords.map((word, idx) => (
              <button
                key={`${word}-${idx}`}
                type="button"
                disabled={isSearchingWord}
                onClick={() => onSearchWord(word)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                title="Bu kelimeyi haritada ara"
              >
                <span>{word}</span>
                <Search className="w-3 h-3 text-slate-400" aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Bu taramada okunabilir yazı bulunamadı. Fotoğrafta gördüğünüz bir tabelayı aşağıya yazıp ücretsiz haritada arayabilirsiniz.
          </p>
        )}

        <form onSubmit={handleManualSubmit} className="flex gap-2">
          <input
            type="text"
            value={customQuery}
            onChange={(e) => setCustomQuery(e.target.value)}
            placeholder="Örn. Bayrak Meydanı, Deniz Mall..."
            maxLength={140}
            className="flex-1 min-w-0 h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-500"
          />
          <button
            type="submit"
            disabled={customQuery.trim().length < 2 || isSearchingWord}
            className="px-3 h-9 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            {isSearchingWord ? 'Aranıyor…' : 'Ara'}
          </button>
        </form>
      </section>

      {/* Clickable Map Matches / Alternative Pins */}
      {mapTargets.length > 1 && (
        <section className="py-5 space-y-2.5">
          <h3 className="text-xs font-semibold text-slate-500">Harita eşleşmeleri ve alternatifler</h3>
          <div className="divide-y divide-slate-100 border-t border-b border-slate-100">
            {mapTargets.map((target, idx) => {
              const isSelected = idx === safeIndex;
              return (
                <button
                  key={`${target.label}-${idx}`}
                  type="button"
                  onClick={() => onSelectTarget(idx)}
                  className={`w-full text-left py-2.5 px-2 -mx-2 rounded-md transition-colors cursor-pointer ${
                    isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                        <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                          {target.isPrimary ? 'Ana' : `${idx}.`}
                        </span>
                        <span className="truncate">{target.label}</span>
                      </div>
                      {target.subtitle && (
                        <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 pl-7">
                          {target.subtitle}
                        </p>
                      )}
                    </div>
                    <MapPin
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        isSelected ? 'text-blue-700' : 'text-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Visual Clues Detected */}
      {record.visual && record.visual.clues.length > 0 && (
        <section className="py-5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            <h3>Kullanılan görsel ipuçları</h3>
          </div>
          <dl className="divide-y divide-slate-100">
            {record.visual.clues.map((clue, idx) => (
              <div key={`${clue.category}-${idx}`} className="py-2 first:pt-0 last:pb-0">
                <dt className="text-xs font-medium text-slate-500">{clue.category}</dt>
                <dd className="text-sm text-slate-800 mt-0.5">{clue.observation}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {/* EXIF Technical Details */}
      <section className="py-5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Camera className="w-3.5 h-3.5" aria-hidden="true" />
            <h3>Dosya ve kamera bilgileri</h3>
          </div>
          <span className="text-xs text-slate-500">
            {record.exif.hasGps ? 'GPS mevcut' : 'GPS verisi yok'}
          </span>
        </div>

        {!record.exif.hasGps && (
          <p className="text-xs text-slate-600 leading-relaxed">
            Bu dosyada gömülü GPS koordinatı bulunamadı. Telefon kamerası konum izni kapalıysa veya fotoğraf WhatsApp/Telegram&apos;da normal sıkıştırılmış gönderildiyse GPS silinir.
          </p>
        )}

        <dl className="divide-y divide-slate-100 text-xs">
          {exifRows.map((row) => (
            <div key={row.label} className="flex items-start justify-between gap-4 py-1.5">
              <dt className="text-slate-500 shrink-0">{row.label}</dt>
              <dd className="text-slate-800 font-mono text-right break-all">{row.value}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
          <button
            type="button"
            onClick={onRetryVisual}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 disabled:text-slate-400 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Görsel AI ile analiz et</span>
          </button>

          <button
            type="button"
            onClick={onRunLocalOcr}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 disabled:text-slate-400 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <Type className="w-3.5 h-3.5" aria-hidden="true" />
            <span>API&apos;siz OCR ile kelimeleri oku</span>
          </button>
        </div>
      </section>
    </div>
  );
}
