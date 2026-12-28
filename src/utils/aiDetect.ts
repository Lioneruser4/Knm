import * as ort from 'onnxruntime-web';
import type { AiDetectionResult, ExifMetadata } from '../types';

/**
 * AI photo check. Two open models look at the pixels (so it still works after
 * EXIF is stripped or the image is re-downloaded and compressed), plus a fast
 * metadata scan that catches original AI files:
 *
 *  1. Tamarillo AI Image Forensics Guard Tiny (ViT, q8, ~24 MB) - trained for
 *     social-media recompression; runs with transformers.js.
 *  2. Deckard618 PE Tiny (Perception Encoder, ~12.5 MB) - trained on recent
 *     generators (GPT-Image, Nano Banana, Imagen 4, FLUX); runs with ORT Web.
 *
 * No API key and no server: models download once from Hugging Face and stay in
 * the browser cache.
 */

type ProgressCallback = (label: string) => void;

interface RunOptions {
  exif?: ExifMetadata | null;
  onProgress?: ProgressCallback;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface TransformersModule {
  AutoModelForImageClassification: any;
  AutoProcessor: any;
  RawImage: any;
  env: any;
}

const TAMARILLO_ID = 'Tamarillo/ai-image-forensics-guard-tiny';
const PE_MODEL_URL = 'https://huggingface.co/Deckard618/imdet/resolve/main/pe_tiny/model.onnx';
const PE_CACHE_NAME = 'yertap-ai-model-v1';
const PE_CACHE_KEY = 'pe_tiny_model_v1.onnx';
const PE_SIZE = 256;
// PE Tiny alone may only push the score up to 55%: a strong Tamarillo signal is needed
// for a confident "AI" verdict. This keeps real photos from being called AI on one model.
const PE_WEIGHT = 0.55;
const AI_VERDICT_MIN = 0.7;
const REAL_VERDICT_MAX = 0.35;

// Metadata markers that only AI tools / AI labels write into the file itself.
const AI_META_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'IPTC: trainedAlgorithmicMedia', re: /\btrainedalgorithmicmedia\b/ },
  { label: 'C2PA / AI mənbə manifesti', re: /\btrainedalgorithmicmedia\b|c2pa[^"']{0,80}(generated|algorithmic|firefly|openai|gemini|imagen)/ },
  { label: 'Midjourney', re: /\bmidjourney\b/ },
  { label: 'DALL·E / OpenAI / ChatGPT', re: /\b(dall[\s·.-]?e|openai|chatgpt|gpt-image|gpt-4o)\b/ },
  { label: 'Adobe Firefly', re: /\badobe\s+firefly\b|\bfirefly\b/ },
  { label: 'Google Gemini / Imagen / SynthID', re: /\b(gemini|imagen|nano\s*banana|synthid)\b/ },
  { label: 'FLUX / Black Forest Labs', re: /\b(black\s+forest\s+labs|flux[.\s_-]?(1|2|pro|dev|schnell))\b/ },
  { label: 'Stable Diffusion / SDXL / ComfyUI', re: /\b(stable[\s_-]?diffusion|sdxl|sd\s?3\.5|comfyui|automatic1111|invokeai|fooocus|dreamstudio|civitai|novelai|negative prompt|sampler_name)\b/ },
  { label: 'PNG: diffusion parametrləri', re: /"steps"\s*:\s*\d+[^}]{0,200}"(sampler|cfg|seed)"/ },
  { label: 'PNG: ComfyUI axını', re: /"class_type"\s*:|"workflow"\s*:\s*\{/ },
  { label: 'Ideogram', re: /\bideogram\b/ },
  { label: 'Leonardo AI', re: /\bleonardo(\.ai|\s+ai)\b/ },
  { label: 'Recraft', re: /\brecraft\b/ },
  { label: 'Krea / Runway / Playground / NightCafe', re: /\b(krea\.ai|runway\s*ml|runwayml|playground\s*ai|nightcafe|starryai|dream\s+by\s+wombo)\b/ },
  { label: 'AIGC məzmun etiketi', re: /"aigc"\s*:\s*\{|\baigc[\s_-]?label\b|\bai[\s-]generated\b/ },
];

const FILENAME_PATTERN =
  /(gemini[_\s-]?generated|chatgpt[\s_-]?image|dall[\s·.-]?e|midjourney|firefly|imagen[\s_-]?\d|flux[\s_-]?(pro|dev|schnell|1|2)|stable[\s_-]?diffusion|sdxl|comfyui|ai[\s_-]?(generated|image|art)|[_\s-]ai\b|leonardo|ideogram|recraft)/i;

let libPromise: Promise<TransformersModule> | null = null;
let tamarilloPromise: Promise<{ model: any; processor: any; artificialIndex: number }> | null = null;
let peSessionPromise: Promise<any> | null = null;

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
    }
  };
}

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((v) => v / sum);
}

