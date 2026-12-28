import { loadImageElement, readFileAsDataUrl } from './image';

/**
 * GeoCLIP (open AI model, runs fully in the browser with transformers.js and
 * ONNX Runtime Web). No API key and no server are needed.
 *
 * The image encoder (~200 MB) comes from the public Hugging Face repository
 * and is cached by the browser after the first download. The location encoder
 * is precomputed for the 100 000-point GPS gallery and shipped as an 8-bit
 * file (public/geoclip-gallery-int8.bin, ~52 MB), so the scan takes well under
 * a second instead of a minute on CPU.
 */

export interface GeoClipPrediction {
  latitude: number;
  longitude: number;
  /** Sum of probabilities around this point (0..1). */
  probability: number;
}

export interface GeoClipResult {
  predictions: GeoClipPrediction[];
  gallerySize: number;
}

const MODEL_ID = 'Xenova/geoclip-large-patch14';
const PROCESSOR_ID = 'openai/clip-vit-large-patch14';
const GALLERY_URL =
  'https://huggingface.co/Xenova/geoclip-large-patch14/resolve/main/gps_gallery/coordinates_100K.json';
const GALLERY_BIN_FILE = 'geoclip-gallery-int8.bin';
const DIMS = 512;
const LOGIT_SCALE = Math.exp(3.681034803390503);
const CLUSTER_RADIUS_KM = 150;
const MIN_DISTANCE_KM = 250;
const MAX_PREDICTIONS = 5;

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyModel = (inputs: Record<string, any>) => Promise<Record<string, any>>;

interface TransformersModule {
  AutoModel: any;
  AutoProcessor: any;
  RawImage: any;
  env: any;
}

interface GalleryEmbeddings {
  /** 100 000 rows × 512 signed 8-bit values. */
  quantized: Int8Array;
  /** Per-row scale, so cosine = dot(image, row) * scale[row]. */
  scales: Float32Array;
}

type ProgressCallback = (label: string) => void;

let libPromise: Promise<TransformersModule> | null = null;
let visionPromise: Promise<AnyModel> | null = null;
let processorPromise: Promise<AnyModel> | null = null;
let galleryPromise: Promise<Array<[number, number]>> | null = null;
let embeddingsPromise: Promise<GalleryEmbeddings> | null = null;

async function getLib(): Promise<TransformersModule> {
  if (!libPromise) {
    libPromise = import('@huggingface/transformers')
      .then((mod: any) => {
        mod.env.allowLocalModels = false;
        mod.env.useBrowserCache = true;
        return mod as TransformersModule;
      })
      .catch((error) => {
        libPromise = null;
        throw error;
      });
  }
  return libPromise;
}

function makeProgressHandler(label: string, onProgress: ProgressCallback) {
  let lastPercent = -1;
  return (event: any) => {
    if (event?.status === 'progress' && event.total) {
      const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress(`${label} (%${percent})…`);
      }
    } else if (event?.status === 'ready') {
      onProgress(`${label.replace('…', '')} — hazırdır…`);
    }
  };
}

async function loadVisionModel(lib: TransformersModule, onProgress: ProgressCallback): Promise<AnyModel> {
  const handler = makeProgressHandler('GeoCLIP şəkil modeli yüklənir', onProgress);
  try {
    return await lib.AutoModel.from_pretrained(MODEL_ID, {
      model_file_name: 'vision_model',
      dtype: 'q4',
      device: 'wasm',
      progress_callback: handler,
    });
  } catch {
    // Some browsers reject 4-bit weights; the 8-bit copy is a safe fallback.
    return await lib.AutoModel.from_pretrained(MODEL_ID, {
      model_file_name: 'vision_model',
      dtype: 'q8',
      device: 'wasm',
      progress_callback: handler,
    });
  }
}

async function loadGallery(): Promise<Array<[number, number]>> {
  const res = await fetch(GALLERY_URL);
  if (!res.ok) throw new Error('GeoCLIP koordinat siyahısı yüklənmədi.');
  return (await res.json()) as Array<[number, number]>;
}

function galleryEmbeddingsUrl(): string {
  return new URL(GALLERY_BIN_FILE, document.baseURI).toString();
}

async function loadGalleryEmbeddings(onProgress: ProgressCallback): Promise<GalleryEmbeddings> {
  const res = await fetch(galleryEmbeddingsUrl());
  if (!res.ok) throw new Error('GeoCLIP koordinat vektorları yüklənmədi.');
  const total = Number(res.headers.get('content-length')) || 0;
  let buffer: ArrayBuffer;
  if (res.body && total > 0) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastPercent = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      const percent = Math.min(99, Math.round((received / total) * 100));
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress(`GeoCLIP koordinat vektorları yüklənir (%${percent})…`);
      }
    }
    const joined = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    buffer = joined.buffer;
  } else {
    buffer = await res.arrayBuffer();
  }
  // Layout: [rows × 512 int8] followed by [rows float32 scales] (516 bytes per row).
  const rowBytes = DIMS + 4;
  if (buffer.byteLength <= 0 || buffer.byteLength % rowBytes !== 0) {
    throw new Error('GeoCLIP koordinat vektor faylı zədəlidir.');
  }
  const rows = buffer.byteLength / rowBytes;
  const scales = new Float32Array(buffer, rows * DIMS, rows);
  const quantized = new Int8Array(buffer, 0, rows * DIMS);
  return { quantized, scales };
}

