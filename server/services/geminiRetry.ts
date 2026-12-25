import type { GoogleGenAI } from '@google/genai';

/**
 * Free-tier Gemini model fallback chain (ordered by capability / default preference).
 * Does not escalate to paid-only models without explicit user opt-in.
 */
export const DEFAULT_FREE_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-helium',
] as const;

/**
 * Shared HTTP options disabling the SDK's hidden 5x exponential backoff (~41s/model),
 * so our fallback router can switch immediately to a healthy backup model.
 */
export const FAST_FAIL_HTTP_OPTIONS = {
  headers: { 'User-Agent': 'aistudio-build' },
  retryOptions: { attempts: 1 },
};

export interface GeminiInteractionResult {
  output_text?: string | null;
  model_used?: string;
}

export interface InteractionFallbackOptions {
  /** Primary model to attempt first (defaults to 'gemini-helium'). */
  primaryModel?: string;
  /** How many extra retry attempts to make on a single model before falling back (default: 0). */
  retriesOnPrimary?: number;
  /** Delay before retrying on the same model (ms). */
  retryDelayMs?: number;
  /** Max time to wait for a single model attempt before switching to fallback (ms). */
  perAttemptTimeoutMs?: number;
  /** Optional delay (ms) after which the next fallback model starts racing in parallel if the primary is still pending. */
  hedgeDelayMs?: number;
  /** Optional log label for server diagnostics (no user data or secrets). */
  label?: string;
}

type RawCreateParams = Parameters<GoogleGenAI['interactions']['create']>[0];
export interface InteractionCreateBody {
  system_instruction?: string;
  input: unknown;
  response_format?: Record<string, unknown>;
  generation_config?: {
    thinking_level?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
    [key: string]: unknown;
  };
  store?: boolean;
  stream?: false;
}

// Per-model cooldown expiry timestamps (epoch ms) so exhausted/busy models are skipped immediately.
const modelCooldownUntil = new Map<string, number>();

const DAILY_QUOTA_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const SHORT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000; // 60 seconds
const BUSY_OR_TIMEOUT_COOLDOWN_MS = 30 * 1000; // 30 seconds

function getErrorTextAndCode(err: unknown): { message: string; status: number | null } {
  if (!err || typeof err !== 'object') {
    return { message: String(err ?? ''), status: null };
  }
  const obj = err as { message?: unknown; status?: unknown; statusCode?: unknown; code?: unknown };
  const message = typeof obj.message === 'string' ? obj.message : String(err);
  const rawStatus = obj.status ?? obj.statusCode ?? obj.code;
  const status = typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : null;
  return { message, status };
}

export function isDailyQuotaError(err: unknown): boolean {
  const { message } = getErrorTextAndCode(err);
  return /per day|daily quota|requests per day|retry in \d+\s*h/i.test(message);
}

/**
 * Detects temporary upstream outages / demand spikes / rate limits / transient network issues.
 * Explicitly returns false for configuration, auth, permission, and 4xx validation errors.
 */
export function isTransientGeminiError(err: unknown): boolean {
  const { message, status } = getErrorTextAndCode(err);
  const upper = message.toUpperCase();

  // Never retry or mask credential, permission, or malformed-request errors.
  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('UNAUTHENTICATED') ||
    upper.includes('INVALID_ARGUMENT') ||
    upper.includes('GEMINI_API_KEY IS NOT CONFIGURED') ||
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404
  ) {
    return false;
  }

  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }

  return (
    upper.includes('503') ||
    upper.includes('502') ||
    upper.includes('500') ||
    upper.includes('504') ||
    upper.includes('429') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('RATE LIMIT') ||
    upper.includes('QUOTA') ||
    upper.includes('INTERNAL') ||
    upper.includes('HIGH DEMAND') ||
    upper.includes('OVERLOADED') ||
    upper.includes('TEMPORARILY') ||
    upper.includes('TRY AGAIN LATER') ||
    upper.includes('TIMED OUT') ||
    upper.includes('ECONNRESET') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('EAI_AGAIN') ||
    upper.includes('FETCH FAILED') ||
    upper.includes('SOCKET HANG UP')
  );
}

