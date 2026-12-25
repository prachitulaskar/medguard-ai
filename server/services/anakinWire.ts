const ANAKIN_WIRE_ENDPOINT = 'https://api.anakin.io/v1/wire/task';
const ANAKIN_ACTION = 'tmg_product_by_slug';
const REQUEST_TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;
const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{2,220}$/i;
const ALLOWED_1MG_HOSTS = new Set(['1mg.com', 'www.1mg.com']);
const UNSET_SENTINELS = new Set(['', 'none', 'n/a', 'na', 'null', 'undefined', 'unset', 'blank', '-']);

export interface AnakinStatusResponse {
  configured: boolean;
  endpoint: string;
  action: string;
  message: string;
}

export interface AnakinProductSummary {
  slug: string;
  name: string | null;
  manufacturer: string | null;
  composition: string | null;
  dosage_form: string | null;
  pack_size: string | null;
  mrp: string | number | null;
  discounted_price: string | number | null;
  discount_percent: string | number | null;
  rating: number | null;
  rating_count: number | null;
  prescription_required: boolean | null;
  description: string | null;
  images: string[];
  source_url: string | null;
  fetched_at: string;
  cached: boolean;
  raw_included: boolean;
  raw_truncated: boolean;
  raw: unknown;
}

export class AnakinLookupError extends Error {
  statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'AnakinLookupError';
    this.statusCode = statusCode;
  }
}

interface CacheEntry {
  expiresAtMs: number;
  data: AnakinProductSummary;
}

const productCache = new Map<string, CacheEntry>();

function readOptionalEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (UNSET_SENTINELS.has(trimmed.toLowerCase())) return undefined;
  return trimmed;
}

export function isAnakinConfigured(): boolean {
  return Boolean(readOptionalEnv('ANAKIN_API_KEY'));
}

export function getAnakinStatus(): AnakinStatusResponse {
  const configured = isAnakinConfigured();
  return {
    configured,
    endpoint: ANAKIN_WIRE_ENDPOINT,
    action: ANAKIN_ACTION,
    message: configured
      ? 'Anakin Wire API key is configured on the server for Tata 1mg product lookups.'
      : 'Add ANAKIN_API_KEY in Settings > Secrets to enable live Tata 1mg product lookups.',
  };
}

