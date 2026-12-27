import type { NearbyPhoto } from '../types';

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function commonsGeoSearch(lat: number, lon: number, radius: number, limit: number): Promise<NearbyPhoto[]> {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('origin', '*');
  url.searchParams.set('generator', 'geosearch');
  url.searchParams.set('ggscoord', `${lat}|${lon}`);
  url.searchParams.set('ggsradius', String(radius));
  url.searchParams.set('ggslimit', String(limit));
  url.searchParams.set('ggsnamespace', '6');
  url.searchParams.set('prop', 'imageinfo');
  url.searchParams.set('iiprop', 'url|mime|extmetadata');
  url.searchParams.set('iiurlwidth', '480');

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url.toString(), { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            index?: number;
            title?: string;
            imageinfo?: Array<{
              thumburl?: string;
              url?: string;
              mime?: string;
              extmetadata?: { Artist?: { value?: string }; LicenseShortName?: { value?: string } };
            }>;
          }
        >;
      };
    };
    const pages = Object.values(data.query?.pages ?? {});
    return pages
      .sort((a, b) => (a.index ?? 999) - (b.index ?? 999))
      .map((page) => {
        const info = page.imageinfo?.[0];
        const mime = info?.mime ?? '';
        if (!info || !/^image\/(jpeg|png|webp)$/.test(mime)) return null;
        const thumbUrl = info.thumburl || info.url || '';
        if (!thumbUrl) return null;
        return {
          title: (page.title ?? 'Şəkil').replace(/^File:/i, ''),
          thumbUrl,
          pageUrl: info.url || thumbUrl,
          author: stripHtml(info.extmetadata?.Artist?.value ?? ''),
        } satisfies NearbyPhoto;
      })
      .filter((p): p is NearbyPhoto => p !== null)
      .slice(0, limit);
  } catch {
    return [];
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Finds free photos taken near a point (Wikimedia Commons geo search).
 * No API key is needed. If the near radius is empty, it widens the search.
 */
export async function searchNearbyPhotos(
  lat: number,
  lon: number,
  radiusMeters = 400,
): Promise<NearbyPhoto[]> {
  const first = await commonsGeoSearch(lat, lon, Math.max(200, Math.min(radiusMeters, 1000)), 12);
  if (first.length >= 3) return first;
  const wider = await commonsGeoSearch(lat, lon, Math.max(radiusMeters, 2500), 12);
  return wider.length > 0 ? wider : first;
}
