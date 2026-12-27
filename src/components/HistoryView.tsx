import { MapPin, Trash2 } from 'lucide-react';
import type { AnalysisRecord } from '../types';
import { formatRawCoords } from '../utils/image';

interface HistoryViewProps {
  items: AnalysisRecord[];
  activeId: string | null;
  onOpenRecord: (record: AnalysisRecord) => void;
  onDeleteRecord: (id: string) => void;
  onClearAll: () => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('tr-TR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function HistoryView({
  items,
  activeId,
  onOpenRecord,
  onDeleteRecord,
  onClearAll,
}: HistoryViewProps) {
  if (items.length === 0) {
    return (
      <div className="py-12 px-2 text-center space-y-2">
        <p className="text-sm font-medium text-slate-900">Henüz kayıtlı analiz yok</p>
        <p className="text-xs text-slate-600 leading-relaxed max-w-xs mx-auto">
          Yüklediğiniz fotoğrafların sonuçları yalnızca bu tarayıcıda saklanır. İlk fotoğrafınızı yükleyerek başlayın.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
        <span className="text-xs text-slate-600 tabular-nums">
          {items.length} kayıt
        </span>
        <button
          type="button"
          onClick={onClearAll}
          className="text-xs font-medium text-rose-700 hover:text-rose-900 transition-colors cursor-pointer"
        >
          Tümünü temizle
        </button>
      </div>

      <div className="divide-y divide-slate-200">
        {items.map((item) => {
          const isActive = item.id === activeId;
          return (
            <div
              key={item.id}
              className={`flex items-start gap-3 py-3 transition-colors ${
                isActive ? 'bg-blue-50/70 -mx-3 px-3 rounded-lg' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => onOpenRecord(item)}
                className="flex items-start gap-3 flex-1 min-w-0 text-left cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-lg overflow-hidden bg-slate-200 shrink-0 border border-slate-200">
                  <img
                    src={item.thumbnailDataUrl}
                    alt={item.title || item.fileName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-900 group-hover:text-blue-700 transition-colors truncate">
                    {item.title || 'Konum bulunamadı'}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    {item.method === 'exif' ? 'EXIF GPS' : 'Görsel analiz'} ·{' '}
                    {formatDateTime(item.createdAt)}
                  </div>
                  {item.latitude !== null && item.longitude !== null ? (
                    <div className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-600 tabular-nums mt-1">
                      <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{formatRawCoords(item.latitude, item.longitude)}</span>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500 mt-1">Koordinat yok</div>
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() => onDeleteRecord(item.id)}
                className="p-1.5 text-slate-400 hover:text-rose-700 rounded-md hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                title="Kaydı sil"
                aria-label="Kaydı sil"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
