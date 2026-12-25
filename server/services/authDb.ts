import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { hash, verify, type Options } from '@node-rs/argon2';
import type {
  AccountStatus,
  AuthProvider,
  PublicUser as SharedPublicUser,
  UserGender,
  UserProfile as SharedUserProfile,
} from '../../src/types.ts';

type PublicUser = Omit<SharedPublicUser, 'id'> & { id: number };
type UserProfile = Omit<SharedUserProfile, 'user_id'> & { user_id: number };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_AUTH_DB_PATH = path.resolve(__dirname, '../data/medguard_auth.db');
const TMP_AUTH_DB_PATH = path.join(os.tmpdir(), 'medguard-ai', 'medguard_auth.db');

const UNSET_PATH_SENTINELS = new Set([
  '',
  'none',
  'n/a',
  'na',
  'null',
  'undefined',
  'unset',
  'blank',
  '-',
]);

function isWithinDirectory(targetPath: string, rootDir: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveEnvAuthDbPath(rawEnvPath: string | undefined): string {
  const trimmed = rawEnvPath?.trim() ?? '';
  if (!trimmed || UNSET_PATH_SENTINELS.has(trimmed.toLowerCase())) {
    return DEFAULT_AUTH_DB_PATH;
  }

  if (path.isAbsolute(trimmed)) {
    return path.normalize(trimmed);
  }

  // First try resolving relative to project root; if that escapes above PROJECT_ROOT
  // (for example "../data/medguard_auth.db"), resolve relative to server/services/.
  const fromProjectRoot = path.resolve(PROJECT_ROOT, trimmed);
  if (isWithinDirectory(fromProjectRoot, PROJECT_ROOT)) {
    return fromProjectRoot;
  }

  const fromServicesDir = path.resolve(__dirname, trimmed);
  if (isWithinDirectory(fromServicesDir, PROJECT_ROOT)) {
    return fromServicesDir;
  }

  return DEFAULT_AUTH_DB_PATH;
}

function isPermissionOrReadOnlyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
}