function artificialIndexFromConfig(config: any): number {
  const id2label = config?.id2label;
  if (id2label && typeof id2label === 'object') {
    for (const [key, value] of Object.entries(id2label)) {
      if (typeof value === 'string' && /artificial|fake|^ai\b|generated/i.test(value)) {
        return Number(key);
      }
    }
  }
  return 0;
}

async function loadTamarillo(onProgress: ProgressCallback) {
  if (!tamarilloPromise) {
    const created = (async () => {
      const lib = await getLib();
      const processor = await lib.AutoProcessor.from_pretrained(TAMARILLO_ID);
      const handler = makeProgressHandler('AI modeli yüklənir', onProgress);
      let model: any;
      try {
        model = await lib.AutoModelForImageClassification.from_pretrained(TAMARILLO_ID, {
          dtype: 'q8',
          device: 'wasm',
          progress_callback: handler,
        });
      } catch {
        // 8-bit export can fail on very old browsers; FP16 is the safe fallback.
        model = await lib.AutoModelForImageClassification.from_pretrained(TAMARILLO_ID, {
          dtype: 'fp16',
          device: 'wasm',
          progress_callback: handler,
        });
      }
      return { model, processor, artificialIndex: artificialIndexFromConfig(model?.config) };
    })();
    tamarilloPromise = created;
    created.catch(() => {
      if (tamarilloPromise === created) tamarilloPromise = null;
    });
  }
  return tamarilloPromise;
}

async function runTamarillo(file: File, onProgress: ProgressCallback): Promise<number> {
  const lib = await getLib();
  const { model, processor, artificialIndex } = await loadTamarillo(onProgress);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Fayl oxunmadı.')));
    reader.onerror = () => reject(new Error('Fayl oxunmadı.'));
    reader.readAsDataURL(file);
  });
  const image = await lib.RawImage.fromURL(dataUrl);
  const inputs = await processor(image);
  const output = await model(inputs);
  const logits = Array.from(output.logits.data as Float32Array).map(Number);
  const probs = softmax(logits);
  return probs[Math.min(artificialIndex, probs.length - 1)] ?? 0;
}

async function fetchPeModelBytes(onProgress: ProgressCallback): Promise<ArrayBuffer> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(PE_CACHE_NAME);
      const hit = await cache.match(PE_CACHE_KEY);
      if (hit) {
        onProgress('İkinci AI modeli keşdən açılır…');
        return await hit.arrayBuffer();
      }
    }
  } catch {
    // Cache API can be blocked (private mode); download normally.
  }

  const res = await fetch(PE_MODEL_URL);
  if (!res.ok) throw new Error('İkinci AI modeli yüklənmədi.');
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
        onProgress(`İkinci AI modeli yüklənir (%${percent})…`);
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
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(PE_CACHE_NAME);
      await cache.put(PE_CACHE_KEY, new Response(buffer.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
    }
  } catch {
    // Not fatal: the browser HTTP cache still helps.
  }
  return buffer;
}