export function extractAndValidateTmgSlug(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new AnakinLookupError('Please enter a Tata 1mg product slug or 1mg.com URL.', 400);
  }

  let candidate = trimmed;

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AnakinLookupError('The provided URL is not valid.', 400);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AnakinLookupError('Only http/https 1mg.com product URLs are accepted.', 400);
    }
    if (!ALLOWED_1MG_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new AnakinLookupError('Only Tata 1mg (1mg.com) product URLs or slugs are supported.', 400);
    }
    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      throw new AnakinLookupError('The 1mg.com URL does not contain a product slug.', 400);
    }
    candidate = segments[segments.length - 1];
  } else {
    candidate = candidate.replace(/^\/+|\/+$/g, '');
  }

  if (!SLUG_REGEX.test(candidate)) {
    throw new AnakinLookupError(
      'Invalid Tata 1mg slug. Use letters, numbers, and hyphens only (e.g., crocin-650-tablet-otc123456).',
      400,
    );
  }

  return candidate.toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function pickFirstString(records: Array<Record<string, unknown>>, keys: string[]): string | null {
  for (const rec of records) {
    for (const key of keys) {
      const val = rec[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
      if (Array.isArray(val) && val.length > 0) {
        const parts = val
          .map((item) => {
            if (typeof item === 'string') return item.trim();
            const obj = asRecord(item);
            if (!obj) return '';
            const label =
              typeof obj.name === 'string'
                ? obj.name.trim()
                : typeof obj.title === 'string'
                  ? obj.title.trim()
                  : '';
            const strength =
              typeof obj.strength === 'string'
                ? obj.strength.trim()
                : typeof obj.value === 'string'
                  ? obj.value.trim()
                  : '';
            return [label, strength].filter(Boolean).join(' ');
          })
          .filter(Boolean);
        if (parts.length > 0) {
          return parts.join(' + ');
        }
      }
    }
  }
  return null;
}

function pickFirstScalar(
  records: Array<Record<string, unknown>>,
  keys: string[],
): string | number | null {
  for (const rec of records) {
    for (const key of keys) {
      const val = rec[key];
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  return null;
}

function pickFirstNumber(records: Array<Record<string, unknown>>, keys: string[]): number | null {
  for (const rec of records) {
    for (const key of keys) {
      const val = rec[key];
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val === 'string') {
        const num = Number.parseFloat(val);
        if (Number.isFinite(num)) return num;
      }
    }
  }
  return null;
}

function pickFirstBoolean(records: Array<Record<string, unknown>>, keys: string[]): boolean | null {
  for (const rec of records) {
    for (const key of keys) {
      const val = rec[key];
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        if (lower === 'true' || lower === 'yes' || lower === 'required') return true;
        if (lower === 'false' || lower === 'no' || lower === 'not required') return false;
      }
    }
  }
  return null;
}

function safeExternalUrl(value: unknown, restrictTo1mg = false): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (restrictTo1mg && !ALLOWED_1MG_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractImages(records: Array<Record<string, unknown>>): string[] {
  const seen = new Set<string>();
  const images: string[] = [];
  for (const rec of records) {
    for (const key of ['images', 'image_urls', 'imageUrls', 'thumbnails', 'image', 'image_url']) {
      const val = rec[key];
      const candidates: unknown[] = Array.isArray(val) ? val : val ? [val] : [];
      for (const item of candidates) {
        let rawUrl: unknown = item;
        const obj = asRecord(item);
        if (obj) {
          rawUrl = obj.high || obj.medium || obj.url || obj.src || obj.thumbnail;
        }
        const safe = safeExternalUrl(rawUrl);
        if (safe && !seen.has(safe)) {
          seen.add(safe);
          images.push(safe);
          if (images.length >= 6) return images;
        }
      }
    }
  }
  return images;
}

function truncateRawPayload(payload: unknown): { value: unknown; truncated: boolean } {
  const MAX_RAW_CHARS = 40_000;
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length <= MAX_RAW_CHARS) {
      return { value: payload, truncated: false };
    }
    return {
      value: serialized.slice(0, MAX_RAW_CHARS) + '\n... [truncated]',
      truncated: true,
    };
  } catch {
    return { value: String(payload).slice(0, MAX_RAW_CHARS), truncated: true };
  }
}

function collectCandidateRecords(payload: unknown): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  const nestedKeys = ['data', 'result', 'product', 'item', 'output', 'response', 'sku', 'price_info', 'rating'];

  while (queue.length > 0 && records.length < 12) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    const rec = asRecord(current);
    if (!rec) continue;
    records.push(rec);
    for (const key of nestedKeys) {
      if (rec[key] && typeof rec[key] === 'object') {
        queue.push(rec[key]);
      }
    }
  }
  return records;
}

