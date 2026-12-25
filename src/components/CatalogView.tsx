import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Upload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Database,
  Layers,
  ShieldCheck,
  BarChart3,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { CatalogSearchResponse, CatalogStatsResponse, DataQualityReport } from '../types';
import { AnakinProductLookup } from './AnakinProductLookup';
import { DrugDbExplorer } from './DrugDbExplorer';
import { authFetch } from '../services/apiFetch';

interface CatalogViewProps {
  initialQuery: string;
  stats: CatalogStatsResponse | null;
  onStatsUpdated: (stats: CatalogStatsResponse) => void;
}

export function CatalogView({ initialQuery, stats, onStatsUpdated }: CatalogViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [refreshTick, setRefreshTick] = useState(0);
  const [data, setData] = useState<CatalogSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [bannerFailed, setBannerFailed] = useState(false);
  const [showQuality, setShowQuality] = useState(false);
  const [qualityReport, setQualityReport] = useState<DataQualityReport | null>(null);
  const [loadingQuality, setLoadingQuality] = useState(false);
  const [catalogMode, setCatalogMode] = useState<'live' | 'anakin' | 'drugdb'>('drugdb');
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const resp = await fetch(
          `/api/v1/medicines/search?q=${encodeURIComponent(query)}&limit=80`,
          { signal: controller.signal },
        );
        if (!resp.ok) return;
        const json = (await resp.json()) as CatalogSearchResponse;
        setData(json);
      } catch {
        // Abort or transient error
      } finally {
        setLoading(false);
      }
    }, 150);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, refreshTick]);

  const classOptions = useMemo(() => {
    if (!data) return [];
    const counts = new Map<string, number>();
    for (const item of data.items) {
      const cls = item.therapeutic_class?.trim();
      if (cls) {
        counts.set(cls, (counts.get(cls) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([name]) => name);
  }, [data]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    if (selectedClass === 'ALL') return data.items;
    return data.items.filter((item) => item.therapeutic_class === selectedClass);
  }, [data, selectedClass]);

  const handleImportCsv = async (file: File) => {
    setImportMessage(null);
    setImporting(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const resp = await authFetch('/api/v1/medicines/import-csv', {
        method: 'POST',
        body: formData,
      });
      const json = await resp.json();
      if (!resp.ok) {
        throw new Error(json?.error || 'Could not import CSV file.');
      }
      if (json.stats) {
        onStatsUpdated(json.stats as CatalogStatsResponse);
      }
      setImportMessage({
        type: 'ok',
        text: `Imported ${json.imported} medicines (${json.skipped} duplicates skipped). Catalog now holds ${json.total.toLocaleString()} indexed brands (saved across restarts).`,
      });
      setQualityReport(null);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      setImportMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to parse CSV.',
      });
    } finally {
      setImporting(false);
      if (csvInputRef.current) csvInputRef.current.value = '';
    }
  };

  const handleToggleQuality = async () => {
    const next = !showQuality;
    setShowQuality(next);
    if (next && !qualityReport) {
      setLoadingQuality(true);
      try {
        const resp = await fetch('/api/v1/medicines/quality-report');
        if (resp.ok) {
          setQualityReport((await resp.json()) as DataQualityReport);
        }
      } finally {
        setLoadingQuality(false);
      }
    }
  };

  return (
    <div className="space-y-6 animate-fade-up">
      {/* Editorial Catalog Hero Banner */}
      <section className="surface-card relative overflow-hidden rounded-2xl">
        {!bannerFailed && (
          <img
            src="/src/assets/images/catalog_editorial_banner_1797753530300.jpg"
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBannerFailed(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-90"
          />
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-white via-white/95 to-white/45 sm:to-transparent"
        />

        <div className="relative flex flex-wrap items-end justify-between gap-6 p-6 sm:p-8">
          <div className="max-w-xl">
            <h1
              className="font-display text-3xl font-bold tracking-tight text-[#0F1F2E]"
              style={{ textWrap: 'balance' }}
            >
              Indian medicine catalog
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-[#3F5365]">
              Preloaded with the full <span className="font-medium text-[#0F1F2E]">Indian Medicine Dataset</span> (253,973+ brands with composition, pack size &amp; manufacturer). Search any brand or active molecule, or import additional CSV files anytime.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[#334659]">
              <span className="inline-flex items-center gap-1.5">
                <Database className="h-4 w-4 text-[#0B6E75]" />
                <strong className="font-mono font-bold text-[#0F1F2E] tabular-nums">
                  {(stats?.total_medicines ?? 0).toLocaleString()}
                </strong>
                brands
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Layers className="h-4 w-4 text-[#0E6F4E]" />
                <strong className="font-mono font-bold text-[#0F1F2E] tabular-nums">
                  {(stats?.indexed_prefixes ?? 0).toLocaleString()}
                </strong>
                prefix buckets
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#9A5A06]" />
                <strong className="font-mono font-bold text-[#0F1F2E] tabular-nums">
                  {stats?.interaction_rules ?? 0}
                </strong>
                safety rules
              </span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleToggleQuality()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#CBDCE0] bg-white/95 px-3.5 py-2 text-xs font-semibold text-[#0F1F2E] shadow-xs transition-all hover:border-[#0B6E75] hover:text-[#0B6E75] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <BarChart3 className="h-4 w-4 text-[#0B6E75]" />
              <span>Data quality report</span>
              {showQuality ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportCsv(file);
              }}
            />
            <button
              type="button"
              disabled={importing}
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#CBDCE0] bg-white/95 px-4 py-2 text-xs font-semibold text-[#0F1F2E] shadow-xs transition-all hover:border-[#0B6E75] hover:text-[#0B6E75] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              <span>Import CSV dataset</span>
            </button>
          </div>
        </div>
      </section>

      {showQuality && (
        <section className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#0F1F2E]">
              Catalog data quality &amp; source breakdown
            </h2>
            {qualityReport && (
              <span className="text-[11px] text-[#4F6273]">
                Updated {new Date(qualityReport.generated_at).toLocaleString()}
              </span>
            )}
          </div>
          {loadingQuality && !qualityReport ? (
            <p className="text-xs text-[#4F6273]">Computing live quality metrics...</p>
          ) : qualityReport ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#E2E8EE] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#4F6273]">Indexed records</div>
                  <div className="mt-0.5 font-mono text-base font-bold text-[#0F1F2E] tabular-nums">
                    {qualityReport.total_indexed_records.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl border border-[#E2E8EE] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#4F6273]">Duplicates skipped</div>
                  <div className="mt-0.5 font-mono text-base font-bold text-[#0F1F2E] tabular-nums">
                    {qualityReport.duplicate_rows_skipped_on_load.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl border border-[#E2E8EE] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#4F6273]">Missing strength</div>
                  <div className="mt-0.5 font-mono text-base font-bold text-[#9A5A06] tabular-nums">
                    {qualityReport.missing_strength_count.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl border border-[#E2E8EE] bg-[#F8FAFC] p-3">
                  <div className="text-[11px] text-[#4F6273]">Discontinued</div>
                  <div className="mt-0.5 font-mono text-base font-bold text-[#A62626] tabular-nums">
                    {qualityReport.discontinued_count.toLocaleString()}
                  </div>
                </div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-[#E2E8EE]">
                <table className="w-full min-w-[460px] text-left text-xs">
                  <thead className="bg-[#F5F8FA] text-[11px] font-semibold text-[#4F6273]">
                    <tr>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2 text-right">Records</th>
                      <th className="px-3 py-2">Last updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E9EFF3]">
                    {qualityReport.source_counts.map((s) => (
                      <tr key={s.source_name}>
                        <td className="px-3 py-2 font-medium text-[#0F1F2E]">{s.source_name}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-[#0F1F2E] tabular-nums">
                          {s.record_count.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-[#4F6273]">
                          {s.last_updated ? s.last_updated.slice(0, 10) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] leading-relaxed text-[#4F6273]">
                Missing manufacturer: <strong className="text-[#0F1F2E]">{qualityReport.missing_manufacturer_count.toLocaleString()}</strong> ·{' '}
                Missing ingredients: <strong className="text-[#0F1F2E]">{qualityReport.missing_ingredient_count.toLocaleString()}</strong> ·{' '}
                Interaction rules: <strong className="text-[#0F1F2E]">{qualityReport.interaction_rules_total}</strong> ({qualityReport.interaction_rules_by_evidence.ESTABLISHED_CLINICAL} established clinical, {qualityReport.interaction_rules_by_evidence.MODERATE_CLINICAL} clinical caution, {qualityReport.interaction_rules_by_evidence.RESEARCH_ASSOCIATION} research association).
              </p>
            </div>
          ) : null}
        </section>
      )}

      {importMessage && (
        <div
          className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-sm ${
            importMessage.type === 'ok'
              ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#1F4A3A]'
              : 'border-[#EBC4C4] bg-[#FDF3F3] text-[#7F1D1D]'
          }`}
        >
          {importMessage.type === 'ok' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F4E]" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
          )}
          <span className="text-xs font-medium">{importMessage.text}</span>
        </div>
      )}

      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-xl bg-[#E8EEF2] p-1">
          <button
            type="button"
            onClick={() => setCatalogMode('live')}
            className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              catalogMode === 'live'
                ? 'bg-white text-[#0F1F2E] shadow-xs'
                : 'text-[#4F6273] hover:text-[#0F1F2E]'
            }`}
          >
            Live catalog ({(stats?.total_medicines ?? 250889).toLocaleString()})
          </button>
          <button
            type="button"
            onClick={() => setCatalogMode('anakin')}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              catalogMode === 'anakin'
                ? 'bg-white text-[#0B6E75] shadow-xs'
                : 'text-[#4F6273] hover:text-[#0F1F2E]'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>Tata 1mg Lookup</span>
          </button>
          <button
            type="button"
            onClick={() => setCatalogMode('drugdb')}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              catalogMode === 'drugdb'
                ? 'bg-white text-[#0B6E75] shadow-xs'
                : 'text-[#4F6273] hover:text-[#0F1F2E]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>DrugDB India</span>
          </button>
        </div>
      </div>

      {catalogMode === 'anakin' ? (
        <AnakinProductLookup />
      ) : catalogMode === 'drugdb' ? (
        <DrugDbExplorer />
      ) : (
        <>
      {/* Search & Therapeutic Class Filter Row */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedClass('ALL');
            }}
            placeholder="Search brand, active ingredient, or manufacturer..."
            className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] shadow-[0_1px_2px_rgba(15,31,46,0.03)] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
          />
        </div>

        {classOptions.length > 0 && (
          <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-[#E8EEF2] p-1">
            <button
              type="button"
              onClick={() => setSelectedClass('ALL')}
              className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedClass === 'ALL'
                  ? 'bg-white text-[#0F1F2E] shadow-xs'
                  : 'text-[#4F6273] hover:text-[#0F1F2E]'
              }`}
            >
              All classes
            </button>
            {classOptions.map((cls) => (
              <button
                key={cls}
                type="button"
                onClick={() => setSelectedClass(cls)}
                className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedClass === cls
                    ? 'bg-white text-[#08585E] shadow-xs'
                    : 'text-[#4F6273] hover:text-[#0F1F2E]'
                }`}
              >
                {cls}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* High-Density Clinical Table */}
      <div className="surface-card overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[780px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[#E2E8EE] bg-[#F5F8FA] text-[11px] font-semibold uppercase tracking-wide text-[#4F6273]">
              <th className="px-4 py-3.5">Brand name</th>
              <th className="px-4 py-3.5">Composition</th>
              <th className="px-4 py-3.5">Active molecules</th>
              <th className="px-4 py-3.5">Form</th>
              <th className="px-4 py-3.5">Manufacturer</th>
              <th className="px-4 py-3.5">Class</th>
              {query.trim() && <th className="px-4 py-3.5 text-right">Match</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E9EFF3]">
            {loading && !data ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-sm text-[#4F6273]">
                  Loading catalog...
                </td>
              </tr>
            ) : filteredItems.length > 0 ? (
              filteredItems.map((item) => (
                <tr key={item.id} className="transition-colors hover:bg-[#F3F8F9]">
                  <td className="px-4 py-3.5 font-semibold text-[#0F1F2E] whitespace-nowrap">
                    <span>{item.brand_name}</span>
                    {item.is_discontinued && (
                      <span className="ml-2 text-[10px] font-semibold text-[#A62626]">Discontinued</span>
                    )}
                  </td>
                  <td className="max-w-[260px] px-4 py-3.5 text-xs text-[#334659]">
                    {item.generic_name}
                  </td>
                  <td className="px-4 py-3.5 font-mono text-xs font-medium text-[#0B6E75]">
                    {item.active_ingredients.split('|').join(' · ')}
                  </td>
                  <td className="px-4 py-3.5 text-xs text-[#4F6273] whitespace-nowrap">
                    {item.dosage_form}
                  </td>
                  <td className="px-4 py-3.5 text-xs text-[#4F6273] whitespace-nowrap">
                    {item.manufacturer || 'Not listed'}
                  </td>
                  <td className="px-4 py-3.5 text-xs text-[#4F6273] whitespace-nowrap">
                    <span>{item.therapeutic_class}</span>
                    {item.source_name && (
                      <div className="text-[10px] text-[#64748B]">{item.source_name}</div>
                    )}
                  </td>
                  {query.trim() && (
                    <td className="px-4 py-3.5 text-right font-mono text-xs font-semibold text-[#0F1F2E] tabular-nums whitespace-nowrap">
                      {item.match_score.toFixed(0)}%
                    </td>
                  )}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-sm text-[#4F6273]">
                  No medicines matched “{query || selectedClass}”. Try searching by brand name or active ingredient (e.g., paracetamol, amoxicillin, warfarin).
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {data && (
        <p className="text-xs text-[#4F6273]">
          Showing <span className="font-mono font-semibold text-[#0F1F2E] tabular-nums">{filteredItems.length.toLocaleString()}</span> of{' '}
          <span className="font-mono font-semibold text-[#0F1F2E] tabular-nums">{data.total_matches.toLocaleString()}</span> matching entries.
        </p>
      )}
        </>
      )}
    </div>
  );
}
