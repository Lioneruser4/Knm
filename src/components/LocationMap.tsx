import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Compass, ExternalLink } from 'lucide-react';
import type { MapLayerKey, MapTarget, NearbyPhoto } from '../types';
import { formatRawCoords } from '../utils/image';

interface LocationMapProps {
  targets: MapTarget[];
  activeIndex: number;
  onSelectTarget: (index: number) => void;
  hasActivePhoto: boolean;
  isLoading: boolean;
  photos?: NearbyPhoto[];
}

const TILE_LAYERS: Record<
  MapLayerKey,
  { label: string; url: string; attribution: string; maxZoom: number }
> = {
  street: {
    label: 'Küçə',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19,
  },
  satellite: {
    label: 'Peyk',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
    maxZoom: 18,
  },
  terrain: {
    label: 'Relyef',
    url: 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
    maxZoom: 17,
  },
};

const FALLBACK_TILE_URL = 'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png';
const DEFAULT_CENTER: [number, number] = [40.37, 49.85];
const DEFAULT_ZOOM = 11;

function createPinIcon(isActive: boolean, isExif: boolean, index: number): L.DivIcon {
  const fill = isActive ? (isExif ? '#15803d' : '#2563eb') : '#475569';
  const size = isActive ? 32 : 24;
  const ringColor = isActive && isExif ? 'rgba(21,128,61,0.24)' : 'rgba(37,99,235,0.24)';
  const label = isActive ? '' : String(index);

  const html = isActive
    ? `<div style="position:relative;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">
         <span style="position:absolute;inset:-6px;border-radius:9999px;background:${ringColor};"></span>
         <span style="position:relative;width:${size}px;height:${size}px;border-radius:9999px;background:${fill};border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(15,23,42,0.3);display:flex;align-items:center;justify-content:center;">
           <span style="width:8px;height:8px;border-radius:9999px;background:#ffffff;"></span>
         </span>
       </div>`
    : `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${fill};border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.24);display:flex;align-items:center;justify-content:center;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-size:11px;font-weight:600;">${label}</div>`;

  return L.divIcon({
    className: 'target-pin-wrapper',
    html,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -(size / 2 + 4)],
  });
}

function buildPopupElement(target: MapTarget): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.style.minWidth = '175px';
  wrapper.style.maxWidth = '245px';

  const title = document.createElement('div');
  title.textContent = target.label;
  title.style.fontWeight = '600';
  title.style.fontSize = '13px';
  title.style.color = '#0f172a';
  wrapper.appendChild(title);

  if (target.subtitle) {
    const sub = document.createElement('div');
    sub.textContent = target.subtitle;
    sub.style.fontSize = '12px';
    sub.style.color = '#475569';
    sub.style.marginTop = '2px';
    wrapper.appendChild(sub);
  }

  const coords = document.createElement('div');
  coords.textContent = formatRawCoords(target.latitude, target.longitude);
  coords.style.fontFamily = "'IBM Plex Mono', monospace";
  coords.style.fontSize = '11px';
  coords.style.color = '#334155';
  coords.style.marginTop = '6px';
  coords.style.paddingTop = '6px';
  coords.style.borderTop = '1px solid #e2e8f0';
  wrapper.appendChild(coords);

  return wrapper;
}

function radiusToZoom(radiusMeters: number): number {
  if (radiusMeters <= 120) return 17;
  if (radiusMeters <= 500) return 15;
  if (radiusMeters <= 2500) return 13;
  if (radiusMeters <= 10000) return 11;
  if (radiusMeters <= 40000) return 9;
  if (radiusMeters <= 150000) return 7;
  return 5;
}