function normalizeTmgProduct(
  payload: unknown,
  slug: string,
  rawIncluded: boolean,
): AnakinProductSummary {
  const records = collectCandidateRecords(payload);

  const name = pickFirstString(records, [
    'name',
    'title',
    'product_name',
    'productName',
    'brand_name',
    'display_name',
  ]);
  const manufacturer = pickFirstString(records, [
    'manufacturer',
    'manufacturer_name',
    'marketer',
    'marketer_name',
    'brand',
    'company',
  ]);
  const composition = pickFirstString(records, [
    'salt_composition',
    'composition',
    'salts',
    'active_ingredients',
    'ingredients',
    'generic_name',
  ]);
  const dosage_form = pickFirstString(records, [
    'dosage_form',
    'pack_form',
    'form',
    'product_form',
    'type',
  ]);
  const pack_size = pickFirstString(records, [
    'pack_size',
    'pack_size_label',
    'packaging',
    'quantity_label',
    'quantity',
    'unit_info',
  ]);
  const mrp = pickFirstScalar(records, ['mrp', 'list_price', 'original_price', 'price_mrp']);
  const discounted_price = pickFirstScalar(records, [
    'discounted_price',
    'discount_price',
    'sale_price',
    'selling_price',
    'price',
  ]);
  const discount_percent = pickFirstScalar(records, [
    'discount_percent',
    'discount_percentage',
    'discount',
  ]);
  const rating = pickFirstNumber(records, ['rating', 'average_rating', 'avg_rating', 'stars']);
  const rating_count = pickFirstNumber(records, [
    'rating_count',
    'total_ratings',
    'review_count',
    'ratings_count',
  ]);
  const prescription_required = pickFirstBoolean(records, [
    'prescription_required',
    'rx_required',
    'is_rx',
    'requires_prescription',
  ]);
  const description = pickFirstString(records, [
    'short_description',
    'description',
    'introduction',
    'uses',
    'summary',
    'highlights',
  ]);

  let sourceUrl: string | null = null;
  for (const rec of records) {
    for (const key of ['url', 'product_url', 'link', 'canonical_url']) {
      const safe = safeExternalUrl(rec[key], true);
      if (safe) {
        sourceUrl = safe;
        break;
      }
    }
    if (sourceUrl) break;
  }
  if (!sourceUrl) {
    sourceUrl = /-otc\d+$/i.test(slug)
      ? `https://www.1mg.com/otc/${encodeURIComponent(slug)}`
      : `https://www.1mg.com/drugs/${encodeURIComponent(slug)}`;
  }

  const rawResult = rawIncluded
    ? truncateRawPayload(payload)
    : { value: null, truncated: false };

  return {
    slug,
    name,
    manufacturer,
    composition,
    dosage_form,
    pack_size,
    mrp,
    discounted_price,
    discount_percent,
    rating,
    rating_count,
    prescription_required,
    description,
    images: extractImages(records),
    source_url: sourceUrl,
    fetched_at: new Date().toISOString(),
    cached: false,
    raw_included: rawIncluded,
    raw_truncated: rawResult.truncated,
    raw: rawResult.value,
  };
}

function setCachedProduct(key: string, data: AnakinProductSummary): void {
  if (productCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = productCache.keys().next().value;
    if (oldestKey) productCache.delete(oldestKey);
  }
  productCache.set(key, {
    expiresAtMs: Date.now() + CACHE_TTL_MS,
    data,
  });
}

export async function lookupTata1mgProductBySlug(
  input: string,
  options: { raw?: boolean } = {},
): Promise<AnakinProductSummary> {
  const slug = extractAndValidateTmgSlug(input);
  const raw = options.raw ?? true;
  const cacheKey = `${slug}::${raw ? 'raw' : 'parsed'}`;

  const cached = productCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { ...cached.data, cached: true };
  }

  const apiKey = readOptionalEnv('ANAKIN_API_KEY');
  if (!apiKey) {
    throw new AnakinLookupError(
      'Anakin Wire API key is not configured. Add ANAKIN_API_KEY in Settings > Secrets and try again.',
      503,
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(ANAKIN_WIRE_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: ANAKIN_ACTION,
        params: {
          slug,
          raw,
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AnakinLookupError('Tata 1mg lookup timed out. Please try again.', 504);
    }
    throw new AnakinLookupError('Could not reach the Anakin Wire API service.', 502);
  } finally {
    clearTimeout(timeout);
  }

  let bodyText = '';
  try {
    bodyText = await response.text();
  } catch {
    throw new AnakinLookupError('Failed to read the response from Anakin Wire API.', 502);
  }

  let parsedBody: unknown = null;
  if (bodyText) {
    try {
      parsedBody = JSON.parse(bodyText);
    } catch {
      parsedBody = bodyText;
    }
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new AnakinLookupError(
        'Anakin Wire API rejected the request. Check that ANAKIN_API_KEY is valid in Settings > Secrets.',
        502,
      );
    }
    if (response.status === 402) {
      throw new AnakinLookupError(
        'Anakin Wire API credit balance is exhausted. Check your account credits.',
        402,
      );
    }
    if (response.status === 404) {
      throw new AnakinLookupError(
        `No Tata 1mg product was found for slug "${slug}".`,
        404,
      );
    }
    if (response.status === 429) {
      throw new AnakinLookupError(
        'Anakin Wire API rate limit reached. Please wait a moment and try again.',
        429,
      );
    }
    throw new AnakinLookupError(
      `Anakin Wire API returned an error (HTTP ${response.status}).`,
      502,
    );
  }

  const normalized = normalizeTmgProduct(parsedBody, slug, raw);
  setCachedProduct(cacheKey, normalized);
  return normalized;
}
