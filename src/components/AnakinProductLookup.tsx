import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Package,
  Search,
  Star,
} from 'lucide-react';
import type { AnakinProductSummary, AnakinStatusResponse } from '../types';

const EXAMPLE_SLUG =
  'inlife-vitamin-d3-5000-iu-cholecalciferol-softgel-capsule-with-coconut-oil-men-women-otc371596';

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function AnakinProductLookup() {
  const [status, setStatus] = useState<AnakinStatusResponse | null>(null);
  const [slugInput, setSlugInput] = useState('');
  const [includeRaw, setIncludeRaw] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AnakinProductSummary | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/anakin/status', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AnakinStatusResponse | null) => {
        if (data) setStatus(data);
      })
      .catch(() => {
        // Ignore transient status fetch cancellation
      });
    return () => controller.abort();
  }, []);

  const handleLookup = async (e?: FormEvent, overrideSlug?: string) => {
    if (e) e.preventDefault();
    const targetSlug = (overrideSlug ?? slugInput).trim();
    if (!targetSlug) {
      setError('Enter a Tata 1mg product slug or 1mg.com URL.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);
    setShowRaw(false);

    try {
      const resp = await fetch('/api/v1/anakin/tmg-product', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: targetSlug, raw: includeRaw }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data?.error || 'Could not fetch product details.');
        return;
      }
      setResult(data as AnakinProductSummary);
    } catch {
      setError('Network error while contacting the lookup service.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
            Tata 1mg product lookup
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#4F6273]">
            Fetch live medicine or supplement details by Tata 1mg slug or product URL through the server-side Anakin Wire integration (<span className="font-mono text-[#0F1F2E]">tmg_product_by_slug</span>).
          </p>
        </div>

        {status && (
          <div
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              status.configured
                ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#1F4A3A]'
                : 'border-[#EBD6B2] bg-[#FDF8EE] text-[#7A4B0B]'
            }`}
          >
            {status.configured ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[#0E6F4E]" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 text-[#9A5A06]" />
            )}
            <span>{status.configured ? 'Connected on server' : 'API key not set'}</span>
          </div>
        )}
      </div>

      {status && !status.configured && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#EBD6B2] bg-[#FDF8EE] p-3.5 text-xs text-[#6B4209]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
          <p className="leading-relaxed">
            {status.message} Requests are only executed on the server so your key is never exposed to the browser.
          </p>
        </div>
      )}

      <form onSubmit={(e) => void handleLookup(e)} className="space-y-3">
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
            <input
              type="text"
              value={slugInput}
              onChange={(e) => setSlugInput(e.target.value)}
              placeholder="Paste Tata 1mg slug or https://www.1mg.com/otc/... URL"
              className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Package className="h-4 w-4" />}
            <span>Fetch details</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#4F6273]">
          <button
            type="button"
            onClick={() => {
              setSlugInput(EXAMPLE_SLUG);
              setError(null);
            }}
            className="font-medium text-[#0B6E75] hover:underline cursor-pointer"
          >
            Fill example slug (Inlife Vitamin D3 5000 IU)
          </button>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeRaw}
              onChange={(e) => setIncludeRaw(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#CBDCE0] text-[#0B6E75] focus:ring-[#0B6E75]"
            />
            <span>Include raw response JSON</span>
          </label>
        </div>
      </form>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3.5 text-xs text-[#7F1D1D]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
          <span className="font-medium leading-relaxed">{error}</span>
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-[#DCE5EB] bg-[#F9FBFD] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            {result.images.length > 0 && isSafeHttpUrl(result.images[0]) && (
              <img
                src={result.images[0]}
                alt={result.name || result.slug}
                referrerPolicy="no-referrer"
                className="h-24 w-24 shrink-0 rounded-xl border border-[#E2E8EE] bg-white object-contain p-1.5"
              />
            )}

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="font-display text-base font-bold text-[#0F1F2E]">
                  {result.name || result.slug}
                </h3>
                {result.cached && (
                  <span className="rounded-md bg-[#E8EEF2] px-2 py-0.5 text-[11px] font-medium text-[#334659]">
                    Cached (15m)
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#4F6273]">
                {result.manufacturer && (
                  <span>
                    Manufacturer:{' '}
                    <strong className="font-semibold text-[#0F1F2E]">{result.manufacturer}</strong>
                  </span>
                )}
                {result.dosage_form && (
                  <span>
                    Form: <strong className="font-semibold text-[#0F1F2E]">{result.dosage_form}</strong>
                  </span>
                )}
                {result.pack_size && (
                  <span>
                    Pack: <strong className="font-semibold text-[#0F1F2E]">{result.pack_size}</strong>
                  </span>
                )}
                {result.prescription_required !== null && (
                  <span>
                    {result.prescription_required ? 'Prescription required' : 'OTC / Non-Rx'}
                  </span>
                )}
              </div>

              {result.composition && (
                <p className="pt-1 text-xs text-[#0B6E75] font-mono">
                  Composition: {result.composition}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                {result.discounted_price !== null && (
                  <span className="font-mono text-sm font-bold text-[#0F1F2E]">
                    Price: {String(result.discounted_price)}
                  </span>
                )}
                {result.mrp !== null && (
                  <span className="font-mono text-[#64748B]">MRP: {String(result.mrp)}</span>
                )}
                {result.discount_percent !== null && (
                  <span className="font-semibold text-[#0E6F4E]">
                    Discount: {String(result.discount_percent)}
                  </span>
                )}
                {result.rating !== null && (
                  <span className="inline-flex items-center gap-1 text-[#0F1F2E]">
                    <Star className="h-3.5 w-3.5 fill-[#D97706] text-[#D97706]" />
                    <strong className="font-mono">{result.rating}</strong>
                    {result.rating_count !== null && (
                      <span className="text-[#64748B]">({result.rating_count.toLocaleString()})</span>
                    )}
                  </span>
                )}
              </div>

              {isSafeHttpUrl(result.source_url) && (
                <div className="pt-1">
                  <a
                    href={result.source_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0B6E75] hover:underline"
                  >
                    <span>View on Tata 1mg</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </div>
          </div>

          {result.description && (
            <p className="border-t border-[#E2E8EE] pt-3 text-xs leading-relaxed text-[#334659]">
              {result.description}
            </p>
          )}

          {result.raw_included && result.raw !== null && (
            <div className="border-t border-[#E2E8EE] pt-3">
              <button
                type="button"
                onClick={() => setShowRaw((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#334659] hover:text-[#0B6E75] cursor-pointer"
              >
                <span>Raw API response{result.raw_truncated ? ' (truncated)' : ''}</span>
                {showRaw ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              {showRaw && (
                <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-[#DCE5EB] bg-white p-3 font-mono text-[11px] leading-relaxed text-[#1E293B]">
                  {typeof result.raw === 'string'
                    ? result.raw
                    : JSON.stringify(result.raw, null, 2)}
                </pre>
              )}
            </div>
          )}

          <p className="text-[11px] text-[#64748B]">
            Retrieved {new Date(result.fetched_at).toLocaleString()}. External store listings are informational only and do not modify the verified local catalog or interaction rules.
          </p>
        </div>
      )}
    </section>
  );
}
