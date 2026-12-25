import { useEffect, useMemo, useState } from 'react';
import {
  Trash2,
  ArrowUpRight,
  Clock,
  Search,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Camera,
} from 'lucide-react';
import type { HistoryEntry } from '../types';
import { getLocalPrescriptionImageUrl } from '../services/localPrescriptionImages';

interface HistoryViewProps {
  entries: HistoryEntry[];
  userId?: string | null;
  onOpenEntry: (entry: HistoryEntry) => void;
  onDeleteEntry: (analysisId: string) => void;
  onClearAll: () => void;
  onStartNew?: () => void;
}

export function HistoryView({
  entries,
  userId,
  onOpenEntry,
  onDeleteEntry,
  onClearAll,
  onStartNew,
}: HistoryViewProps) {
  const [filterText, setFilterText] = useState('');
  const [localThumbnails, setLocalThumbnails] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!userId) {
      setLocalThumbnails({});
      return;
    }
    let cancelled = false;
    const missing = entries.filter(
      (e) =>
        !e.image_preview &&
        e.analysis.source_mode === 'image_ocr' &&
        !localThumbnails[e.analysis.analysis_id],
    );
    if (missing.length === 0) return;

    void Promise.all(
      missing.map(async (entry) => {
        const url = await getLocalPrescriptionImageUrl(userId, entry.analysis.analysis_id);
        return url ? ([entry.analysis.analysis_id, url] as const) : null;
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const updates: Record<string, string> = {};
      for (const pair of pairs) {
        if (pair) updates[pair[0]] = pair[1];
      }
      if (Object.keys(updates).length > 0) {
        setLocalThumbnails((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [entries, userId, localThumbnails]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(({ analysis }) => {
      if (analysis.document_type.toLowerCase().includes(q)) return true;
      return analysis.medicines.some(
        (m) =>
          (m.matched_brand_name ?? '').toLowerCase().includes(q) ||
          m.brand_name_raw.toLowerCase().includes(q),
      );
    });
  }, [entries, filterText]);

  return (
    <div className="space-y-6 animate-fade-up">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCE4EA] pb-6">
        <div className="max-w-2xl">
          <h1
            className="font-display text-3xl font-bold tracking-tight text-[#0F1F2E]"
            style={{ textWrap: 'balance' }}
          >
            Recent verifications
          </h1>
          <p className="mt-2 text-[15px] text-[#4F6273]">
            Reports sync securely to your MedGuard AI account across devices. Original prescription photos stay private on this device only (zero cloud image retention).
          </p>
        </div>

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="min-h-[40px] rounded-xl border border-[#E6C9C9] bg-white px-4 py-2 text-xs font-semibold text-[#A62626] transition-colors hover:bg-[#FDF3F3] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Clear history
          </button>
        )}
      </div>

      {entries.length > 0 && (
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter by prescription type or medicine name..."
            className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] shadow-[0_1px_2px_rgba(15,31,46,0.03)] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
          />
        </div>
      )}

      {entries.length === 0 ? (
        <div className="surface-card rounded-2xl px-6 py-16 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EBF4F5] text-[#0B6E75]">
            <Clock className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-bold text-[#0F1F2E]">
            No saved reports yet
          </h2>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-[#4F6273]">
            Analyze a prescription photo or run a manual medication check and the completed report will appear here automatically.
          </p>
          {onStartNew && (
            <button
              type="button"
              onClick={onStartNew}
              className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0B6E75] px-5 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] cursor-pointer"
            >
              <Camera className="h-4 w-4" />
              <span>Analyze a prescription</span>
            </button>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="surface-card rounded-2xl px-6 py-12 text-center text-sm text-[#4F6273]">
          No saved reports match “{filterText}”.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5">
          {filtered.map((entry) => {
            const { analysis } = entry;
            const hasHigh = analysis.summary.high_warning_count > 0;
            const hasWarn = analysis.safety_warnings.length > 0;
            return (
              <div
                key={analysis.analysis_id}
                className="surface-card surface-card-hover flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4"
              >
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  {(() => {
                    const thumbSrc = entry.image_preview ?? localThumbnails[analysis.analysis_id];
                    return thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt={analysis.document_type}
                        referrerPolicy="no-referrer"
                        className="h-14 w-12 shrink-0 rounded-lg border border-[#DCE4EA] object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-12 shrink-0 items-center justify-center rounded-lg border border-[#D4E2E6] bg-[#EFF5F7] font-mono text-xs font-semibold text-[#0B6E75]">
                        Rx
                      </div>
                    );
                  })()}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate font-display text-sm font-bold text-[#0F1F2E]">
                        {analysis.document_type}
                      </h3>
                      {hasHigh ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#A62626]">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          {analysis.summary.high_warning_count} high warning
                        </span>
                      ) : hasWarn ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#9A5A06]">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {analysis.safety_warnings.length} warning{analysis.safety_warnings.length > 1 ? 's' : ''}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0E6F4E]">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          No warnings
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4F6273]">
                      <span>
                        {new Date(analysis.created_at).toLocaleString(undefined, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{analysis.summary.total} meds</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[#0E6F4E] tabular-nums">
                        {analysis.summary.green_count} verified
                      </span>
                      {analysis.summary.yellow_count > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[#9A5A06] tabular-nums">
                            {analysis.summary.yellow_count} confirm
                          </span>
                        </>
                      )}
                      {analysis.summary.red_count > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[#A62626] tabular-nums">
                            {analysis.summary.red_count} unverified
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenEntry(entry)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#CED8DF] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0F1F2E] transition-colors hover:border-[#0B6E75] hover:text-[#0B6E75] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Open report</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete history entry"
                    onClick={() => onDeleteEntry(analysis.analysis_id)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#FDF3F3] hover:text-[#A62626] cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
