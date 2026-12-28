import { loadImageElement, readFileAsDataUrl } from './image';

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  skinPercent: number;
  hasEyes: boolean;
}

export interface FaceDetectionResult {
  faces: FaceBox[];
  faceCount: number;
  scannedPixels: number;
  skinPercent: number;
  summary: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function isSkin(r: number, g: number, b: number): boolean {
  // Robust skin-tone test covering a range of ethnicities and lighting.
  if (r < 40 || g < 20 || b < 10) return false;
  const maxc = Math.max(r, g, b);
  const minc = Math.min(r, g, b);
  if (maxc - minc < 8) return false; // too gray
  // RGB rule of thumb
  if (r > g && r > b && r - g > 8 && r - b > 15) {
    // additional luminance guard
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 35 || lum > 245) return false;
    return true;
  }
  // YCbCr-ish fallback for darker skin
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  if (y > 40 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) return true;
  return false;
}

export async function detectFaces(file: File): Promise<FaceDetectionResult> {
  // Try native FaceDetector API first (Chromium) — more accurate.
  try {
    const NativeFD = (window as any).FaceDetector;
    if (NativeFD) {
      const dataUrl = await readFileAsDataUrl(file);
      const img = await loadImageElement(dataUrl);
      const det = new NativeFD({ fastMode: true, maxDetectedFaces: 20 });
      const faces = await det.detect(img);
      const boxes: FaceBox[] = faces.map((f: any) => ({
        x: f.boundingBox.x,
        y: f.boundingBox.y,
        width: f.boundingBox.width,
        height: f.boundingBox.height,
        confidence: typeof f.confidence === 'number' ? f.confidence : 0.9,
        skinPercent: 0,
        hasEyes: true,
      }));
      if (boxes.length > 0) {
        const total = img.naturalWidth * img.naturalHeight;
        return {
          faces: boxes,
          faceCount: boxes.length,
          scannedPixels: total,
          skinPercent: 0,
          summary: `Native FaceDetector: ${boxes.length} üz tapıldı.`,
        };
      }
    }
  } catch {
    // fall through to heuristic
  }

  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);

  const maxSide = 480;
  const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(8, Math.round((img.naturalWidth || 1) * ratio));
  const height = Math.max(8, Math.round((img.naturalHeight || 1) * ratio));
  const sx = (img.naturalWidth || 1) / width;
  const sy = (img.naturalHeight || 1) / height;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Kətan yaradılmadı.');
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const total = width * height;

  // Skin mask
  const skin = new Uint8Array(total);
  let skinCount = 0;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (isSkin(data[i], data[i + 1], data[i + 2])) {
      skin[p] = 1;
      skinCount++;
    }
  }

  // Connected components (4-neighbor) of skin pixels
  const label = new Int32Array(total);
  label.fill(-1);
  const comps: { pixels: number[]; minX: number; minY: number; maxX: number; maxY: number }[] = [];
  for (let p = 0; p < total; p++) {
    if (!skin[p] || label[p] !== -1) continue;
    const comp = { pixels: [] as number[], minX: p % width, minY: Math.floor(p / width), maxX: p % width, maxY: Math.floor(p / width) };
    const stack = [p];
    label[p] = comps.length;
    while (stack.length) {
      const cur = stack.pop()!;
      comp.pixels.push(cur);
      const cx = cur % width;
      const cy = Math.floor(cur / width);
      comp.minX = Math.min(comp.minX, cx);
      comp.minY = Math.min(comp.minY, cy);
      comp.maxX = Math.max(comp.maxX, cx);
      comp.maxY = Math.max(comp.maxY, cy);
      const nbrs = [cur - 1, cur + 1, cur - width, cur + width];
      for (const n of nbrs) {
        if (n < 0 || n >= total) continue;
        if (Math.abs((n % width) - cx) > 1) continue; // wrap guard
        if (!skin[n] || label[n] !== -1) continue;
        label[n] = comps.length;
        stack.push(n);
      }
    }
    comps.push(comp);
  }

  // Filter components: size, aspect ratio, eye presence
  const minArea = Math.max(400, total * 0.005);
  const candidates: FaceBox[] = [];
  for (const c of comps) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    const area = c.pixels.length;
    if (area < minArea) continue;
    const aspect = w / h;
    if (aspect < 0.55 || aspect > 1.35) continue;
    // face should be roughly upper portion not too wide
    if (w < 20 || h < 24) continue;

    // eye check: in upper 45% of bbox, look for two darker clusters
    const eyeTop = c.minY;
    const eyeBottom = c.minY + Math.round(h * 0.45);
    const eyeLeft = c.minX;
    const eyeRight = c.maxX;
    // split into left/right halves, find darkest point in each
    let leftMin = 255, rightMin = 255;
    let leftCount = 0, rightCount = 0;
    const midX = (eyeLeft + eyeRight) / 2;
    for (let y = eyeTop; y <= eyeBottom; y++) {
      for (let x = eyeLeft; x <= eyeRight; x++) {
        const p = y * width + x;
        const i = p * 4;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (x < midX) {
          if (lum < leftMin) leftMin = lum;
          leftCount++;
        } else {
          if (lum < rightMin) rightMin = lum;
          rightCount++;
        }
      }
    }
    const hasEyes = leftMin < 90 && rightMin < 90 && Math.abs(leftMin - rightMin) < 60;

    const skinPercent = (area / (w * h)) * 100;
    const confidence = clamp(0.4 + (hasEyes ? 0.35 : 0) + Math.min(0.25, area / (total * 0.1)), 0.4, 0.98);

    candidates.push({
      x: Math.round(c.minX * sx),
      y: Math.round(c.minY * sy),
      width: Math.round(w * sx),
      height: Math.round(h * sy),
      confidence: Math.round(confidence * 100) / 100,
      skinPercent: Math.round(skinPercent),
      hasEyes,
    });
  }

  // NMS: remove overlapping boxes
  const iou = (a: FaceBox, b: FaceBox) => {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const ua = a.width * a.height + b.width * b.height - inter;
    return ua > 0 ? inter / ua : 0;
  };
  const sorted = [...candidates].sort((a, b) => b.confidence - a.confidence);
  const kept: FaceBox[] = [];
  for (const c of sorted) {
    if (kept.every((k) => iou(k, c) < 0.35)) kept.push(c);
  }

  // Only keep those with eyes (stronger signal) OR large skin region; drop weak ones
  const final = kept.filter((f) => f.hasEyes || f.skinPercent >= 55);

  const skinPercentTotal = Math.round((skinCount / total) * 100);
  return {
    faces: final,
    faceCount: final.length,
    scannedPixels: total,
    skinPercent: skinPercentTotal,
    summary:
      final.length > 0
        ? `${final.length} üz tapıldı (piksel analizi, ${total.toLocaleString('az-AZ')} piksel).`
        : `Üz tapılmadı (dəri rəngli bölgə yoxdur).`,
  };
}
