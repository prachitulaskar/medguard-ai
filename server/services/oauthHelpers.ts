export const SESSION_COOKIE_NAME = 'medguard_session';

export function getAppUrl(fallbackPort = 3000): string {
  const raw = process.env.APP_URL?.trim();
  if (raw && /^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  return `http://localhost:${fallbackPort}`;
}

export function getExpectedOrigin(): string | null {
  const raw = process.env.APP_URL?.trim();
  if (!raw || !/^https?:\/\//i.test(raw)) {
    return null;
  }
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * Strict Origin check for cookie-authenticated state-changing endpoints (CSRF mitigation).
 * Allows exact APP_URL origin or exact serving host origin when forwarded over HTTPS.
 */
export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  requestHost?: string,
  forwardedProto?: string,
): boolean {
  if (!originHeader) return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  const requestOrigin = parsedOrigin.origin;
  const expectedOrigin = getExpectedOrigin();
  if (expectedOrigin && requestOrigin === expectedOrigin) {
    return true;
  }
  // Allow exact same-host origin when serving from an alternate deployment URL (e.g., ais-pre vs ais-dev)
  if (requestHost && parsedOrigin.host === requestHost) {
    const isHttps = forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
    if (isHttps && parsedOrigin.protocol === 'https:') {
      return true;
    }
  }
  // Fallback only for local non-proxied development
  if (!expectedOrigin) {
    return requestOrigin === 'http://localhost:3000' || requestOrigin === 'http://127.0.0.1:3000';
  }
  return false;
}

export function isHttpsAppUrl(): boolean {
  const raw = process.env.APP_URL?.trim();
  return Boolean(raw && raw.toLowerCase().startsWith('https://'));
}

export function buildSessionCookieHeader(rawToken: string, maxAgeSeconds: number): string {
  const securePart = isHttpsAppUrl() ? 'Secure; ' : '';
  // Unpartitioned SameSite=None; Secure; HttpOnly cookie works across the AI Studio preview iframe
  return `${SESSION_COOKIE_NAME}=${rawToken}; HttpOnly; ${securePart}SameSite=None; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookieHeader(): string {
  const securePart = isHttpsAppUrl() ? 'Secure; ' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; ${securePart}SameSite=None; Path=/; Max-Age=0`;
}