/**
 * Returns true when an error represents a temporary upstream 5xx / high-demand / timeout outage.
 */
export function isServiceBusyError(err: unknown): boolean {
  const { message, status } = getErrorTextAndCode(err);
  const upper = message.toUpperCase();
  if (status === 503 || status === 502 || status === 504) return true;
  return (
    upper.includes('503') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('HIGH DEMAND') ||
    upper.includes('OVERLOADED') ||
    upper.includes('TEMPORARILY') ||
    upper.includes('TIMED OUT')
  );
}

function recordModelCooldown(model: string, err: unknown): void {
  const { message, status } = getErrorTextAndCode(err);
  const now = Date.now();
  if (isDailyQuotaError(err)) {
    modelCooldownUntil.set(model, now + DAILY_QUOTA_COOLDOWN_MS);
  } else if (status === 429 || /429|RESOURCE_EXHAUSTED|RATE LIMIT/i.test(message)) {
    modelCooldownUntil.set(model, now + SHORT_RATE_LIMIT_COOLDOWN_MS);
  } else {
    modelCooldownUntil.set(model, now + BUSY_OR_TIMEOUT_COOLDOWN_MS);
  }
}

function buildActiveModelChain(primaryModel?: string): string[] {
  const requested = primaryModel?.trim() || DEFAULT_FREE_MODEL_CHAIN[0];
  const allModels = Array.from(new Set([requested, ...DEFAULT_FREE_MODEL_CHAIN]));
  const now = Date.now();

  const healthy = allModels.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  if (healthy.length > 0) {
    return healthy;
  }

  // If every model is in cooldown, still try them ordered by earliest cooldown expiry.
  return [...allModels].sort(
    (a, b) => (modelCooldownUntil.get(a) ?? 0) - (modelCooldownUntil.get(b) ?? 0),
  );
}

