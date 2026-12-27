import type { PixelScanReport, SceneType } from '../types';
import { loadImageElement, readFileAsDataUrl } from './image';

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Browser-only pixel scanner. It reads every pixel of a downscaled copy of the
 * photo, measures edges and color classes, then classifies the scene (building,
 * cemetery, nature, water). No API and no network are used.
 */
export async function analyzePixels(file: File): Promise<PixelScanReport> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);

  const maxSide = 240;
  const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(8, Math.round((img.naturalWidth || 1) * ratio));
  const height = Math.max(8, Math.round((img.naturalHeight || 1) * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Piksel analizi üçün kətan yaradılmadı.');
  ctx.drawImage(img, 0, 0, width, height);

  const { data } = ctx.getImageData(0, 0, width, height);
  const total = width * height;

  const lum = new Float32Array(total);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  // Edge map: strong local brightness changes mark windows, walls, letters, stones.
  const edge = new Uint8Array(total);
  let edgeCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const gx = x + 1 < width ? lum[p + 1] - lum[p] : 0;
      const gy = y + 1 < height ? lum[p + width] - lum[p] : 0;
      if (Math.abs(gx) + Math.abs(gy) > 56) {
        edge[p] = 1;
        edgeCount++;
      }
    }
  }

  // Pixel color classes.
  let skyPx = 0;
  let greenPx = 0;
  let bluePx = 0;
  let stonePx = 0;
  let darkPx = 0;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx - mn;
    const l = lum[p];
    if (b > r + 18 && b >= g && l > 90 && sat > 18) skyPx++;
    if (g > r + 7 && g > b + 3) greenPx++;
    if (b > r + 25 && l > 60) bluePx++;
    if (sat < 28 && l > 55 && l < 225) stonePx++;
    if (l < 45) darkPx++;
  }

  // Cell grid for structure and pattern detection.
  const cell = Math.max(4, Math.round(Math.max(width, height) / 36));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const cells = cols * rows;

  type Kind = 'green' | 'light' | 'dark' | 'sky' | 'stone' | 'other';
  const kinds: Kind[] = new Array(cells).fill('other');
  const cellEdge: number[] = new Array(cells).fill(0);
  const cellLum: number[] = new Array(cells).fill(0);

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let l = 0;
      let edgeSum = 0;
      let count = 0;
      for (let y = cy * cell; y < Math.min(height, (cy + 1) * cell); y++) {
        for (let x = cx * cell; x < Math.min(width, (cx + 1) * cell); x++) {
          const p = y * width + x;
          const i = p * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          l += lum[p];
          edgeSum += edge[p];
          count++;
        }
      }
      if (count === 0) continue;
      r /= count;
      g /= count;
      b /= count;
      l /= count;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const idx = cy * cols + cx;
      cellEdge[idx] = edgeSum / count;
      cellLum[idx] = l;

      if (g > r + 6 && g > b + 2 && l > 25 && l < 210) kinds[idx] = 'green';
      else if (b > r + 15 && b >= g && l > 90) kinds[idx] = 'sky';
      else if (l > 150 && sat < 48) kinds[idx] = 'light';
      else if (l < 55) kinds[idx] = 'dark';
      else if (sat < 38 && l > 55) kinds[idx] = 'stone';
      else kinds[idx] = 'other';
    }
  }

  let greenCells = 0;
  let skyCells = 0;
  let darkCells = 0;
  let lightCells = 0;
  let blobOnGreen = 0;
  let structuralCells = 0;
  let textCells = 0;

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const idx = cy * cols + cx;
      const kind = kinds[idx];
      if (kind === 'green') greenCells++;
      if (kind === 'sky') skyCells++;
      if (kind === 'dark') darkCells++;
      if (kind === 'light') lightCells++;

      if (kind === 'light' && cellLum[idx] > 140) {
        let greenNeighbors = 0;
        const neighbors: Array<[number, number]> = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (kinds[ny * cols + nx] === 'green') greenNeighbors++;
        }
        if (greenNeighbors >= 2) blobOnGreen++;
      }

      if ((kind === 'stone' || kind === 'other' || kind === 'light') && cellEdge[idx] > 0.12) {
        structuralCells++;
      }
      if (cellEdge[idx] > 0.2 && cellLum[idx] > 35 && cellLum[idx] < 235 && kind !== 'green') {
        textCells++;
      }
    }
  }

  // Skyline: for every column find the first non-sky cell from the top.
  // Tall, narrow shapes that rise above the average mark towers (twin/triplet peaks).
  let towerPeaks = 0;
  let towerLabel = '';
  if (skyCells / cells >= 0.05) {
    const heights = new Array<number>(cols).fill(0);
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        if (kinds[cy * cols + cx] !== 'sky') {
          heights[cx] = rows - cy;
          break;
        }
      }
    }
    const sorted = [...heights].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 0;
    const minHeight = Math.max(4, Math.round(rows * 0.28), Math.round(median * 1.35));
    const win = Math.max(1, Math.round(cols / 18));
    const peaks: number[] = [];
    for (let cx = win; cx < cols - win; cx++) {
      const h = heights[cx];
      if (h < minHeight) continue;
      let isPeak = true;
      for (let k = 1; k <= win; k++) {
        if (heights[cx - k] > h || heights[cx + k] > h) {
          isPeak = false;
          break;
        }
      }
      if (!isPeak) continue;
      if (peaks.length === 0 || cx - peaks[peaks.length - 1] > win) {
        peaks.push(cx);
      } else if (h > heights[peaks[peaks.length - 1]]) {
        peaks[peaks.length - 1] = cx;
      }
    }
    towerPeaks = Math.min(4, peaks.length);
    if (towerPeaks === 2) towerLabel = 'İkiz qüllə silueti';
    else if (towerPeaks === 3) towerLabel = 'Üç qüllə silueti';
    else if (towerPeaks >= 4) towerLabel = 'Çoxqülləli siluet';
    else if (towerPeaks === 1) towerLabel = 'Bir qüllə silueti';
  }

  const greenFrac = greenPx / total;
  const skyFrac = skyPx / total;
  const blueFrac = bluePx / total;
  const stoneFrac = stonePx / total;
  const darkFrac = darkPx / total;
  const edgeFrac = edgeCount / total;
  const greenCellFrac = greenCells / cells;
  const skyCellFrac = skyCells / cells;
  const darkCellFrac = darkCells / cells;
  const blobFrac = blobOnGreen / cells;
  const structuralFrac = structuralCells / cells;

  const cemeteryScore = clamp01(
    blobFrac * 5.5 + greenCellFrac * 0.75 + darkCellFrac * 0.2 - skyCellFrac * 1.8,
  );
  const buildingScore = clamp01(
    stoneFrac * 0.9 + edgeFrac * 1.5 + darkFrac * 0.25 + structuralFrac * 0.4 - greenFrac * 1.1 - skyFrac * 0.35,
  );

  let sceneType: SceneType = 'unknown';
  if (cemeteryScore >= 0.5 && blobFrac >= 0.015 && greenFrac >= 0.06 && skyCellFrac < 0.35) {
    sceneType = 'cemetery';
  } else if (blueFrac > 0.38 && skyFrac > 0.2) {
    sceneType = 'water';
  } else if (greenFrac > 0.42 && skyFrac > 0.1 && edgeFrac < 0.12) {
    sceneType = 'nature';
  } else if (greenFrac > 0.3 && buildingScore < 0.35) {
    sceneType = 'nature';
  } else if (buildingScore > 0.55) {
    sceneType = 'building';
  }

  const sceneLabels: Record<SceneType, string> = {
    building: 'Bina və memarlıq üstünlük təşkil edir',
    cemetery: 'Qəbiristanlıq / düzülüş nümunəsi aşkarlandı',
    nature: 'Təbiət və yaşıllıq üstünlük təşkil edir',
    water: 'Su hövzəsi üstünlük təşkil edir',
    unknown: 'Ümumi mənzərə',
  };

  const keywords: string[] = [];
  if (sceneType === 'cemetery') keywords.push('qəbiristanlıq', 'məzarlıq');
  else if (sceneType === 'building') keywords.push('bina');
  else if (sceneType === 'nature') keywords.push('park');
  else if (sceneType === 'water') keywords.push('sahil');
  if (towerPeaks >= 2) keywords.push('qüllə');

  const buildingPercent = Math.round(clamp01(structuralFrac * 0.7 + stoneFrac * 0.5) * 100);
  const greenPercent = Math.round(greenFrac * 100);
  const skyPercent = Math.round(skyFrac * 100);
  const stonePercent = Math.round(stoneFrac * 100);
  const edgePercent = Math.round(edgeFrac * 100);
  const textPercent = Math.round((textCells / cells) * 100);
  const patternPercent = Math.round((structuralCells / cells) * 100);

  return {
    width,
    height,
    pixelsScanned: total,
    cells,
    sceneType,
    sceneLabel: sceneLabels[sceneType],
    buildingPercent,
    skyPercent,
    greenPercent,
    stonePercent,
    edgePercent,
    textPercent,
    patternPercent,
    towerPeaks,
    towerLabel,
    cemeteryScore: Math.round(cemeteryScore * 100) / 100,
    keywords,
    summary: `Piksel analizi: ${total.toLocaleString('az-AZ')} piksel, ${cells} sahə yoxlanıldı. ${sceneLabels[sceneType]}. Bina ${buildingPercent}%, naxış ${patternPercent}%, yaşıllıq ${greenPercent}%, səma ${skyPercent}%${towerLabel ? `. ${towerLabel}` : ''}.`,
  };
}
