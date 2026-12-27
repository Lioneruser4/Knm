import exifr from 'exifr';
import type { ExifMetadata } from '../types';

function formatDateValue(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Intl.DateTimeFormat('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(value);
  }
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return null;
}

function formatExposureTime(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  if (value >= 1) return `${value.toFixed(1)} sn`;
  return `1/${Math.round(1 / value)} sn`;
}

function isSocialMessagingFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.includes('whatsapp') ||
    lower.includes('wa00') ||
    lower.includes('telegram') ||
    lower.includes('img_') && lower.includes('-wa') ||
    lower.includes('screenshot') ||
    lower.includes('ekran')
  );
}

export async function extractExifMetadata(file: File): Promise<ExifMetadata> {
  const base: ExifMetadata = {
    hasGps: false,
    latitude: null,
    longitude: null,
    altitude: null,
    heading: null,
    dateTime: null,
    cameraMake: null,
    cameraModel: null,
    lensModel: null,
    focalLength: null,
    iso: null,
    exposureTime: null,
    fNumber: null,
    software: null,
    width: null,
    height: null,
    orientation: null,
    hasAnyExif: false,
    fileName: file.name || 'foto.jpg',
    fileSizeBytes: file.size,
    mimeType: file.type || 'image/jpeg',
    likelyStripped: isSocialMessagingFileName(file.name || ''),
  };

  try {
    const [gpsData, parsed] = await Promise.all([
      exifr.gps(file).catch(() => undefined),
      exifr
        .parse(file, {
          tiff: true,
          exif: true,
          gps: true,
          ifd0: {},
        })
        .catch(() => undefined),
    ]);

    const rawLat = gpsData?.latitude ?? parsed?.latitude;
    const rawLon = gpsData?.longitude ?? parsed?.longitude;
    const hasGps =
      typeof rawLat === 'number' &&
      typeof rawLon === 'number' &&
      Number.isFinite(rawLat) &&
      Number.isFinite(rawLon) &&
      rawLat >= -90 &&
      rawLat <= 90 &&
      rawLon >= -180 &&
      rawLon <= 180 &&
      !(rawLat === 0 && rawLon === 0);

    if (parsed && typeof parsed === 'object') {
      const alt = parsed.GPSAltitude;
      const heading = parsed.GPSImgDirection ?? parsed.GPSDestBearing;
      const focal = parsed.FocalLength;
      const fNum = parsed.FNumber;
      const iso = parsed.ISO;
      const width = parsed.ExifImageWidth ?? parsed.ImageWidth ?? null;
      const height = parsed.ExifImageHeight ?? parsed.ImageHeight ?? null;

      const cameraMake = typeof parsed.Make === 'string' ? parsed.Make.trim() : null;
      const cameraModel = typeof parsed.Model === 'string' ? parsed.Model.trim() : null;
      const lensModel = typeof parsed.LensModel === 'string' ? parsed.LensModel.trim() : null;
      const software = typeof parsed.Software === 'string' ? parsed.Software.trim() : null;
      const dateTime = formatDateValue(parsed.DateTimeOriginal ?? parsed.CreateDate ?? parsed.ModifyDate);

      const hasAnyExif = Boolean(
        hasGps ||
          cameraMake ||
          cameraModel ||
          dateTime ||
          focal ||
          iso ||
          software,
      );

      return {
        ...base,
        hasGps,
        latitude: hasGps ? Number(rawLat.toFixed(6)) : null,
        longitude: hasGps ? Number(rawLon.toFixed(6)) : null,
        altitude: typeof alt === 'number' && Number.isFinite(alt) ? Math.round(alt) : null,
        heading: typeof heading === 'number' && Number.isFinite(heading) ? Math.round(heading) : null,
        dateTime,
        cameraMake,
        cameraModel,
        lensModel,
        focalLength:
          typeof focal === 'number' && Number.isFinite(focal) ? `${focal.toFixed(1)} mm` : null,
        iso: typeof iso === 'number' && Number.isFinite(iso) ? iso : null,
        exposureTime: formatExposureTime(parsed.ExposureTime),
        fNumber:
          typeof fNum === 'number' && Number.isFinite(fNum) ? `f/${fNum.toFixed(1)}` : null,
        software,
        width: typeof width === 'number' && Number.isFinite(width) ? width : null,
        height: typeof height === 'number' && Number.isFinite(height) ? height : null,
        orientation:
          typeof parsed.Orientation === 'number' && Number.isFinite(parsed.Orientation)
            ? parsed.Orientation
            : null,
        hasAnyExif,
        likelyStripped: !hasGps && (!hasAnyExif || base.likelyStripped),
      };
    }

    if (hasGps) {
      return {
        ...base,
        hasGps: true,
        latitude: Number(rawLat.toFixed(6)),
        longitude: Number(rawLon.toFixed(6)),
        hasAnyExif: true,
        likelyStripped: false,
      };
    }
  } catch {
    // Gracefully return base metadata when file format does not carry readable EXIF
  }

  return base;
}