// OWASP-aligned Argon2id parameters (memoryCost in KiB: 19 MiB, 2 iterations, 1 lane)
// Algorithm.Argon2id = 2, Version.V0x13 = 1 (literal values used for isolatedModules compatibility)
const ARGON2ID_OPTIONS: Options = {
  algorithm: 2,
  version: 1,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface AuthDatabaseMigration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Versioned, non-destructive migrations.
 * Every migration runs inside a transaction and uses CREATE ... IF NOT EXISTS so
 * existing databases and records are never overwritten on restart.
 */
const MIGRATIONS: AuthDatabaseMigration[] = [
  {
    version: 1,
    name: '001_create_users_and_auth_identities',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NULL,
        google_sub TEXT NULL UNIQUE,
        auth_provider TEXT NOT NULL DEFAULT 'email_password'
          CHECK (auth_provider IN ('email_password', 'google', 'both')),
        is_email_verified INTEGER NOT NULL DEFAULT 0
          CHECK (is_email_verified IN (0, 1)),
        account_status TEXT NOT NULL DEFAULT 'active'
          CHECK (account_status IN ('active', 'pending_verification', 'suspended', 'disabled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL)
      );

      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
      CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);

      CREATE TABLE IF NOT EXISTS user_auth_identities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        provider TEXT NOT NULL
          CHECK (provider IN ('email_password', 'google')),
        provider_subject TEXT NOT NULL,
        provider_email TEXT NULL,
        is_verified INTEGER NOT NULL DEFAULT 0
          CHECK (is_verified IN (0, 1)),
        linked_at TEXT NOT NULL,
        UNIQUE (provider, provider_subject),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_user_auth_identities_user_id
        ON user_auth_identities(user_id);
    `,
  },
  {
    version: 2,
    name: '002_create_sessions_and_email_verification_tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS user_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        auth_method TEXT NOT NULL
          CHECK (auth_method IN ('email_password', 'google')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        user_agent TEXT NULL,
        revoked_at TEXT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions(token_hash);

      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id
        ON email_verification_tokens(user_id);
      CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_token_hash
        ON email_verification_tokens(token_hash);
    `,
  },
  {
    version: 3,
    name: '003_create_user_profiles',
    sql: `
      CREATE TABLE IF NOT EXISTS user_profiles (
        user_id INTEGER PRIMARY KEY,
        age INTEGER NULL
          CHECK (age IS NULL OR (age >= 1 AND age <= 120)),
        preferred_language TEXT NULL,
        gender TEXT NULL
          CHECK (gender IS NULL OR gender IN ('female', 'male', 'non_binary', 'prefer_not_to_say')),
        height_cm REAL NULL
          CHECK (height_cm IS NULL OR (height_cm >= 30 AND height_cm <= 260)),
        weight_kg REAL NULL
          CHECK (weight_kg IS NULL OR (weight_kg >= 1 AND weight_kg <= 400)),
        emergency_contact_name TEXT NULL,
        emergency_contact_phone TEXT NULL,
        onboarding_step INTEGER NOT NULL DEFAULT 1
          CHECK (onboarding_step IN (1, 2, 3)),
        onboarding_completed INTEGER NOT NULL DEFAULT 0
          CHECK (onboarding_completed IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 4,
    name: '004_create_password_reset_tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id
        ON password_reset_tokens(user_id);
      CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token_hash
        ON password_reset_tokens(token_hash);
    `,
  },
];

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes

export type AuthDbErrorCode =
  | 'EMAIL_EXISTS'
  | 'EMAIL_EXISTS_PASSWORD_ACCOUNT'
  | 'GOOGLE_SUB_EXISTS'
  | 'GOOGLE_ALREADY_LINKED_OTHER_USER'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_UNAVAILABLE'
  | 'TOKEN_INVALID'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_USED'
  | 'USER_NOT_FOUND'
  | 'INVALID_INPUT'
  | 'DB_ERROR';

export class AuthDbError extends Error {
  code: AuthDbErrorCode;

  constructor(code: AuthDbErrorCode, message: string) {
    super(message);
    this.name = 'AuthDbError';
    this.code = code;
  }
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function sanitizeFullName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export async function hashPasswordArgon2id(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2ID_OPTIONS);
}

export async function verifyPasswordArgon2id(
  passwordHash: string,
  plainPassword: string,
): Promise<boolean> {
  try {
    return await verify(passwordHash, plainPassword);
  } catch {
    return false;
  }
}

interface RawUserRow {
  id: number;
  full_name: string;
  email: string;
  auth_provider: AuthProvider;
  is_email_verified: number;
  account_status: AccountStatus;
  created_at: string;
  updated_at: string;
}

interface RawUserWithSecretsRow extends RawUserRow {
  password_hash: string | null;
  google_sub: string | null;
}

function toPublicUser(row: RawUserRow): PublicUser {
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    auth_provider: row.auth_provider,
    is_email_verified: row.is_email_verified === 1,
    account_status: row.account_status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string; errcode?: number };
  if (typeof e.code === 'string' && e.code.includes('CONSTRAINT')) return true;
  if (typeof e.message === 'string' && /UNIQUE constraint failed/i.test(e.message)) return true;
  return false;
}

export class AuthDatabaseService {
  private db: DatabaseSync | null = null;
  private dbPath: string;
  private readonly isCustomPath: boolean;

  constructor(customPath?: string) {
    this.isCustomPath = Boolean(customPath);
    this.dbPath = customPath
      ? path.resolve(customPath)
      : resolveEnvAuthDbPath(process.env.MEDGUARD_AUTH_DB_PATH);
  }

  public getDbPath(): string {
    return this.dbPath;
  }

