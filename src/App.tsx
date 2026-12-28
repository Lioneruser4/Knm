import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Upload, X, AlertCircle, RotateCcw, ImagePlus } from 'lucide-react';
import type { ExifMetadata } from './types';
import { extractExifMetadata } from './utils/exif';
import { formatFileSize } from './utils/image';
import { detectFaces } from './utils/faceDetect';
import type { FaceDetectionResult, FaceBox } from './utils/faceDetect';

const ACCEPTED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [exifInfo, setExifInfo] = useState<ExifMetadata | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [faceResult, setFaceResult] = useState<FaceDetectionResult | null>(null);
  const [faceProgress, setFaceProgress] = useState('');
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const runAnalysis = async (file: File) => {
    setIsBusy(true);
    setErrorText(null);
    setFaceResult(null);
    setFaceProgress('Piksellər oxunur…');
    try {
      const exif = await extractExifMetadata(file).catch(() => null);
      setExifInfo(exif);
      setFaceProgress('Üz axtarılır — dəri rəngi, forma, göz əlamətləri…');
      const result = await detectFaces(file);
      setFaceResult(result);
      if (result.faceCount === 0) {
        setErrorText('Şəkildə insan üzü tapılmadı. Yaxından çəkilmiş, aydın üz olan şəkil seçin.');
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Şəkil analiz olunarkən xəta baş verdi.');
    } finally {
      setIsBusy(false);
      setFaceProgress('');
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
    setImgSize(null);
    void runAnalysis(file);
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
    if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setLastFile(null);
    setExifInfo(null);
    setErrorText(null);
    setFaceResult(null);
    setFaceProgress('');
    setImgSize(null);
  };

  // overlay scale: face boxes are in original image coords; scale to displayed size
  const renderBoxes = () => {
    if (!faceResult || !imgSize || !previewUrl) return null;
    const img = imgRef.current;
    if (!img) return null;
    const dispW = img.clientWidth;
    const dispH = img.clientHeight;
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!natW || !natH) return null;
    const scale = Math.min(dispW / natW, dispH / natH);
    const offX = (dispW - natW * scale) / 2;
    const offY = (dispH - natH * scale) / 2;
    return faceResult.faces.map((f: FaceBox, idx: number) => (
      <div
        key={idx}
        className="absolute border-2 border-emerald-400 rounded-lg shadow-lg pointer-events-none"
        style={{
          left: `${offX + f.x * scale}px`,
          top: `${offY + f.y * scale}px`,
          width: `${f.width * scale}px`,
          height: `${f.height * scale}px`,
        }}
      >
        <span className="absolute -top-5 left-0 text-[10px] font-bold text-white bg-emerald-600 px-1.5 py-0.5 rounded">
          Üz #{idx + 1} · %{Math.round(f.confidence * 100)}
        </span>
      </div>
    ));
  };

  const exifRows: Array<{ label: string; value: string }> = [];
  if (exifInfo) {
    exifRows.push({ label: 'Fayl', value: `${exifInfo.fileName} (${formatFileSize(exifInfo.fileSizeBytes)})` });
    const camera = [exifInfo.cameraMake, exifInfo.cameraModel].filter(Boolean).join(' ');
    if (camera) exifRows.push({ label: 'Cihaz', value: camera });
    if (exifInfo.lensModel) exifRows.push({ label: 'Obyektiv', value: exifInfo.lensModel });
    if (exifInfo.dateTime) exifRows.push({ label: 'Çəkilmə tarixi', value: exifInfo.dateTime });
    if (exifInfo.width && exifInfo.height) exifRows.push({ label: 'Ölçü', value: `${exifInfo.width} × ${exifInfo.height} px` });
    const exposure = [exifInfo.focalLength, exifInfo.fNumber, exifInfo.exposureTime, exifInfo.iso ? `ISO ${exifInfo.iso}` : null].filter(Boolean).join(' · ');
    if (exposure) exifRows.push({ label: 'Kamera ayarları', value: exposure });
    if (exifInfo.hasGps && exifInfo.latitude !== null && exifInfo.longitude !== null) {
      exifRows.push({ label: 'GPS', value: `${exifInfo.latitude.toFixed(5)}, ${exifInfo.longitude.toFixed(5)}` });
    }
    if (exifInfo.software) exifRows.push({ label: 'Proqram', value: exifInfo.software });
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

      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <button type="button" onClick={handleReset} className="flex items-center gap-2.5 cursor-pointer">
            <span className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-600 to-teal-600 text-white shadow-lg shadow-emerald-500/30">
              <span className="text-lg font-bold" aria-hidden="true">U</span>
            </span>
            <span className="text-left leading-tight">
              <span className="block text-base font-extrabold tracking-tight">Üz Tap</span>
              <span className="block text-[11px] text-slate-500">Şəkli at, üzü tap</span>
            </span>
          </button>
          {previewUrl && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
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
          <section className="pt-6 sm:pt-14">
            <div className="text-center space-y-3 mb-8">
              <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight leading-[1.05]">
                Şəkli at,
                <span className="bg-gradient-to-r from-emerald-600 to-teal-600 bg-clip-text text-transparent">
                  {' '}üzünü tap
                </span>
              </h1>
              <p className="text-sm sm:text-base text-slate-600 max-w-md mx-auto">
                Şəkil seçin və ya buraya atın. Piksel-piksel analiz edib insan üzünü tapacağıq.
                Heç bir API və ya server yoxdur — hamısı brauzerdə işləyir.
              </p>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`group w-full rounded-3xl border-2 border-dashed bg-white px-6 py-14 sm:py-20 flex flex-col items-center text-center transition-all cursor-pointer ${
                isDragging
                  ? 'border-emerald-500 bg-emerald-50 scale-[1.01]'
                  : 'border-slate-300 hover:border-emerald-400 hover:bg-emerald-50/40 hover:shadow-xl hover:shadow-emerald-500/5'
              }`}
            >
              <span className="relative flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-600 text-white shadow-xl shadow-emerald-500/30 mb-5 group-hover:scale-105 transition-transform">
                <Upload className="w-8 h-8" aria-hidden="true" />
              </span>
              <span className="text-lg font-bold text-slate-900">Şəkil seçin və ya buraya atın</span>
              <span className="text-sm text-slate-500 mt-1.5">JPEG, PNG, WebP, GIF və ya HEIC</span>
            </button>
            <p className="text-xs text-slate-400 text-center mt-4 max-w-md mx-auto">
              Üz tapmaq üçün brauzerdə piksel analizi istifadə olunur. API açarı lazım deyil.
            </p>
          </section>
        ) : (
          <>
            <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 overflow-hidden">
              <div className="flex flex-col sm:flex-row">
                <div className="relative sm:w-64 md:w-72 shrink-0 bg-slate-900 aspect-[4/3] sm:aspect-auto sm:min-h-[260px]">
                  <img
                    ref={imgRef}
                    src={previewUrl}
                    alt="Yüklənən şəkil"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-contain"
                    onLoad={(e) => {
                      const t = e.currentTarget;
                      setImgSize({ w: t.clientWidth, h: t.clientHeight });
                    }}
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
                  {!isBusy && renderBoxes()}
                  <div className="absolute top-3 right-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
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

                <div className="flex-1 min-w-0 p-5 sm:p-7 flex flex-col justify-center">
                  {isBusy ? (
                    <div className="space-y-4">
                      <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-600">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 pulse-dot" />
                        Analiz edilir
                      </div>
                      <p className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                        {faceProgress || 'Üz axtarılır…'}
                      </p>
                      <div className="h-1.5 w-full max-w-xs rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full w-full shimmer-bar rounded-full" />
                      </div>
                    </div>
                  ) : errorText && !faceResult?.faceCount ? (
                    <div className="space-y-4">
                      <div className="inline-flex items-center gap-2 text-red-600">
                        <AlertCircle className="w-5 h-5" aria-hidden="true" />
                        <span className="font-semibold">Nəticə yoxdur</span>
                      </div>
                      <p className="text-sm text-slate-700 leading-relaxed">{errorText}</p>
                      {lastFile && (
                        <button
                          type="button"
                          onClick={() => runAnalysis(lastFile)}
                          className="inline-flex items-center gap-2 px-4 h-10 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" aria-hidden="true" />
                          Yenidən cəhd et
                        </button>
                      )}
                    </div>
                  ) : faceResult ? (
                    <div className="space-y-2.5">
                      <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-600">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        Üz tapıldı
                      </div>
                      <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight leading-[1.05]">
                        {faceResult.faceCount} üz
                      </h1>
                      <p className="text-sm sm:text-base text-slate-600">
                        {faceResult.summary}
                      </p>
                      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 text-xs">
                        <div className="rounded-xl bg-slate-50 px-3 py-2">
                          <dt className="text-slate-400">Üz sayı</dt>
                          <dd className="font-semibold text-slate-800">{faceResult.faceCount}</dd>
                        </div>
                        <div className="rounded-xl bg-slate-50 px-3 py-2">
                          <dt className="text-slate-400">Dəri rəngli piksel</dt>
                          <dd className="font-semibold text-slate-800">{faceResult.skinPercent}%</dd>
                        </div>
                        <div className="rounded-xl bg-slate-50 px-3 py-2">
                          <dt className="text-slate-400">Yoxlanan piksel</dt>
                          <dd className="font-semibold text-slate-800">{faceResult.scannedPixels.toLocaleString('az-AZ')}</dd>
                        </div>
                      </dl>
                      {faceResult.faces.length > 0 && (
                        <div className="pt-2 space-y-1.5">
                          {faceResult.faces.map((f, idx) => (
                            <div key={idx} className="flex items-center justify-between text-xs bg-slate-50 rounded-xl px-3 py-2">
                              <span className="font-semibold text-slate-700">Üz #{idx + 1}</span>
                              <span className="text-slate-500">
                                {f.width}×{f.height}px · etibarlılıq %{Math.round(f.confidence * 100)} · dəri {f.skinPercent}% · göz {f.hasEyes ? 'var' : 'yox'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>

            {/* Pixel scan summary */}
            {faceResult && (
              <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">Piksel analizi:</span>
                <span>{faceResult.scannedPixels.toLocaleString('az-AZ')} piksel yoxlandı</span>
                <span>Dəri rəngli {faceResult.skinPercent}%</span>
                <span>Tapılan üz {faceResult.faceCount}</span>
              </section>
            )}

            {/* Device / file metadata (EXIF) */}
            {exifInfo && !isBusy && exifRows.length > 0 && (
              <section className="rounded-3xl bg-white border border-slate-200 shadow-xl shadow-slate-900/5 p-5 sm:p-6 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">Cihaz və fayl məlumatı</h2>
                  <span className={`text-xs font-semibold ${exifInfo.hasGps ? 'text-emerald-600' : 'text-slate-400'}`}>
                    {exifInfo.hasGps ? 'GPS mövcuddur' : 'GPS yoxdur'}
                  </span>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-xs">
                  {exifRows.map((row) => (
                    <div key={row.label} className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-100">
                      <dt className="text-slate-500 shrink-0">{row.label}</dt>
                      <dd className="text-slate-800 font-mono text-right break-all">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