function adaptParamsForModel(
  model: string,
  params: InteractionCreateBody,
): RawCreateParams {
  const rawGen = params.generation_config;
  if (model === 'gemini-4-hydrogen' && rawGen && rawGen.thinking_level === 'minimal') {
    return {
      ...params,
      model,
      generation_config: {
        ...rawGen,
        thinking_level: 'low',
      },
    } as RawCreateParams;
  }
  return {
    ...params,
    model,
  } as RawCreateParams;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withAttemptTimeout<T>(promise: Promise<T>, timeoutMs: number, model: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Request to ${model} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  // Prevent unhandled rejection if the losing SDK promise rejects after timeout.
  promise.catch(() => {});

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Executes `ai.interactions.create` with fast failover across the free-tier Gemini model chain
 * and per-model cooldowns so exhausted or overloaded models are skipped immediately.
 * Non-transient errors (e.g., bad key, 400 invalid input) propagate immediately.
 */
export async function createInteractionWithFallback(
  ai: GoogleGenAI,
  params: InteractionCreateBody,
  options: InteractionFallbackOptions = {},
): Promise<GeminiInteractionResult> {
  const models = buildActiveModelChain(options.primaryModel);
  const retriesOnPrimary = options.retriesOnPrimary ?? 0;
  const retryDelayMs = options.retryDelayMs ?? 400;
  const perAttemptTimeoutMs = options.perAttemptTimeoutMs ?? 15000;
  const hedgeDelayMs = options.hedgeDelayMs;
  const label = options.label || 'gemini';

  const runModel = async (model: string): Promise<GeminiInteractionResult> => {
    const requestPayload = adaptParamsForModel(model, params);
    const call = ai.interactions.create(requestPayload) as unknown as Promise<GeminiInteractionResult>;
    const interaction = await withAttemptTimeout(call, perAttemptTimeoutMs, model);
    modelCooldownUntil.delete(model);
    return {
      output_text: interaction.output_text,
      model_used: model,
    };
  };

  // Optional hedged fallback: start model 0; if it is still pending after hedgeDelayMs,
  // race model 1 (and if both fail, continue sequentially to remaining models).
  if (hedgeDelayMs && hedgeDelayMs > 0 && models.length >= 2) {
    const primaryModel = models[0];
    const backupModel = models[1];
    try {
      const winner = await new Promise<GeminiInteractionResult>((resolve, reject) => {
        let settled = false;
        let failedCount = 0;
        let startedBackup = false;
        let lastErr: unknown;
        let hedgeTimer: ReturnType<typeof setTimeout> | undefined;

        const finishResolve = (res: GeminiInteractionResult, isBackup: boolean) => {
          if (settled) return;
          settled = true;
          if (hedgeTimer) clearTimeout(hedgeTimer);
          if (isBackup) {
            console.warn(`[${label}] hedged fallback succeeded via ${res.model_used}`);
          }
          resolve(res);
        };

        const finishReject = (err: unknown, model: string, isBackup: boolean) => {
          if (settled) return;
          if (!isTransientGeminiError(err)) {
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            reject(err);
            return;
          }
          recordModelCooldown(model, err);
          lastErr = err;
          failedCount += 1;
          const totalLaunched = startedBackup ? 2 : 1;
          if (!startedBackup && !isBackup) {
            // Primary failed fast — immediately launch backup without waiting for hedgeTimer
            if (hedgeTimer) clearTimeout(hedgeTimer);
            launchBackup();
            return;
          }
          if (failedCount >= totalLaunched) {
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            reject(lastErr);
          }
        };

        const launchBackup = () => {
          if (settled || startedBackup) return;
          startedBackup = true;
          console.warn(
            `[${label}] hedging ${primaryModel} with ${backupModel} after ${hedgeDelayMs}ms`,
          );
          runModel(backupModel).then(
            (res) => finishResolve(res, true),
            (err) => finishReject(err, backupModel, true),
          );
        };

        hedgeTimer = setTimeout(launchBackup, hedgeDelayMs);
        runModel(primaryModel).then(
          (res) => finishResolve(res, false),
          (err) => finishReject(err, primaryModel, false),
        );
      });
      return winner;
    } catch (err) {
      if (!isTransientGeminiError(err)) {
        throw err;
      }
      // Fall through to try any remaining models (models.slice(2)) sequentially
      if (models.length <= 2) {
        throw err instanceof Error
          ? err
          : new Error('The AI service is temporarily unavailable. Please try again shortly.');
      }
      for (let i = 2; i < models.length; i += 1) {
        const model = models[i];
        try {
          const res = await runModel(model);
          console.warn(`[${label}] succeeded via ${model} (model ${i + 1}/${models.length})`);
          return res;
        } catch (nextErr) {
          if (!isTransientGeminiError(nextErr)) throw nextErr;
          recordModelCooldown(model, nextErr);
          if (i === models.length - 1) throw nextErr;
        }
      }
    }
  }

  let lastError: unknown;

  for (let modelIdx = 0; modelIdx < models.length; modelIdx += 1) {
    const model = models[modelIdx];
    const maxAttempts = modelIdx === 0 ? 1 + retriesOnPrimary : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const interaction = await runModel(model);

        if (modelIdx > 0 || attempt > 1) {
          console.warn(
            `[${label}] succeeded via ${model} (model ${modelIdx + 1}/${models.length}, attempt ${attempt})`,
          );
        }
        return interaction;
      } catch (err) {
        lastError = err;
        if (!isTransientGeminiError(err)) {
          throw err;
        }
        const { message } = getErrorTextAndCode(err);
        const daily = isDailyQuotaError(err);
        const hasMoreAttempts = !daily && attempt < maxAttempts;
        const hasNextModel = modelIdx < models.length - 1;

        if (hasMoreAttempts) {
          console.warn(
            `[${label}] transient error on ${model} (attempt ${attempt}/${maxAttempts}), retrying in ${retryDelayMs}ms: ${message.slice(0, 140)}`,
          );
          await sleep(retryDelayMs);
        } else {
          recordModelCooldown(model, err);
          if (hasNextModel) {
            console.warn(
              `[${label}] ${model} unavailable (${message.slice(0, 140)}); falling back to ${models[modelIdx + 1]}`,
            );
          }
        }
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('The AI service is temporarily unavailable. Please try again shortly.');
}
