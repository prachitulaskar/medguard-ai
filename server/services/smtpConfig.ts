/**
 * Gmail SMTP Configuration Preparation (Module 1).
 * Reads credentials strictly from server-side environment variables.
 * Never sends verification emails yet and never exposes secrets to the client.
 */

const UNSET_SENTINELS = new Set(['', 'none', 'n/a', 'na', 'null', 'undefined', 'unset', 'blank', '-']);

function readEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (UNSET_SENTINELS.has(trimmed.toLowerCase())) return undefined;
  return trimmed;
}

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  fromEmail: string;
}

export interface SmtpPublicStatus {
  configured: boolean;
  provider_ready: boolean;
  missing_fields: string[];
}

export function getSmtpConfig(): SmtpConfig | null {
  const host = readEnv('SMTP_HOST');
  const portRaw = readEnv('SMTP_PORT');
  const username = readEnv('SMTP_USERNAME');
  const password = readEnv('SMTP_PASSWORD');
  const fromEmail = readEnv('SMTP_FROM_EMAIL');

  if (!host || !portRaw || !username || !password || !fromEmail) {
    return null;
  }

  const port = Number.parseInt(portRaw, 10);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    return null;
  }

  return { host, port, username, password, fromEmail };
}

/**
 * Returns only non-sensitive readiness flags (never host, username, password, or from address).
 */
export function getSmtpPublicStatus(): SmtpPublicStatus {
  const required = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USERNAME',
    'SMTP_PASSWORD',
    'SMTP_FROM_EMAIL',
  ] as const;

  const missing_fields = required.filter((key) => !readEnv(key));
  const portRaw = readEnv('SMTP_PORT');
  if (portRaw) {
    const port = Number.parseInt(portRaw, 10);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      missing_fields.push('SMTP_PORT');
    }
  }

  return {
    configured: missing_fields.length === 0,
    provider_ready: missing_fields.length === 0,
    missing_fields,
  };
}