export function LocationMap({
  targets,
  activeIndex,
  onSelectTarget,
  hasActivePhoto,
  isLoading,
  photos,
}: LocationMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);
  const photosGroupRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectTarget);
  onSelectRef.current = onSelectTarget;
  const fallbackUsedRef = useRef(false);
  const tileErrorCountRef = useRef(0);

  const [layerKey, setLayerKey] = useState<MapLayerKey>('street');
  const [tilesFailed, setTilesFailed] = useState(false);
  const [centerCoords, setCenterCoords] = useState<{ lat: number; lon: number }>({
    lat: DEFAULT_CENTER[0],
    lon: DEFAULT_CENTER[1],
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
      worldCopyJump: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ position: 'bottomright', imperial: false }).addTo(map);

    const cfg = TILE_LAYERS.street;
    const baseLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      crossOrigin: true,
    }).addTo(map);

    baseLayer.on('tileerror', () => {
      tileErrorCountRef.current += 1;
      if (tileErrorCountRef.current >= 4 && !fallbackUsedRef.current) {
        fallbackUsedRef.current = true;
        baseLayer.setUrl(FALLBACK_TILE_URL);
      } else if (tileErrorCountRef.current >= 10) {
        setTilesFailed(true);
      }
    });

    baseLayer.on('tileload', () => {
      setTilesFailed(false);
    });

    const overlays = L.layerGroup().addTo(map);
    const photoLayer = L.layerGroup().addTo(map);

    map.on('moveend', () => {
      const center = map.getCenter();
      setCenterCoords({ lat: center.lat, lon: center.lng });
    });

    mapRef.current = map;
    tileLayerRef.current = baseLayer;
    overlayGroupRef.current = overlays;
    photosGroupRef.current = photoLayer;

    // Guarantee Leaflet computes real pixel size after flex/iframe layout settles
    const timers = [
      window.setTimeout(() => map.invalidateSize({ pan: false }), 100),
      window.setTimeout(() => map.invalidateSize({ pan: false }), 350),
      window.setTimeout(() => map.invalidateSize({ pan: false }), 900),
    ];

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
    });
    resizeObserver.observe(el);

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      overlayGroupRef.current = null;
      photosGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    fallbackUsedRef.current = false;
    tileErrorCountRef.current = 0;
    setTilesFailed(false);

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const cfg = TILE_LAYERS[layerKey];
    const nextLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      crossOrigin: true,
    }).addTo(map);

    nextLayer.on('tileerror', () => {
      tileErrorCountRef.current += 1;
      if (tileErrorCountRef.current >= 4 && !fallbackUsedRef.current) {
        fallbackUsedRef.current = true;
        nextLayer.setUrl(
          layerKey === 'satellite' ? TILE_LAYERS.street.url : FALLBACK_TILE_URL,
        );
      } else if (tileErrorCountRef.current >= 10) {
        setTilesFailed(true);
      }
    });

    nextLayer.on('tileload', () => {
      setTilesFailed(false);
    });

    tileLayerRef.current = nextLayer;
  }, [layerKey]);

  useEffect(() => {
    const map = mapRef.current;
    const group = overlayGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    if (targets.length === 0) return;

    const safeIdx = Math.min(Math.max(0, activeIndex), targets.length - 1);
    const activeTarget = targets[safeIdx];

    if (activeTarget.radiusMeters > 0) {
      const stroke = activeTarget.isExif ? '#15803d' : '#2563eb';
      L.circle([activeTarget.latitude, activeTarget.longitude], {
        radius: activeTarget.radiusMeters,
        color: stroke,
        weight: 1.5,
        opacity: 0.78,
        fillColor: stroke,
        fillOpacity: 0.14,
        dashArray: activeTarget.isExif ? undefined : '5 5',
      }).addTo(group);
    }

    targets.forEach((target, idx) => {
      const isSelected = idx === safeIdx;
      const marker = L.marker([target.latitude, target.longitude], {
        icon: createPinIcon(isSelected, target.isExif, idx),
        zIndexOffset: isSelected ? 1000 : 100,
      }).addTo(group);

      marker.bindPopup(buildPopupElement(target), { closeButton: false });
      marker.on('click', () => {
        onSelectRef.current(idx);
      });

      if (isSelected) {
        marker.openPopup();
      }
    });

    map.invalidateSize({ pan: false });
    const zoom = radiusToZoom(activeTarget.radiusMeters);
    map.flyTo([activeTarget.latitude, activeTarget.longitude], zoom, {
      duration: 0.65,
    });
  }, [targets, activeIndex]);

  // Photos of the same area shown as small round thumbnails around the pin.
  useEffect(() => {
    const map = mapRef.current;
    const group = photosGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();
    const active = targets.length > 0 ? targets[Math.min(Math.max(0, activeIndex), targets.length - 1)] : null;
    if (!active || !photos || photos.length === 0) return;

    const total = photos.length;
    photos.forEach((photo, i) => {
      // Spread thumbnails on a small ring around the target so they do not cover the pin.
      const angle = (i / total) * Math.PI * 2;
      const ring = Math.max(0.00035, active.radiusMeters / 111000) * 1.15;
      const lat = active.latitude + Math.cos(angle) * ring;
      const lon = active.longitude + (Math.sin(angle) * ring) / Math.max(0.2, Math.cos((active.latitude * Math.PI) / 180));
      const icon = L.divIcon({
        className: 'nearby-photo-pin',
        html: `<div style="width:44px;height:44px;border-radius:9999px;overflow:hidden;border:2.5px solid #ffffff;box-shadow:0 2px 8px rgba(15,23,42,0.35);background:#e2e8f0;"><img src="${photo.thumbUrl}" alt="" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover;display:block;" /></div>`,
        iconSize: [44, 44],
        iconAnchor: [22, 22],
        popupAnchor: [0, -24],
      });
      const marker = L.marker([lat, lon], { icon, zIndexOffset: 500 }).addTo(group);
      const popup = document.createElement('div');
      popup.style.maxWidth = '220px';
      const link = document.createElement('a');
      link.href = photo.pageUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.display = 'block';
      const img = document.createElement('img');
      img.src = photo.thumbUrl;
      img.alt = photo.title;
      img.referrerPolicy = 'no-referrer';
      img.style.width = '100%';
      img.style.borderRadius = '8px';
      img.style.display = 'block';
      link.appendChild(img);
      const caption = document.createElement('div');
      caption.textContent = photo.title;
      caption.style.fontSize = '12px';
      caption.style.fontWeight = '600';
      caption.style.color = '#0f172a';
      caption.style.marginTop = '6px';
      popup.appendChild(link);
      popup.appendChild(caption);
      marker.bindPopup(popup, { closeButton: false });
    });
  }, [photos, targets, activeIndex]);

  const activeTarget =
    targets.length > 0
      ? targets[Math.min(Math.max(0, activeIndex), targets.length - 1)]
      : null;

  const embedLat = activeTarget ? activeTarget.latitude : centerCoords.lat;
  const embedLon = activeTarget ? activeTarget.longitude : centerCoords.lon;
  const osmExternalUrl = `https://www.openstreetmap.org/?mlat=${embedLat.toFixed(5)}&mlon=${embedLon.toFixed(5)}#map=15/${embedLat.toFixed(5)}/${embedLon.toFixed(5)}`;

  const handleFocusActive = () => {
    const map = mapRef.current;
    if (!map) return;
    map.invalidateSize({ pan: false });
    if (activeTarget) {
      map.flyTo(
        [activeTarget.latitude, activeTarget.longitude],
        radiusToZoom(activeTarget.radiusMeters),
        { duration: 0.45 },
      );
    } else {
      map.flyTo(DEFAULT_CENTER, DEFAULT_ZOOM, { duration: 0.45 });
    }
  };

  return (
    <div className="relative w-full h-[420px] sm:h-[540px] bg-slate-200 overflow-hidden">
      {/* Explicit inset-0 ensures Leaflet always gets non-zero computed height */}
      <div ref={containerRef} className="absolute inset-0 z-0" />

      {/* Top-right map layer segmented control */}
      <div className="absolute top-4 right-4 z-[400] flex items-center gap-0.5 p-1 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg shadow-sm">
        {(Object.keys(TILE_LAYERS) as MapLayerKey[]).map((key) => {
          const active = layerKey === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setLayerKey(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {TILE_LAYERS[key].label}
            </button>
          );
        })}
      </div>

      {/* Automatic fallback banner only if map tiles are blocked by the network */}
      {tilesFailed && (
        <div className="absolute inset-x-4 top-16 z-[400] flex justify-center">
          <div className="flex items-center gap-3 bg-white/95 border border-amber-200 rounded-lg shadow-sm px-3.5 py-2 text-xs text-amber-900">
            <span>Xəritə plitələri şəbəkə tərəfindən bloklandı.</span>
            <button
              type="button"
              onClick={() => setLayerKey(layerKey === 'satellite' ? 'street' : 'satellite')}
              className="font-semibold underline cursor-pointer whitespace-nowrap"
            >
              Qatı dəyiş
            </button>
            <a
              href={osmExternalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-900 whitespace-nowrap"
            >
              <span>Xəritədə aç</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        </div>
      )}

      {/* Bottom-left live coordinates & recenter action */}
      <div className="absolute bottom-4 left-4 z-[400] flex items-center gap-2 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg shadow-sm px-3 py-1.5">
        <Compass className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
        <span className="font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
          {formatRawCoords(centerCoords.lat, centerCoords.lon)}
        </span>
        <span className="h-3.5 w-px bg-slate-200" aria-hidden="true" />
        <button
          type="button"
          onClick={handleFocusActive}
          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Yerə fokuslan"
        >
          <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Fokusla</span>
        </button>
      </div>

      {/* Empty state guidance overlay when no result is pinned yet */}
      {targets.length === 0 && !isLoading && (
        <div className="pointer-events-none absolute inset-x-4 bottom-16 z-[390] flex justify-center">
          <div className="max-w-sm bg-white/95 backdrop-blur-sm border border-slate-200 rounded-xl shadow-sm px-4 py-3 text-center">
            <p className="text-sm font-medium text-slate-900">
              {hasActivePhoto
                ? 'Yer tapılanda burada işarələnəcək'
                : 'Şəkil yükləyin'}
            </p>
            <p className="text-xs text-slate-600 mt-1">
              Xəritə açıq mənbəli OpenStreetMap əsasındadır. Nəticə birbaşa burada işarələnir.
            </p>
          </div>
        </div>
      )}

      {/* Radar scanning animation while locating */}
      {isLoading && (
        <div className="pointer-events-none absolute inset-0 z-[395] flex items-center justify-center bg-slate-900/10 overflow-hidden">
          <div className="radar-dots" />
          <div className="relative flex items-center justify-center">
            <span className="radar-ring" />
            <span className="radar-ring radar-ring-2" />
            <span className="radar-ring radar-ring-3" />
            <span className="relative w-4 h-4 rounded-full bg-indigo-600 shadow-lg shadow-indigo-500/40" />
          </div>
          <div className="absolute bottom-5 inset-x-0 flex justify-center">
            <div className="inline-flex items-center gap-2.5 bg-white/95 backdrop-blur-md border border-slate-200 rounded-full shadow-lg px-4 py-2">
              <span className="w-3.5 h-3.5 border-2 border-indigo-200 border-t-indigo-600 rounded-full animate-spin shrink-0" />
              <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
                Yer xəritədə axtarılır…
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