async function prepareGeoClipImage(file: File): Promise<string> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);
  const maxDim = 1024;
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(1, Math.round((img.naturalWidth || 1) * ratio));
  const height = Math.max(1, Math.round((img.naturalHeight || 1) * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.9);
}

function approxDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * 111;
  const dLon = (lon2 - lon1) * 111 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function clusterAround(
  lat: number,
  lon: number,
  probabilities: Float32Array,
  gallery: Array<[number, number]>,
  radiusKm: number,
): GeoClipPrediction {
  let weight = 0;
  let latSum = 0;
  let lonSum = 0;
  let probSum = 0;
  for (let i = 0; i < gallery.length; i++) {
    const p = probabilities[i];
    if (p <= 0) continue;
    const [gLat, gLon] = gallery[i];
    if (approxDistanceKm(lat, lon, gLat, gLon) > radiusKm) continue;
    weight += p;
    latSum += p * gLat;
    lonSum += p * gLon;
    probSum += p;
  }
  if (weight <= 0) return { latitude: lat, longitude: lon, probability: 0 };
  return { latitude: latSum / weight, longitude: lonSum / weight, probability: probSum };
}

/**
 * Estimates where a photo was taken. Returns up to five well-separated places,
 * best first. Throws when the model cannot be loaded or run.
 */
export async function runGeoClip(
  file: File,
  options?: { onProgress?: ProgressCallback },
): Promise<GeoClipResult> {
  const onProgress = options?.onProgress ?? (() => {});
  const lib = await getLib();

  if (!processorPromise) {
    const created = lib.AutoProcessor.from_pretrained(PROCESSOR_ID) as Promise<AnyModel>;
    processorPromise = created;
    created.catch(() => {
      if (processorPromise === created) processorPromise = null;
    });
  }
  if (!galleryPromise) {
    const created = loadGallery();
    galleryPromise = created;
    created.catch(() => {
      if (galleryPromise === created) galleryPromise = null;
    });
  }
  if (!embeddingsPromise) {
    const created = loadGalleryEmbeddings(onProgress);
    embeddingsPromise = created;
    created.catch(() => {
      if (embeddingsPromise === created) embeddingsPromise = null;
    });
  }
  const loadVision = async (): Promise<AnyModel> => {
    if (!visionPromise) {
      const created = loadVisionModel(lib, onProgress);
      visionPromise = created;
      created.catch(() => {
        if (visionPromise === created) visionPromise = null;
      });
      return created;
    }
    return visionPromise;
  };

  onProgress('GeoCLIP: şəkil hazırlanır…');
  const [processor, gallery, visionModel, embeddings] = await Promise.all([
    processorPromise,
    galleryPromise,
    loadVision(),
    embeddingsPromise,
  ]);

  const dataUrl = await prepareGeoClipImage(file);
  const image = await lib.RawImage.fromURL(dataUrl);
  const inputs = await processor(image);

  onProgress('GeoCLIP: şəkil təhlil olunur…');
  const visionOut = await visionModel(inputs);
  const imageEmbeds = visionOut?.image_embeds;
  if (!imageEmbeds) throw new Error('GeoCLIP şəkil vektorunu qaytarmadı.');
  const normImage = imageEmbeds.normalize().data as Float32Array;
  if (normImage.length !== DIMS) throw new Error('GeoCLIP şəkil vektoru ölçüsü uyğun deyil.');

  const total = Math.min(gallery.length, embeddings.scales.length);
  if (total === 0) throw new Error('GeoCLIP koordinat siyahısı boşdur.');

  onProgress('GeoCLIP: dünya koordinatları müqayisə olunur…');
  const scores = new Float32Array(total);
  const quantized = embeddings.quantized;
  const scales = embeddings.scales;
  let maxScore = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < total; i++) {
    const base = i * DIMS;
    let dot = 0;
    for (let j = 0; j < DIMS; j++) dot += normImage[j] * quantized[base + j];
    const score = LOGIT_SCALE * dot * scales[i];
    scores[i] = score;
    if (score > maxScore) maxScore = score;
  }

  // Softmax over all gallery points turns scores into probabilities.
  let expSum = 0;
  for (let i = 0; i < total; i++) {
    const e = Math.exp(scores[i] - maxScore);
    scores[i] = e;
    expSum += e;
  }
  if (!Number.isFinite(expSum) || expSum <= 0) throw new Error('GeoCLIP nəticə hesablanmadı.');
  for (let i = 0; i < total; i++) scores[i] /= expSum;

  const order = Array.from({ length: total }, (_, i) => i)
    .sort((a, b) => scores[b] - scores[a])
    .slice(0, 400);

  const predictions: GeoClipPrediction[] = [];
  for (const idx of order) {
    const [lat, lon] = gallery[idx];
    if (Math.abs(lat) > 85) continue;
    if (
      predictions.some(
        (p) => approxDistanceKm(p.latitude, p.longitude, lat, lon) < MIN_DISTANCE_KM,
      )
    ) {
      continue;
    }
    predictions.push(clusterAround(lat, lon, scores, gallery, CLUSTER_RADIUS_KM));
    if (predictions.length >= MAX_PREDICTIONS) break;
  }

  predictions.sort((a, b) => b.probability - a.probability);
  return { predictions, gallerySize: total };
}
