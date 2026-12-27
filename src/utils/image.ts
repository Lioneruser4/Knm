export interface EncodedImagePayload {
  base64: string;
  mimeType: string;
  thumbnailDataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('Görsel tarayıcıda açılamadı. HEIC yerine JPEG, PNG veya WebP deneyin.'));
    img.src = src;
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Dosya okunamadı.'));
      }
    };
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.readAsDataURL(file);
  });
}

function renderToJpegDataUrl(
  img: HTMLImageElement,
  maxDimension: number,
  quality: number,
): string {
  const ratio = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const targetWidth = Math.max(1, Math.round((img.naturalWidth || 1) * ratio));
  const targetHeight = Math.max(1, Math.round((img.naturalHeight || 1) * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Görsel işleme belleği oluşturulamadı.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function prepareImageForAnalysis(file: File): Promise<EncodedImagePayload> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);

  // 1280px @ 0.82 keeps architecture/signage detail sharp while uploading fast
  const analysisDataUrl = renderToJpegDataUrl(img, 1280, 0.82);
  const thumbnailDataUrl = renderToJpegDataUrl(img, 260, 0.78);
  const base64 = analysisDataUrl.replace(/^data:image\/jpeg;base64,/, '');

  return {
    base64,
    mimeType: 'image/jpeg',
    thumbnailDataUrl,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
  };
}

export async function prepareOcrCanvasDataUrls(file: File): Promise<string[]> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);
  const maxDim = 2400;
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const targetWidth = Math.max(1, Math.round((img.naturalWidth || 1) * ratio));
  const targetHeight = Math.max(1, Math.round((img.naturalHeight || 1) * ratio));

  const makeCanvas = () => {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    return { canvas, ctx };
  };

  const base = makeCanvas();
  if (!base) return [dataUrl];

  // Pass 1: lifted contrast + grayscale helps Tesseract read faint background signs
  base.ctx.filter = 'contrast(1.4) saturate(0.15) grayscale(0.35)';
  base.ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
  const urls = [base.canvas.toDataURL('image/png')];

  // Pass 2: thresholded black/white copy for large low-contrast lettering
  try {
    const bin = makeCanvas();
    if (bin) {
      bin.ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      const imgData = bin.ctx.getImageData(0, 0, targetWidth, targetHeight);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const v = gray > 135 ? 255 : 0;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
      bin.ctx.putImageData(imgData, 0, 0);
      urls.push(bin.canvas.toDataURL('image/png'));
    }
  } catch {
    // Keep the first pass only
  }

  return urls;
}

// Overlapping bands and halves give Tesseract a second chance at small or
// half-hidden background lettering in corners and along the top/bottom edges.
export async function prepareOcrTileDataUrls(file: File): Promise<string[]> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);
  const maxDim = 1800;
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * ratio));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * ratio));

  const boxes: Array<[number, number, number, number]> = [
    [0, 0, w, Math.round(h * 0.45)],
    [0, Math.round(h * 0.2), w, Math.round(h * 0.45)],
    [0, Math.round(h * 0.55), w, Math.round(h * 0.45)],
    [0, 0, Math.round(w * 0.6), h],
    [Math.round(w * 0.4), 0, Math.round(w * 0.6), h],
  ];

  const urls: string[] = [];
  for (const [sx, sy, sw, sh] of boxes) {
    if (sw < 32 || sh < 32) continue;
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.filter = 'contrast(1.5) saturate(0.1) grayscale(0.4)';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    urls.push(canvas.toDataURL('image/png'));
  }
  return urls;
}

export async function prepareOcrCanvasDataUrl(file: File): Promise<string> {
  const urls = await prepareOcrCanvasDataUrls(file);
  return urls[0];
}

export function formatCoords(lat: number, lon: number): string {
  const latDir = lat >= 0 ? 'K' : 'G';
  const lonDir = lon >= 0 ? 'D' : 'B';
  return `${Math.abs(lat).toFixed(5)}° ${latDir}, ${Math.abs(lon).toFixed(5)}° ${lonDir}`;
}

export function formatRawCoords(lat: number, lon: number): string {
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}

export function formatRadius(meters: number): string {
  if (meters < 1000) {
    return `±${Math.round(meters)} m`;
  }
  const km = meters / 1000;
  if (km < 10) {
    return `±${km.toFixed(1).replace('.', ',')} km`;
  }
  return `±${Math.round(km)} km`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

export function buildExternalLinks(lat: number, lon: number, searchQuery?: string) {
  const safeLat = lat.toFixed(6);
  const safeLon = lon.toFixed(6);
  const queryPart = encodeURIComponent(searchQuery || `${safeLat},${safeLon}`);

  return {
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${safeLat},${safeLon}`,
    streetView: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${safeLat},${safeLon}`,
    openStreetMap: `https://www.openstreetmap.org/?mlat=${safeLat}&mlon=${safeLon}#map=16/${safeLat}/${safeLon}`,
    yandexMaps: `https://yandex.com/maps/?pt=${safeLon},${safeLat}&z=16&l=map`,
    googleSearch: `https://www.google.com/search?q=${queryPart}`,
  };
}
