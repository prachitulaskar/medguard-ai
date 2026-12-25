import type {
  DrugDbCeilingPrice,
  DrugDbInteractionsResponse,
  DrugDbMatchResponse,
  DrugDbProductDetail,
  DrugDbSearchItem,
  DrugDbSearchResponse,
  DrugDbStatusResponse,
} from '../../src/types.ts';

const DRUGDB_BASE = 'https://drugdb.in/v1';
const REQUEST_TIMEOUT_MS = 10_000;
const PRODUCT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour per DrugDB Cache-Control guidance
const PRODUCT_CACHE_MAX_ENTRIES = 200;
const PRODUCT_ID_REGEX = /^DD[A-Z0-9_-]{2,40}$/i;
const UNSET_SENTINELS = new Set(['', 'none', 'n/a', 'na', 'null', 'undefined', 'unset', 'blank', '-']);

export class DrugDbError extends Error {
  statusCode: number;
  retryAfterSeconds?: number;
  code?: string;

  constructor(message: string, statusCode: number, options?: { retryAfterSeconds?: number; code?: string }) {
    super(message);
    this.name = 'DrugDbError';
    this.statusCode = statusCode;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.code = options?.code;
  }
}

interface CachedProduct {
  data: DrugDbProductDetail;
  etag: string | null;
  expiresAtMs: number;
}

const productCache = new Map<string, CachedProduct>();

function readOptionalEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (UNSET_SENTINELS.has(trimmed.toLowerCase())) return undefined;
  return trimmed;
}

export function isDrugDbKeyConfigured(): boolean {
  return Boolean(readOptionalEnv('DRUGDB_API_KEY'));
}

export function getDrugDbStatus(): DrugDbStatusResponse {
  const hasKey = isDrugDbKeyConfigured();
  return {
    base_url: DRUGDB_BASE,
    key_configured: hasKey,
    mode: hasKey ? 'api_key' : 'public_no_key',
    message: hasKey
      ? 'DrugDB API key is configured on the server (sent via X-Api-Key header).'
      : 'Running on DrugDB public mode (no key required: 400 searches/day, 20 products/day, 60 req/min). Add DRUGDB_API_KEY in Settings > Secrets for higher limits.',
  };
}

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  };
  const apiKey = readOptionalEnv('DRUGDB_API_KEY');
  if (apiKey) {
    headers['X-Api-Key'] = apiKey;
  }
  return headers;
}

function safeImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const obj = body as Record<string, unknown>;
  if (typeof obj.error === 'string') return obj.error;
  if (typeof obj.code === 'string') return obj.code;
  return undefined;
}

function parseErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const obj = body as Record<string, unknown>;
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    if (typeof obj.detail === 'string' && obj.detail.trim()) return obj.detail.trim();
    if (typeof obj.error === 'string' && obj.error.trim()) return `DrugDB error: ${obj.error.trim()}`;
  }
  if (status === 429) return 'DrugDB rate or daily limit reached. Please wait and try again.';
  if (status === 404) return 'Product was not found in DrugDB.';
  if (status === 403) return 'This DrugDB endpoint or field is not enabled on the current plan.';
  return `DrugDB returned an error (HTTP ${status}).`;
}

