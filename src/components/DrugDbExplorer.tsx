import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  DrugDbInteractionsResponse,
  DrugDbProductDetail,
  DrugDbSearchItem,
  DrugDbSearchResponse,
  DrugDbStatusResponse,
} from '../types';

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function DrugDbExplorer() {
  const [status, setStatus] = useState<DrugDbStatusResponse | null>(null);
  const [query, setQuery] = useState('dolo 650');
  const [inField, setInField] = useState<'name' | 'use' | 'side_effect'>('name');
  const [kindFilter, setKindFilter] = useState<'all' | 'drug' | 'otc'>('all');
  const [searchData, setSearchData] = useState<DrugDbSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [selectedProduct, setSelectedProduct] = useState<DrugDbProductDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [showRawDetail, setShowRawDetail] = useState(false);

  const [interactionBasket, setInteractionBasket] = useState<Array<{ product_id: string; name: string }>>([]);
  const [interactionResult, setInteractionResult] = useState<DrugDbInteractionsResponse | null>(null);
  const [checkingInteractions, setCheckingInteractions] = useState(false);
  const [interactionError, setInteractionError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/drugdb/status', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DrugDbStatusResponse | null) => {
        if (data) setStatus(data);
      })
      .catch(() => {
        // Ignore abort on unmount
      });
    return () => controller.abort();
  }, []);

  // Debounced search-as-you-type (250ms) with AbortController per DrugDB performance guidance
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchData(null);
      setSearchError(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const sp = new URLSearchParams();
        sp.set('q', trimmed);
        sp.set('limit', '12');
        if (inField !== 'name') sp.set('in', inField);
        if (kindFilter !== 'all') sp.set('type', kindFilter);

        const resp = await fetch(`/api/v1/drugdb/search?${sp.toString()}`, {
          signal: controller.signal,
        });
        const json = await resp.json();
        if (!resp.ok) {
          setSearchError(json?.error || 'Could not search DrugDB.');
          setSearchData(null);
          return;
        }
        setSearchData(json as DrugDbSearchResponse);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setSearchError('Network error while contacting DrugDB.');
      } finally {
        setSearching(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, inField, kindFilter]);

  const handleOpenProduct = async (productId: string) => {
    setLoadingDetail(true);
    setDetailError(null);
    setSelectedProduct(null);
    setShowRawDetail(false);
    try {
      const resp = await fetch(`/api/v1/drugdb/products/${encodeURIComponent(productId)}`);
      const json = await resp.json();
      if (!resp.ok) {
        setDetailError(json?.error || 'Could not load product details.');
        return;
      }
      setSelectedProduct(json as DrugDbProductDetail);
    } catch {
      setDetailError('Network error while loading product details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const toggleBasket = (item: DrugDbSearchItem) => {
    setInteractionResult(null);
    setInteractionError(null);
    setInteractionBasket((prev) => {
      const exists = prev.some((p) => p.product_id === item.product_id);
      if (exists) return prev.filter((p) => p.product_id !== item.product_id);
      if (prev.length >= 10) return prev;
      return [...prev, { product_id: item.product_id, name: item.name }];
    });
  };

  const handleCheckInteractions = async () => {
    if (interactionBasket.length < 2) return;
    setCheckingInteractions(true);
    setInteractionError(null);
    setInteractionResult(null);
    try {
      const resp = await fetch('/api/v1/drugdb/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product_ids: interactionBasket.map((p) => p.product_id),
        }),
      });
      const json = await resp.json();
      if (!resp.ok) {
        setInteractionError(json?.error || 'Unable to check interactions via DrugDB.');
        return;
      }
      setInteractionResult(json as DrugDbInteractionsResponse);
    } catch {
      setInteractionError('Network error while checking interactions.');
    } finally {
      setCheckingInteractions(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
              DrugDB India live catalogue
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#4F6273]">
              Live Indian medicine search via <span className="font-mono text-[#0F1F2E]">drugdb.in/v1</span> with stable <span className="font-mono text-[#0F1F2E]">DDID</span> codes, NLEM 2022 status, government ceiling prices, and 1-hour ETag-cached product details.
            </p>
          </div>
          {status && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                status.key_configured
                  ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#1F4A3A]'
                  : 'border-[#C6DCE0] bg-[#EBF4F5] text-[#08585E]'
              }`}
            >
              {status.key_configured ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-[#0E6F4E]" />
              ) : (
                <Info className="h-3.5 w-3.5 text-[#0B6E75]" />
              )}
              <span>{status.key_configured ? 'API key active' : 'Public mode (no key)'}</span>
            </span>
          )}
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search medicine name, use, or side effect (e.g., dolo 650, fever, augmentin)..."
              className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-9 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
            />
            {searching && (
              <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#0B6E75]" />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Search field"
              value={inField}
              onChange={(e) => setInField(e.target.value as 'name' | 'use' | 'side_effect')}
              className="min-h-[42px] rounded-xl border border-[#D4DFE6] bg-white px-3 text-xs font-medium text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
            >
              <option value="name">Search by name</option>
              <option value="use">Search by use</option>
              <option value="side_effect">Search by side effect</option>
            </select>

            <div className="inline-flex items-center gap-1 rounded-xl bg-[#E8EEF2] p-1">
              {(['all', 'drug', 'otc'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter(k)}
                  className={`min-h-[34px] rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                    kindFilter === k
                      ? 'bg-white text-[#0F1F2E] shadow-xs'
                      : 'text-[#4F6273] hover:text-[#0F1F2E]'
                  }`}
                >
                  {k === 'all' ? 'All' : k === 'drug' ? 'Drug' : 'OTC'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* DrugDB Honesty & Verification Banners (always shown when flagged by API!) */}
        {searchData && (
          searchData.fuzzy ||
          searchData.searched_as ||
          searchData.unit_ignored ||
          searchData.ignored.length > 0 ||
          searchData.limited_by_plan.length > 0
        ) && (
          <div className="space-y-2">
            {searchData.fuzzy && (
              <div className="flex items-start gap-2 rounded-xl border border-[#E6CE9D] bg-[#FBF2DF] px-3.5 py-2.5 text-xs text-[#78350F]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
                <span>
                  <strong>Typo match (fuzzy):</strong> No exact match was found for “{searchData.query}”. Confirm the exact medicine name and strength carefully.
                </span>
              </div>
            )}
            {searchData.searched_as && (
              <div className="flex items-start gap-2 rounded-xl border border-[#C6DCE0] bg-[#EBF4F5] px-3.5 py-2 text-xs text-[#08585E]">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Spacing adjusted: searched as <strong className="font-mono">{searchData.searched_as}</strong>.
                </span>
              </div>
            )}
            {searchData.unit_ignored && (
              <div className="flex items-start gap-2 rounded-xl border border-[#E6CE9D] bg-[#FEF3C7] px-3.5 py-2.5 text-xs text-[#78350F]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
                <span>
                  <strong>Strength unit ignored:</strong> Product names matched by number only. Verify the exact unit (mcg vs mg vs g) before relying on this result.
                </span>
              </div>
            )}
            {searchData.ignored.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-[#E6CE9D] bg-[#FDF8EE] px-3.5 py-2.5 text-xs text-[#78350F]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
                <span>
                  <strong>Dosage-form words ignored:</strong>{' '}
                  <span className="font-mono">{searchData.ignored.join(', ')}</span>. Returned products are not confirmed to have that form.
                </span>
              </div>
            )}
            {searchData.limited_by_plan.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-[#DCE5EA] bg-[#F8FAFC] px-3.5 py-2 text-xs text-[#4F6273]">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Some fields are omitted by the current DrugDB plan ({searchData.limited_by_plan.join(', ')}). Absent does not mean none.
                </span>
              </div>
            )}
          </div>
        )}

        {searchError && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3.5 text-xs text-[#7F1D1D]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
            <span className="font-medium">{searchError}</span>
          </div>
        )}

        {/* Beta Interaction Check Tray */}
        {interactionBasket.length > 0 && (
          <div className="rounded-xl border border-[#C6DCE0] bg-[#F2F8F9] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#0F1F2E]">
                DrugDB Interaction Check <span className="font-normal text-[#526476]">(Beta · advisory only)</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={interactionBasket.length < 2 || checkingInteractions}
                  onClick={() => void handleCheckInteractions()}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#0B6E75] px-3 text-xs font-semibold text-white hover:bg-[#08585E] disabled:opacity-50 cursor-pointer"
                >
                  {checkingInteractions ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                  <span>Check {interactionBasket.length} products</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInteractionBasket([]);
                    setInteractionResult(null);
                    setInteractionError(null);
                  }}
                  className="text-xs text-[#526476] hover:text-[#0F1F2E] cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {interactionBasket.map((b) => (
                <span
                  key={b.product_id}
                  className="inline-flex items-center gap-1 rounded-md border border-[#CBDCE0] bg-white px-2 py-1 text-[11px] font-medium text-[#0F1F2E]"
                >
                  {b.name}
                  <button
                    type="button"
                    aria-label={`Remove ${b.name}`}
                    onClick={() =>
                      setInteractionBasket((prev) => prev.filter((x) => x.product_id !== b.product_id))
                    }
                    className="text-[#64748B] hover:text-[#A62626] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            {interactionError && (
              <p className="text-xs font-medium text-[#991B1B]">{interactionError}</p>
            )}
            {interactionResult && (
              <pre className="max-h-64 overflow-auto rounded-lg border border-[#DCE5EB] bg-white p-3 font-mono text-[11px] text-[#1E293B]">
                {JSON.stringify(interactionResult, null, 2)}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Search Results Table */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className={`surface-card overflow-x-auto rounded-2xl ${selectedProduct || loadingDetail || detailError ? 'xl:col-span-7' : 'xl:col-span-12'}`}>
          <table className="w-full min-w-[660px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#E2E8EE] bg-[#F5F8FA] text-[11px] font-semibold uppercase tracking-wide text-[#4F6273]">
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Composition</th>
                <th className="px-4 py-3">Manufacturer</th>
                <th className="px-4 py-3 text-right">MRP / Ceiling</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E9EFF3]">
              {!searchData && searching ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#4F6273]">
                    Searching DrugDB...
                  </td>
                </tr>
              ) : searchData && searchData.results.length > 0 ? (
                searchData.results.map((item) => {
                  const inBasket = interactionBasket.some((b) => b.product_id === item.product_id);
                  return (
                    <tr
                      key={item.product_id}
                      className={`transition-colors hover:bg-[#F3F8F9] ${
                        selectedProduct?.product_id === item.product_id ? 'bg-[#ECF6F7]' : ''
                      }`}
                    >
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => void handleOpenProduct(item.product_id)}
                          className="text-left font-semibold text-[#0F1F2E] hover:text-[#0B6E75] cursor-pointer"
                        >
                          {item.name}
                        </button>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#526476]">
                          <span className="font-mono">{item.product_id}</span>
                          {item.dosage_form && <span>· {item.dosage_form}</span>}
                          {item.essential_medicine && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-[#E8F6EE] px-1.5 py-0.5 font-semibold text-[#0E6F4E]">
                              <ShieldCheck className="h-3 w-3" />
                              NLEM 2022
                            </span>
                          )}
                          {item.rx_required === true && (
                            <span className="rounded bg-[#FBF2DF] px-1.5 py-0.5 font-semibold text-[#854D0E]">
                              Rx
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="max-w-[220px] px-4 py-3 align-top font-mono text-xs text-[#0B6E75]">
                        {item.composition || <span className="font-sans text-[#8494A3]">Unknown</span>}
                      </td>
                      <td className="px-4 py-3 align-top text-xs text-[#4F6273]">
                        <div>{item.manufacturer || 'Unknown'}</div>
                        {item.packaging && (
                          <div className="text-[11px] text-[#64748B]">{item.packaging}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-right text-xs whitespace-nowrap">
                        {item.mrp !== null ? (
                          <div className="font-mono font-semibold text-[#0F1F2E]">
                            ₹{item.mrp.toFixed(2)}
                          </div>
                        ) : (
                          <div className="text-[#8494A3]">—</div>
                        )}
                        {item.ceiling_price && (
                          <div className="text-[10px] text-[#0E6F4E]">
                            Cap ₹{item.ceiling_price.price.toFixed(2)}/{item.ceiling_price.per}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleOpenProduct(item.product_id)}
                            className="rounded-lg border border-[#CBDCE0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F1F2E] hover:border-[#0B6E75] hover:text-[#0B6E75] cursor-pointer"
                          >
                            Details
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleBasket(item)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                              inBasket
                                ? 'border-[#0B6E75] bg-[#0B6E75] text-white'
                                : 'border-[#CBDCE0] bg-white text-[#334659] hover:border-[#0B6E75]'
                            }`}
                          >
                            <Plus className="h-3 w-3" />
                            <span>{inBasket ? 'Added' : 'Check'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#4F6273]">
                    {query.trim()
                      ? `No DrugDB results found for “${query.trim()}”.`
                      : 'Start typing a medicine name, use, or side effect to search DrugDB.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {searchData && (
            <div className="border-t border-[#E9EFF3] px-4 py-2.5 text-[11px] text-[#526476]">
              Showing <strong className="font-mono text-[#0F1F2E]">{searchData.results.length}</strong> of{' '}
              <strong className="font-mono text-[#0F1F2E]">{searchData.total.toLocaleString()}</strong> results
              {searchData.max_results ? ` (first ${searchData.max_results} accessible on current mode)` : ''}.
            </div>
          )}
        </div>

        {/* Product Detail Panel (ETag-cached on server) */}
        {(selectedProduct || loadingDetail || detailError) && (
          <aside className="surface-card rounded-2xl p-5 space-y-4 xl:col-span-5">
            {loadingDetail ? (
              <div className="flex items-center gap-2 py-10 text-xs text-[#4F6273]">
                <Loader2 className="h-4 w-4 animate-spin text-[#0B6E75]" />
                <span>Loading DrugDB product details...</span>
              </div>
            ) : detailError ? (
              <div className="flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
                <span>{detailError}</span>
              </div>
            ) : selectedProduct ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#0F1F2E]">
                      {selectedProduct.name}
                    </h3>
                    <p className="mt-0.5 font-mono text-[11px] text-[#526476]">
                      {selectedProduct.product_id}
                      {selectedProduct.status ? ` · ${selectedProduct.status}` : ''}
                      {selectedProduct.cached
                        ? selectedProduct.revalidated
                          ? ' · ETag verified'
                          : ' · Cached (1h)'
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close details"
                    onClick={() => setSelectedProduct(null)}
                    className="rounded-lg p-1 text-[#64748B] hover:bg-[#E8EEF2] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {selectedProduct.image_urls.length > 0 && isSafeHttpUrl(selectedProduct.image_urls[0]) && (
                  <img
                    src={selectedProduct.image_urls[0]}
                    alt={selectedProduct.name}
                    referrerPolicy="no-referrer"
                    className="h-28 w-28 rounded-xl border border-[#E2E8EE] bg-white object-contain p-1.5"
                  />
                )}

                <dl className="grid grid-cols-1 gap-2 text-xs">
                  {selectedProduct.composition && (
                    <div>
                      <dt className="text-[#64748B]">Composition</dt>
                      <dd className="font-mono font-medium text-[#0B6E75]">{selectedProduct.composition}</dd>
                    </div>
                  )}
                  {selectedProduct.primary_use && (
                    <div>
                      <dt className="text-[#64748B]">Primary use</dt>
                      <dd className="text-[#0F1F2E]">{selectedProduct.primary_use}</dd>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <dt className="text-[#64748B]">Manufacturer</dt>
                      <dd className="text-[#0F1F2E]">{selectedProduct.manufacturer || 'Unknown'}</dd>
                    </div>
                    <div>
                      <dt className="text-[#64748B]">Packaging</dt>
                      <dd className="text-[#0F1F2E]">{selectedProduct.packaging || 'Unknown'}</dd>
                    </div>
                  </div>
                  {selectedProduct.essential_medicine && (
                    <div>
                      <dt className="text-[#64748B]">Essential medicine</dt>
                      <dd className="font-semibold text-[#0E6F4E]">{selectedProduct.essential_medicine}</dd>
                    </div>
                  )}
                  {selectedProduct.ceiling_price && (
                    <div className="rounded-xl border border-[#BFE3D5] bg-[#F2FAF6] p-3">
                      <dt className="font-semibold text-[#0E6F4E]">Government ceiling price</dt>
                      <dd className="mt-1 text-[#1F4A3A] space-y-0.5">
                        <div className="font-mono font-bold">
                          ₹{selectedProduct.ceiling_price.price.toFixed(2)} / {selectedProduct.ceiling_price.per}
                          {selectedProduct.ceiling_price.pack_price !== null
                            ? ` (Pack: ₹${selectedProduct.ceiling_price.pack_price.toFixed(2)})`
                            : ''}
                          {!selectedProduct.ceiling_price.gst_included ? ' · excl. GST' : ''}
                        </div>
                        {selectedProduct.ceiling_price.order && (
                          <div className="text-[11px]">
                            Order {selectedProduct.ceiling_price.order}
                            {selectedProduct.ceiling_price.effective_from
                              ? ` · effective ${selectedProduct.ceiling_price.effective_from}`
                              : ''}
                          </div>
                        )}
                      </dd>
                    </div>
                  )}
                </dl>

                {selectedProduct.details && (
                  <div className="border-t border-[#E2E8EE] pt-3">
                    <button
                      type="button"
                      onClick={() => setShowRawDetail((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#334659] hover:text-[#0B6E75] cursor-pointer"
                    >
                      <span>Additional product details (JSON)</span>
                      {showRawDetail ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                    {showRawDetail && (
                      <pre className="mt-2 max-h-72 overflow-auto rounded-lg border border-[#DCE5EB] bg-[#F8FAFC] p-3 font-mono text-[11px] leading-relaxed text-[#1E293B]">
                        {JSON.stringify(selectedProduct.details, null, 2)}
                      </pre>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-[#64748B]">
                  In DrugDB, an absent field means <strong>unknown</strong>, never “none”. Always confirm official ceiling-price orders and clinical advice before acting.
                </p>
              </>
            ) : null}
          </aside>
        )}
      </div>
    </div>
  );
}