async function loadPeSession(onProgress: ProgressCallback): Promise<any> {
  if (!peSessionPromise) {
    const created = (async () => {
      const lib = await getLib();
      try {
        if (!ort.env.wasm.wasmPaths) {
          ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${lib.env.version}/dist/`;
        }
      } catch {
        // ORT already has a usable wasm path
      }
      const bytes = await fetchPeModelBytes(onProgress);
      return await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] });
    })();
    peSessionPromise = created;
    created.catch(() => {
      if (peSessionPromise === created) peSessionPromise = null;
    });
  }
  return peSessionPromise;
}

async function preparePeInput(file: File): Promise<Float32Array> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Fayl oxunmadı.')));
    reader.onerror = () => reject(new Error('Fayl oxunmadı.'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Şəkil açılmadı.'));
    image.src = dataUrl;
  });
  const w = img.naturalWidth || 1;
  const h = img.naturalHeight || 1;
  // Model card: resize the shorter side to 256 then center-crop 256x256.
  const side = Math.min(w, h);
  const sx = (w - side) / 2;
  const sy = (h - side) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = PE_SIZE;
  canvas.height = PE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Şəkil emalı mümkün olmadı.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, side, side, 0, 0, PE_SIZE, PE_SIZE);
  const { data } = ctx.getImageData(0, 0, PE_SIZE, PE_SIZE);
  const pixels = PE_SIZE * PE_SIZE;
  const tensor = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i++) {
    tensor[i] = data[i * 4] / 255;
    tensor[pixels + i] = data[i * 4 + 1] / 255;
    tensor[2 * pixels + i] = data[i * 4 + 2] / 255;
  }
  return tensor;
}

async function runPe(file: File, onProgress: ProgressCallback): Promise<number> {
  const session = await loadPeSession(onProgress);
  const input = await preparePeInput(file);
  const tensor = new ort.Tensor('float32', input, [1, 3, PE_SIZE, PE_SIZE]);
  const feeds: Record<string, any> = { [session.inputNames[0]]: tensor };
  const output = await session.run(feeds);
  const logits = Array.from(output[session.outputNames[0]].data as Float32Array).map(Number);
  // Model card: output index 0 = fake (AI), index 1 = real.
  return softmax(logits)[0] ?? 0;
}

interface MetadataScan {
  flags: string[];
  filenameHint: string | null;
  hasMetadataBlock: boolean;
}

async function scanForAiMetadata(file: File): Promise<MetadataScan> {
  const head = await file.slice(0, 2_000_000).arrayBuffer();
  const tail = file.size > 2_500_000 ? await file.slice(file.size - 400_000).arrayBuffer() : null;
  const decoder = new TextDecoder('latin1');
  let text = decoder.decode(new Uint8Array(head));
  if (tail) text += '\n' + decoder.decode(new Uint8Array(tail));
  text = text.toLowerCase();

  const flags: string[] = [];
  for (const { label, re } of AI_META_PATTERNS) {
    if (re.test(text) && !flags.includes(label)) flags.push(label);
  }
  const rawName = file.name || '';
  const filenameHint = FILENAME_PATTERN.test(rawName) ? rawName.slice(0, 64) : null;
  const hasMetadataBlock =
    /\bexif\b/.test(text) ||
    text.includes('<x:xmpmeta') ||
    text.includes('ns.adobe.com/xap/1.0') ||
    text.includes('trainedalgorithmicmedia') ||
    text.includes('c2pa');
  return { flags, filenameHint, hasMetadataBlock };
}

function cameraEvidenceFromExif(exif?: ExifMetadata | null): string | null {
  if (!exif) return null;
  const device = [exif.cameraMake, exif.cameraModel].filter(Boolean).join(' ').trim();
  const settings = [
    exif.focalLength,
    exif.fNumber,
    exif.exposureTime,
    exif.iso ? `ISO ${exif.iso}` : null,
    exif.lensModel,
  ].filter(Boolean);
  if (!device || settings.length === 0) return null;
  return [device, ...settings].join(' · ');
}

export async function runAiCheck(file: File, options?: RunOptions): Promise<AiDetectionResult> {
  const onProgress = options?.onProgress ?? (() => {});
  onProgress('AI yoxlaması: faylın izləri oxunur…');

  const [meta, tamarilloRes, peRes] = await Promise.all([
    scanForAiMetadata(file).catch((): MetadataScan => ({ flags: [], filenameHint: null, hasMetadataBlock: false })),
    runTamarillo(file, onProgress).then(
      (p) => ({ p, error: null as string | null }),
      (err: unknown) => ({ p: null as number | null, error: err instanceof Error ? err.message : String(err) }),
    ),
    runPe(file, onProgress).then(
      (p) => ({ p, error: null as string | null }),
      (err: unknown) => ({ p: null as number | null, error: err instanceof Error ? err.message : String(err) }),
    ),
  ]);

  const tamarillo = tamarilloRes.p;
  const pe = peRes.p;
  const flags = meta.flags;
  const filenameHint = meta.filenameHint;
  const cameraEvidence = cameraEvidenceFromExif(options?.exif);

  let pixel: number | null = null;
  if (tamarillo !== null && pe !== null) {
    // Noisy-OR: either model can raise the score, PE Tiny is weighted down.
    pixel = 1 - (1 - tamarillo) * (1 - PE_WEIGHT * pe);
  } else if (tamarillo !== null) {
    pixel = tamarillo;
  } else if (pe !== null) {
    pixel = pe;
  }

  let finalProbability: number | null = pixel;
  // A real camera fingerprint (make + model + exposure settings) is strong evidence of a
  // real photo; halve the pixel score when there is no AI metadata at all.
  if (finalProbability !== null && cameraEvidence && flags.length === 0) {
    finalProbability *= 0.5;
  }
  if (filenameHint && flags.length === 0) {
    finalProbability = Math.max(finalProbability ?? 0, 0.85);
  }
  if (flags.length > 0) {
    finalProbability = Math.max(finalProbability ?? 0, 0.97);
  }

  const aiPercent =
    finalProbability === null ? null : Math.max(1, Math.min(99, Math.round(finalProbability * 100)));

  let verdict: AiDetectionResult['verdict'] = 'unsure';
  if (finalProbability !== null) {
    if (finalProbability >= AI_VERDICT_MIN) verdict = 'ai';
    else if (finalProbability <= REAL_VERDICT_MAX) verdict = 'real';
  }
  const verdictLabel =
    verdict === 'ai'
      ? 'Çox güman AI şəklidir'
      : verdict === 'real'
        ? 'Çox güman real fotodur'
        : aiPercent === null
          ? 'AI yoxlanmadı'
          : 'Bəlli deyil — AI ola bilər';

  const stripped = !options?.exif?.hasAnyExif && !options?.exif?.hasGps && !meta.hasMetadataBlock;

  const noteParts: string[] = [];
  if (flags.length > 0) {
    noteParts.push('Faylın öz metaməlumatında AI izi var (orijinal AI faylı).');
  }
  noteParts.push(
    'Nəticə ehtimaldır, 100% zəmanət deyil. İki açıq AI modeli şəklin piksellərinə baxır, ona görə EXIF silinsə və şəkil bir neçə dəfə yenidən yüklənsə də işləyir.',
  );
  if (stripped) {
    noteParts.push('Faylda EXIF/XMP izi yoxdur (silinib və ya ekran şəklidir).');
  }

  const failedModels: string[] = [];
  if (tamarillo === null) failedModels.push('Tamarillo');
  if (pe === null) failedModels.push('Perception Encoder');
  const modelWarning =
    failedModels.length === 0
      ? null
      : failedModels.length === 2
        ? 'Piksel modelləri yüklənmədi (internet və ya brauzer problemi). Nəticə yalnız fayl izlərinə əsaslanır.'
        : `${failedModels.join(', ')} modeli yüklənmədi; nəticə digər model və fayl izləri ilə hesablandı.`;

  return {
    aiPercent,
    verdict,
    verdictLabel,
    pixelPercent: pixel === null ? null : Math.round(pixel * 100),
    tamarilloPercent: tamarillo === null ? null : Math.round(tamarillo * 100),
    pePercent: pe === null ? null : Math.round(pe * 100),
    metadataFlags: flags,
    filenameHint,
    cameraEvidence,
    stripped,
    note: noteParts.join(' '),
    modelWarning,
  };
}