  private openDatabaseAt(targetPath: string): DatabaseSync {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const db = new DatabaseSync(targetPath);
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // Non-fatal on filesystems without POSIX chmod support
    }

    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    this.runMigrations(db);
    return db;
  }

  public ensureInitialized(): DatabaseSync {
    if (this.db) return this.db;

    const candidates = this.isCustomPath
      ? [this.dbPath]
      : Array.from(new Set([this.dbPath, DEFAULT_AUTH_DB_PATH, TMP_AUTH_DB_PATH]));

    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      try {
        const db = this.openDatabaseAt(candidate);
        if (candidate !== this.dbPath) {
          console.warn(
            `[authDb] configured path unavailable; using fallback auth database: ${candidate}`,
          );
          this.dbPath = candidate;
        }
        this.db = db;
        return db;
      } catch (err) {
        lastError = err;
        if (!isPermissionOrReadOnlyError(err) || i === candidates.length - 1) {
          break;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Unable to initialize authentication database.');
  }

  private runMigrations(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{
      version: number;
    }>;
    const applied = new Set(appliedRows.map((r) => r.version));

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.exec(migration.sql);
        db.prepare(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        ).run(migration.version, migration.name, new Date().toISOString());
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    }
  }

  public findPublicUserByEmail(rawEmail: string): PublicUser | null {
    const db = this.ensureInitialized();
    const email = normalizeEmail(rawEmail);
    const row = db
      .prepare(
        `SELECT id, full_name, email, auth_provider, is_email_verified, account_status, created_at, updated_at
         FROM users
         WHERE email = ?`,
      )
      .get(email) as RawUserRow | undefined;
    return row ? toPublicUser(row) : null;
  }

  public findPublicUserById(userId: number): PublicUser | null {
    const db = this.ensureInitialized();
    const row = db
      .prepare(
        `SELECT id, full_name, email, auth_provider, is_email_verified, account_status, created_at, updated_at
         FROM users
         WHERE id = ?`,
      )
      .get(userId) as RawUserRow | undefined;
    return row ? toPublicUser(row) : null;
  }

  public async registerEmailPasswordUser(params: {
    fullName: string;
    email: string;
    password: string;
  }): Promise<PublicUser> {
    const db = this.ensureInitialized();
    const fullName = sanitizeFullName(params.fullName);
    const email = normalizeEmail(params.email);

    if (!fullName || !email || !params.password) {
      throw new AuthDbError('INVALID_INPUT', 'All required fields must be provided.');
    }

    // Check duplicate before running Argon2id to avoid wasting CPU on existing emails
    const existing = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(email) as { id: number } | undefined;
    if (existing) {
      throw new AuthDbError('EMAIL_EXISTS', 'An account with this email address already exists.');
    }

    const passwordHash = await hashPasswordArgon2id(params.password);
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      const insertResult = db
        .prepare(
          `INSERT INTO users (
            full_name,
            email,
            password_hash,
            google_sub,
            auth_provider,
            is_email_verified,
            account_status,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, NULL, 'email_password', 0, 'pending_verification', ?, ?)`,
        )
        .run(fullName, email, passwordHash, now, now);

      const userId = Number(insertResult.lastInsertRowid);

      db.prepare(
        `INSERT INTO user_auth_identities (
          user_id,
          provider,
          provider_subject,
          provider_email,
          is_verified,
          linked_at
        ) VALUES (?, 'email_password', ?, ?, 0, ?)`,
      ).run(userId, email, email, now);

      db.exec('COMMIT;');

      const created = this.findPublicUserById(userId);
      if (!created) {
        throw new AuthDbError('DB_ERROR', 'Account could not be retrieved after creation.');
      }
      return created;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      if (err instanceof AuthDbError) throw err;
      if (isUniqueConstraintError(err)) {
        throw new AuthDbError('EMAIL_EXISTS', 'An account with this email address already exists.');
      }
      throw new AuthDbError('DB_ERROR', 'Unable to create account right now. Please try again.');
    }
  }

  /**
   * Verifies email + password credentials using Argon2id.
   * Returns a generic INVALID_CREDENTIALS error for unknown email, Google-only accounts,
   * or wrong password to prevent account enumeration.
   */
  public async verifyEmailPasswordLogin(rawEmail: string, plainPassword: string): Promise<PublicUser> {
    const db = this.ensureInitialized();
    const email = normalizeEmail(rawEmail);

    if (!email || !plainPassword) {
      throw new AuthDbError('INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const row = db
      .prepare(
        `SELECT id, full_name, email, password_hash, google_sub, auth_provider,
                is_email_verified, account_status, created_at, updated_at
         FROM users
         WHERE email = ?`,
      )
      .get(email) as RawUserWithSecretsRow | undefined;

    if (!row || !row.password_hash) {
      throw new AuthDbError('INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const ok = await verifyPasswordArgon2id(row.password_hash, plainPassword);
    if (!ok) {
      throw new AuthDbError('INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (row.account_status === 'suspended' || row.account_status === 'disabled') {
      throw new AuthDbError(
        'ACCOUNT_UNAVAILABLE',
        'This account is currently disabled. Please contact support.',
      );
    }

    return toPublicUser(row);
  }

  public createSession(
    userId: number,
    authMethod: 'email_password' | 'google',
    userAgent?: string,
  ): { rawToken: string; expiresAt: string } {
    const db = this.ensureInitialized();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
    const safeUa = userAgent ? userAgent.slice(0, 240) : null;

    // Periodic lightweight cleanup of expired or revoked sessions
    db.prepare('DELETE FROM user_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL').run(
      createdAt,
    );

    db.prepare(
      `INSERT INTO user_sessions (
        user_id,
        token_hash,
        auth_method,
        created_at,
        expires_at,
        last_seen_at,
        user_agent,
        revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(userId, tokenHash, authMethod, createdAt, expiresAt, createdAt, safeUa);

    return { rawToken, expiresAt };
  }

  public getSessionUser(rawToken: string): {
    user: PublicUser;
    authMethod: 'email_password' | 'google';
    expiresAt: string;
  } | null {
    if (!rawToken || rawToken.length < 20 || rawToken.length > 256) {
      return null;
    }
    const db = this.ensureInitialized();
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();

    const row = db
      .prepare(
        `SELECT s.id AS session_id,
                s.auth_method,
                s.expires_at,
                s.revoked_at,
                u.id,
                u.full_name,
                u.email,
                u.auth_provider,
                u.is_email_verified,
                u.account_status,
                u.created_at,
                u.updated_at
         FROM user_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as
      | (RawUserRow & {
          session_id: number;
          auth_method: 'email_password' | 'google';
          expires_at: string;
          revoked_at: string | null;
        })
      | undefined;

    if (!row) return null;
    if (row.revoked_at !== null) return null;
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    if (row.account_status === 'suspended' || row.account_status === 'disabled') return null;

    db.prepare('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?').run(
      nowIso,
      row.session_id,
    );

    return {
      user: toPublicUser(row),
      authMethod: row.auth_method,
      expiresAt: row.expires_at,
    };
  }

  public revokeSession(rawToken: string): void {
    if (!rawToken) return;
    const db = this.ensureInitialized();
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(
      nowIso,
      tokenHash,
    );
  }

  public findUserForVerificationResend(rawEmail: string): {
    id: number;
    full_name: string;
    email: string;
    is_email_verified: boolean;
    account_status: AccountStatus;
  } | null {
    const db = this.ensureInitialized();
    const email = normalizeEmail(rawEmail);
    const row = db
      .prepare(
        'SELECT id, full_name, email, is_email_verified, account_status FROM users WHERE email = ?',
      )
      .get(email) as
      | {
          id: number;
          full_name: string;
          email: string;
          is_email_verified: number;
          account_status: AccountStatus;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      full_name: row.full_name,
      email: row.email,
      is_email_verified: row.is_email_verified === 1,
      account_status: row.account_status,
    };
  }

  public createEmailVerificationToken(
    userId: number,
    rawEmail: string,
    ttlMs: number = EMAIL_VERIFICATION_TTL_MS,
  ): { rawToken: string; expiresAt: string } {
    const db = this.ensureInitialized();
    const email = normalizeEmail(rawEmail);
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      // Invalidate any prior unconsumed tokens for this user
      db.prepare(
        'UPDATE email_verification_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL',
      ).run(createdAt, userId);

      db.prepare(
        `INSERT INTO email_verification_tokens (
          user_id,
          email,
          token_hash,
          created_at,
          expires_at,
          consumed_at
        ) VALUES (?, ?, ?, ?, ?, NULL)`,
      ).run(userId, email, tokenHash, createdAt, expiresAt);

      db.exec('COMMIT;');
      return { rawToken, expiresAt };
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  public consumeEmailVerificationToken(rawToken: string): PublicUser {
    const db = this.ensureInitialized();
    const trimmed = rawToken.trim();
    if (!trimmed || trimmed.length < 20 || trimmed.length > 256) {
      throw new AuthDbError('TOKEN_INVALID', 'Verification link is invalid or malformed.');
    }
    const tokenHash = sha256Hex(trimmed);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      const row = db
        .prepare(
          `SELECT id, user_id, email, expires_at, consumed_at
           FROM email_verification_tokens
           WHERE token_hash = ?`,
        )
        .get(tokenHash) as
        | {
            id: number;
            user_id: number;
            email: string;
            expires_at: string;
            consumed_at: string | null;
          }
        | undefined;

      if (!row) {
        throw new AuthDbError('TOKEN_INVALID', 'Verification link is invalid or has been replaced.');
      }
      if (row.consumed_at !== null) {
        throw new AuthDbError('TOKEN_USED', 'This verification link has already been used.');
      }
      if (Date.parse(row.expires_at) <= nowMs) {
        throw new AuthDbError(
          'TOKEN_EXPIRED',
          'This verification link has expired. Request a new verification email below.',
        );
      }

      db.prepare('UPDATE email_verification_tokens SET consumed_at = ? WHERE id = ?').run(
        nowIso,
        row.id,
      );

      db.prepare(
        `UPDATE users
         SET is_email_verified = 1,
             account_status = CASE
               WHEN account_status = 'pending_verification' THEN 'active'
               ELSE account_status
             END,
             updated_at = ?
         WHERE id = ?`,
      ).run(nowIso, row.user_id);

      db.prepare(
        `UPDATE user_auth_identities
         SET is_verified = 1
         WHERE user_id = ? AND provider = 'email_password' AND provider_email = ?`,
      ).run(row.user_id, row.email);

      db.exec('COMMIT;');

      const updated = this.findPublicUserById(row.user_id);
      if (!updated) {
        throw new AuthDbError('USER_NOT_FOUND', 'Associated account could not be found.');
      }
      return updated;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      if (err instanceof AuthDbError) throw err;
      throw new AuthDbError('DB_ERROR', 'Unable to verify email address right now.');
    }
  }

  public getUserProfile(userId: number): UserProfile | null {
    const db = this.ensureInitialized();
    const row = db
      .prepare(
        `SELECT user_id, age, preferred_language, gender, height_cm, weight_kg,
                emergency_contact_name, emergency_contact_phone,
                onboarding_step, onboarding_completed, created_at, updated_at
         FROM user_profiles
         WHERE user_id = ?`,
      )
      .get(userId) as
      | {
          user_id: number;
          age: number | null;
          preferred_language: string | null;
          gender: UserGender | null;
          height_cm: number | null;
          weight_kg: number | null;
          emergency_contact_name: string | null;
          emergency_contact_phone: string | null;
          onboarding_step: number;
          onboarding_completed: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      user_id: row.user_id,
      age: row.age,
      preferred_language: row.preferred_language,
      gender: row.gender,
      height_cm: row.height_cm,
      weight_kg: row.weight_kg,
      emergency_contact_name: row.emergency_contact_name,
      emergency_contact_phone: row.emergency_contact_phone,
      onboarding_step: row.onboarding_step,
      onboarding_completed: row.onboarding_completed === 1,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public upsertUserProfile(
    userId: number,
    input: {
      full_name?: string;
      age?: number | null;
      preferred_language?: string | null;
      gender?: UserGender | null;
      height_cm?: number | null;
      weight_kg?: number | null;
      emergency_contact_name?: string | null;
      emergency_contact_phone?: string | null;
      onboarding_step?: 1 | 2 | 3;
      onboarding_completed?: boolean;
    },
  ): { user: PublicUser; profile: UserProfile } {
    const db = this.ensureInitialized();
    const existingUser = this.findPublicUserById(userId);
    if (!existingUser) {
      throw new AuthDbError('USER_NOT_FOUND', 'Authenticated user could not be found.');
    }

    const existingProfile = this.getUserProfile(userId);
    const now = new Date().toISOString();

    const nextFullName =
      typeof input.full_name === 'string'
        ? sanitizeFullName(input.full_name)
        : existingUser.full_name;
    const nextAge = input.age !== undefined ? input.age : (existingProfile?.age ?? null);
    const nextLang =
      input.preferred_language !== undefined
        ? input.preferred_language
        : (existingProfile?.preferred_language ?? null);
    const nextGender =
      input.gender !== undefined ? input.gender : (existingProfile?.gender ?? null);
    const nextHeight =
      input.height_cm !== undefined ? input.height_cm : (existingProfile?.height_cm ?? null);
    const nextWeight =
      input.weight_kg !== undefined ? input.weight_kg : (existingProfile?.weight_kg ?? null);
    const nextEmName =
      input.emergency_contact_name !== undefined
        ? input.emergency_contact_name
        : (existingProfile?.emergency_contact_name ?? null);
    const nextEmPhone =
      input.emergency_contact_phone !== undefined
        ? input.emergency_contact_phone
        : (existingProfile?.emergency_contact_phone ?? null);

    const nextCompleted =
      input.onboarding_completed === true
        ? true
        : input.onboarding_completed === false
          ? false
          : (existingProfile?.onboarding_completed ?? false);

    if (nextCompleted && (nextFullName.length < 2 || nextAge === null || !nextLang)) {
      throw new AuthDbError(
        'INVALID_INPUT',
        'Complete your full name, age, and preferred language before finishing onboarding.',
      );
    }

    const nextStep: 1 | 2 | 3 = nextCompleted
      ? 3
      : (input.onboarding_step ?? (existingProfile?.onboarding_step as 1 | 2 | 3 | undefined) ?? 1);

    db.exec('BEGIN IMMEDIATE;');
    try {
      if (nextFullName !== existingUser.full_name && nextFullName.length >= 2) {
        db.prepare('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?').run(
          nextFullName,
          now,
          userId,
        );
      }

      if (existingProfile) {
        db.prepare(
          `UPDATE user_profiles
           SET age = ?,
               preferred_language = ?,
               gender = ?,
               height_cm = ?,
               weight_kg = ?,
               emergency_contact_name = ?,
               emergency_contact_phone = ?,
               onboarding_step = ?,
               onboarding_completed = ?,
               updated_at = ?
           WHERE user_id = ?`,
        ).run(
          nextAge,
          nextLang,
          nextGender,
          nextHeight,
          nextWeight,
          nextEmName,
          nextEmPhone,
          nextStep,
          nextCompleted ? 1 : 0,
          now,
          userId,
        );
      } else {
        db.prepare(
          `INSERT INTO user_profiles (
            user_id, age, preferred_language, gender, height_cm, weight_kg,
            emergency_contact_name, emergency_contact_phone,
            onboarding_step, onboarding_completed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          userId,
          nextAge,
          nextLang,
          nextGender,
          nextHeight,
          nextWeight,
          nextEmName,
          nextEmPhone,
          nextStep,
          nextCompleted ? 1 : 0,
          now,
          now,
        );
      }

      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      if (err instanceof AuthDbError) throw err;
      throw new AuthDbError('DB_ERROR', 'Unable to save profile details right now.');
    }

    const updatedUser = this.findPublicUserById(userId)!;
    const updatedProfile = this.getUserProfile(userId)!;
    return { user: updatedUser, profile: updatedProfile };
  }

  public findUserForPasswordReset(
    rawEmail: string,
  ): { user: PublicUser; hasPasswordCredential: boolean } | null {
    const db = this.ensureInitialized();
    const email = normalizeEmail(rawEmail);
    if (!email) return null;

    const row = db
      .prepare(
        `SELECT id, full_name, email, password_hash, google_sub, auth_provider,
                is_email_verified, account_status, created_at, updated_at
         FROM users
         WHERE email = ?`,
      )
      .get(email) as RawUserWithSecretsRow | undefined;

    if (!row) return null;
    if (row.account_status === 'suspended' || row.account_status === 'disabled') {
      return null;
    }

    return {
      user: toPublicUser(row),
      hasPasswordCredential: typeof row.password_hash === 'string' && row.password_hash.length > 0,
    };
  }

  public createPasswordResetToken(
    userId: number,
    ttlMs: number = PASSWORD_RESET_TTL_MS,
  ): { rawToken: string; expiresAt: string } {
    const db = this.ensureInitialized();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      // Invalidate any prior unused reset tokens for this user
      db.prepare(
        'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
      ).run(createdAt, userId);

      db.prepare(
        `INSERT INTO password_reset_tokens (
          user_id,
          token_hash,
          expires_at,
          used_at,
          created_at
        ) VALUES (?, ?, ?, NULL, ?)`,
      ).run(userId, tokenHash, expiresAt, createdAt);

      db.exec('COMMIT;');
      return { rawToken, expiresAt };
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  public async resetPasswordWithToken(params: {
    rawToken: string;
    newPassword: string;
    validatePasswordForEmail?: (email: string, password: string) => string | null;
  }): Promise<PublicUser> {
    const db = this.ensureInitialized();
    const trimmed = params.rawToken.trim();
    if (!trimmed || trimmed.length < 20 || trimmed.length > 256) {
      throw new AuthDbError('TOKEN_INVALID', 'This password reset link is invalid or malformed.');
    }

    const tokenHash = sha256Hex(trimmed);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // First read to verify token eligibility and email-based password policy before hashing
    const precheck = db
      .prepare(
        `SELECT t.id, t.user_id, t.expires_at, t.used_at,
                u.email, u.password_hash, u.account_status
         FROM password_reset_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: number;
          user_id: number;
          expires_at: string;
          used_at: string | null;
          email: string;
          password_hash: string | null;
          account_status: AccountStatus;
        }
      | undefined;

    if (!precheck) {
      throw new AuthDbError('TOKEN_INVALID', 'This password reset link is invalid or has been replaced.');
    }
    if (precheck.used_at !== null) {
      throw new AuthDbError('TOKEN_USED', 'This password reset link has already been used. Please request a new one.');
    }
    if (Date.parse(precheck.expires_at) <= nowMs) {
      throw new AuthDbError('TOKEN_EXPIRED', 'This password reset link has expired. Please request a new one.');
    }
    if (precheck.account_status === 'suspended' || precheck.account_status === 'disabled') {
      throw new AuthDbError('ACCOUNT_UNAVAILABLE', 'This account is currently unavailable for password reset.');
    }

    if (params.validatePasswordForEmail) {
      const policyError = params.validatePasswordForEmail(precheck.email, params.newPassword);
      if (policyError) {
        throw new AuthDbError('INVALID_INPUT', policyError);
      }
    }

    // Hash new password outside SQLite write lock to avoid blocking concurrent reads
    const newPasswordHash = await hashPasswordArgon2id(params.newPassword);

    db.exec('BEGIN IMMEDIATE;');
    try {
      // Re-verify inside atomic write transaction to eliminate replay / race conditions
      const lockedRow = db
        .prepare(
          `SELECT t.id, t.user_id, t.expires_at, t.used_at,
                  u.email, u.password_hash, u.is_email_verified, u.account_status
           FROM password_reset_tokens t
           JOIN users u ON u.id = t.user_id
           WHERE t.token_hash = ?`,
        )
        .get(tokenHash) as
        | {
            id: number;
            user_id: number;
            expires_at: string;
            used_at: string | null;
            email: string;
            password_hash: string | null;
            is_email_verified: number;
            account_status: AccountStatus;
          }
        | undefined;

      if (!lockedRow) {
        throw new AuthDbError('TOKEN_INVALID', 'This password reset link is invalid or has been replaced.');
      }
      if (lockedRow.used_at !== null) {
        throw new AuthDbError('TOKEN_USED', 'This password reset link has already been used. Please request a new one.');
      }
      if (Date.parse(lockedRow.expires_at) <= Date.now()) {
        throw new AuthDbError('TOKEN_EXPIRED', 'This password reset link has expired. Please request a new one.');
      }
      if (lockedRow.account_status === 'suspended' || lockedRow.account_status === 'disabled') {
        throw new AuthDbError('ACCOUNT_UNAVAILABLE', 'This account is currently unavailable for password reset.');
      }

      // Mark this token and all other unused reset tokens for the user as used
      db.prepare(
        'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
      ).run(nowIso, lockedRow.user_id);

      // Update password hash and switch auth_provider to email_password for legacy accounts
      db.prepare(
        `UPDATE users
         SET password_hash = ?,
             auth_provider = 'email_password',
             updated_at = ?
         WHERE id = ?`,
      ).run(newPasswordHash, nowIso, lockedRow.user_id);

      db.prepare(
        `INSERT OR IGNORE INTO user_auth_identities (
          user_id,
          provider,
          provider_subject,
          provider_email,
          is_verified,
          linked_at
        ) VALUES (?, 'email_password', ?, ?, ?, ?)`,
      ).run(
        lockedRow.user_id,
        lockedRow.email,
        lockedRow.email,
        lockedRow.is_email_verified ? 1 : 0,
        nowIso,
      );

      // Revoke all existing sessions so the user signs in fresh with the new password
      db.prepare(
        'UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      ).run(nowIso, lockedRow.user_id);

      db.exec('COMMIT;');

      const updatedUser = this.findPublicUserById(lockedRow.user_id);
      if (!updatedUser) {
        throw new AuthDbError('USER_NOT_FOUND', 'Associated account could not be found.');
      }
      return updatedUser;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error
      }
      if (err instanceof AuthDbError) throw err;
      throw new AuthDbError('DB_ERROR', 'Unable to reset your password right now.');
    }
  }

  public getAppliedMigrations(): Array<{ version: number; name: string; applied_at: string }> {
    const db = this.ensureInitialized();
    return db
      .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string; applied_at: string }>;
  }

  public close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors
      }
      this.db = null;
    }
  }
}

export const authDbService = new AuthDatabaseService();