async function fetchDrugDb(path: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${DRUGDB_BASE}${path}`, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new DrugDbError('DrugDB request timed out. Please try again.', 504);
    }
    throw new DrugDbError('Could not reach DrugDB (drugdb.in).', 502);
  } finally {
    clearTimeout(timeout);
  }
}

function throwForFailedResponse(response: Response, body: unknown): never {
  const retryRaw = response.headers.get('retry-after');
  const retryAfterSeconds = retryRaw ? Number.parseInt(retryRaw, 10) : undefined;
  const code = parseErrorCode(body);
  throw new DrugDbError(parseErrorMessage(body, response.status), response.status, {
    retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
    code,
  });
}

function normalizeCeilingPrice(raw: unknown): DrugDbCeilingPrice | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.price !== 'number') return null;
  return {
    price: obj.price,
    per: typeof obj.per === 'string' ? obj.per : 'unit',
    pack_price: typeof obj.pack_price === 'number' ? obj.pack_price : null,
    currency: typeof obj.currency === 'string' ? obj.currency : 'INR',
    gst_included: typeof obj.gst_included === 'boolean' ? obj.gst_included : false,
    medicine: typeof obj.medicine === 'string' ? obj.medicine : null,
    as_listed: typeof obj.as_listed === 'string' ? obj.as_listed : null,
    order: typeof obj.order === 'string' ? obj.order : null,
    order_date: typeof obj.order_date === 'string' ? obj.order_date : null,
    effective_from: typeof obj.effective_from === 'string' ? obj.effective_from : null,
  };
}

function normalizeSearchItem(raw: unknown): DrugDbSearchItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.product_id !== 'string' || typeof obj.name !== 'string') return null;
  return {
    product_id: obj.product_id,
    kind: typeof obj.kind === 'string' ? obj.kind : 'drug',
    name: obj.name,
    composition: typeof obj.composition === 'string' ? obj.composition : null,
    dosage_form: typeof obj.dosage_form === 'string' ? obj.dosage_form : null,
    manufacturer: typeof obj.manufacturer === 'string' ? obj.manufacturer : null,
    packaging: typeof obj.packaging === 'string' ? obj.packaging : null,
    mrp: typeof obj.mrp === 'number' ? obj.mrp : null,
    rx_required: typeof obj.rx_required === 'boolean' ? obj.rx_required : null,
    image: safeImageUrl(obj.image),
    essential_medicine: typeof obj.essential_medicine === 'string' ? obj.essential_medicine : null,
    ceiling_price: normalizeCeilingPrice(obj.ceiling_price),
    dosing_available: typeof obj.dosing_available === 'boolean' ? obj.dosing_available : null,
  };
}

export async function searchDrugDb(params: {
  q: string;
  type?: 'drug' | 'otc';
  inField?: 'name' | 'use' | 'side_effect';
  limit?: number;
  offset?: number;
}): Promise<DrugDbSearchResponse> {
  const sp = new URLSearchParams();
  sp.set('q', params.q.trim());
  if (params.type) sp.set('type', params.type);
  if (params.inField && params.inField !== 'name') sp.set('in', params.inField);
  sp.set('limit', String(Math.min(20, Math.max(1, params.limit ?? 10))));
  if (params.offset && params.offset > 0) sp.set('offset', String(params.offset));

  // Search results are intentionally NOT cached per DrugDB documentation.
  const response = await fetchDrugDb(`/search?${sp.toString()}`, {
    method: 'GET',
    headers: buildHeaders(),
  });

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    throwForFailedResponse(response, body);
  }

  const rawResults = Array.isArray(body.results) ? body.results : [];
  const results = rawResults
    .map(normalizeSearchItem)
    .filter((item): item is DrugDbSearchItem => item !== null);

  return {
    query: typeof body.query === 'string' ? body.query : params.q.trim(),
    total:
      typeof body.total === 'number'
        ? body.total
        : typeof body.products === 'number'
          ? body.products
          : results.length,
    max_results: typeof body.max_results === 'number' ? body.max_results : null,
    offset: typeof body.offset === 'number' ? body.offset : params.offset ?? 0,
    limit: typeof body.limit === 'number' ? body.limit : params.limit ?? 10,
    fuzzy: Boolean(body.fuzzy),
    searched_as: typeof body.searched_as === 'string' ? body.searched_as : null,
    unit_ignored: Boolean(body.unit_ignored),
    ignored: Array.isArray(body.ignored)
      ? body.ignored.filter((x): x is string => typeof x === 'string')
      : [],
    limited_by_plan: Array.isArray(body.limited_by_plan)
      ? body.limited_by_plan.filter((x): x is string => typeof x === 'string')
      : [],
    results,
  };
}

function normalizeProductDetail(raw: Record<string, unknown>, id: string): DrugDbProductDetail {
  const imageUrlsRaw = Array.isArray(raw.image_urls) ? raw.image_urls : raw.image ? [raw.image] : [];
  const image_urls = imageUrlsRaw
    .map(safeImageUrl)
    .filter((u): u is string => Boolean(u))
    .slice(0, 6);

  return {
    product_id: typeof raw.product_id === 'string' ? raw.product_id : id,
    kind: typeof raw.kind === 'string' ? raw.kind : 'drug',
    name: typeof raw.name === 'string' ? raw.name : id,
    status: typeof raw.status === 'string' ? raw.status : null,
    composition: typeof raw.composition === 'string' ? raw.composition : null,
    dosage_form: typeof raw.dosage_form === 'string' ? raw.dosage_form : null,
    manufacturer: typeof raw.manufacturer === 'string' ? raw.manufacturer : null,
    packaging: typeof raw.packaging === 'string' ? raw.packaging : null,
    pack_type: typeof raw.pack_type === 'string' ? raw.pack_type : null,
    quantity: typeof raw.quantity === 'string' || typeof raw.quantity === 'number' ? raw.quantity : null,
    mrp: typeof raw.mrp === 'number' ? raw.mrp : null,
    rx_required: typeof raw.rx_required === 'boolean' ? raw.rx_required : null,
    country_of_origin: typeof raw.country_of_origin === 'string' ? raw.country_of_origin : null,
    primary_use: typeof raw.primary_use === 'string' ? raw.primary_use : null,
    essential_medicine: typeof raw.essential_medicine === 'string' ? raw.essential_medicine : null,
    ceiling_price: normalizeCeilingPrice(raw.ceiling_price),
    dosing_available: typeof raw.dosing_available === 'boolean' ? raw.dosing_available : null,
    limited_by_plan: Array.isArray(raw.limited_by_plan)
      ? raw.limited_by_plan.filter((x): x is string => typeof x === 'string')
      : [],
    image_urls,
    details: raw.details && typeof raw.details === 'object' ? (raw.details as Record<string, unknown>) : null,
    cached: false,
    revalidated: false,
  };
}

function setProductCache(key: string, entry: CachedProduct): void {
  if (productCache.size >= PRODUCT_CACHE_MAX_ENTRIES) {
    const oldest = productCache.keys().next().value;
    if (oldest) productCache.delete(oldest);
  }
  productCache.set(key, entry);
}

export function validateProductId(rawId: string): string {
  const id = rawId.trim();
  if (!PRODUCT_ID_REGEX.test(id)) {
    throw new DrugDbError('Invalid DrugDB product ID format (expected DDID...).', 400);
  }
  return id.toUpperCase();
}

export async function getDrugDbProduct(rawId: string): Promise<DrugDbProductDetail> {
  const id = validateProductId(rawId);
  const existing = productCache.get(id);

  // Serve fresh 1-hour cache without hitting the network.
  if (existing && existing.expiresAtMs > Date.now()) {
    return { ...existing.data, cached: true, revalidated: false };
  }

  // Revalidate stale cache via ETag / If-None-Match when available.
  const extraHeaders: Record<string, string> = {};
  if (existing?.etag) {
    extraHeaders['If-None-Match'] = existing.etag;
  }

  const response = await fetchDrugDb(`/products/${encodeURIComponent(id)}`, {
    method: 'GET',
    headers: buildHeaders(extraHeaders),
  });

  if (response.status === 304 && existing) {
    const refreshed: CachedProduct = {
      ...existing,
      expiresAtMs: Date.now() + PRODUCT_CACHE_TTL_MS,
    };
    setProductCache(id, refreshed);
    return { ...refreshed.data, cached: true, revalidated: true };
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    throwForFailedResponse(response, body);
  }

  const normalized = normalizeProductDetail(body, id);
  setProductCache(id, {
    data: normalized,
    etag: response.headers.get('etag'),
    expiresAtMs: Date.now() + PRODUCT_CACHE_TTL_MS,
  });

  return normalized;
}

export async function matchDrugDbNames(
  items: Array<{ ref: string; name: string }>,
): Promise<DrugDbMatchResponse> {
  const response = await fetchDrugDb('/match', {
    method: 'POST',
    headers: buildHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ items }),
  });

  const body = (await response.json().catch(() => null)) as DrugDbMatchResponse | null;
  if (!response.ok || !body) {
    throwForFailedResponse(response, body);
  }
  return body;
}

export async function checkDrugDbInteractions(params: {
  product_ids: string[];
  patient?: {
    age_years?: number;
    sex?: string;
    weight_kg?: number;
    pregnant?: boolean;
    renal_impairment?: boolean;
    hepatic_impairment?: boolean;
  };
}): Promise<DrugDbInteractionsResponse> {
  const validatedIds = params.product_ids.map(validateProductId);
  const payload: Record<string, unknown> = { product_ids: validatedIds };
  if (params.patient) {
    payload.patient = params.patient;
  }

  const response = await fetchDrugDb('/interactions', {
    method: 'POST',
    headers: buildHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });

  const body = (await response.json().catch(() => null)) as DrugDbInteractionsResponse | null;
  if (!response.ok || !body) {
    throwForFailedResponse(response, body);
  }
  return body;
}
