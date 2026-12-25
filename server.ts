import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { extractPrescriptionFromImage } from './server/services/extractor.ts';
import { medicineCatalogEngine } from './server/services/drugSafety.ts';
import { synthesizeElderFriendlyAudio } from './server/services/speech.ts';
import { translateAnalysisReport } from './server/services/translator.ts';
import { checkTrOCRServiceHealth, runOpenCvAndTrOCR } from './server/services/trocrBridge.ts';
import {
  AnakinLookupError,
  getAnakinStatus,
  lookupTata1mgProductBySlug,
} from './server/services/anakinWire.ts';
import {
  checkDrugDbInteractions,
  DrugDbError,
  getDrugDbProduct,
  getDrugDbStatus,
  matchDrugDbNames,
  searchDrugDb,
} from './server/services/drugDb.ts';
import { isDailyQuotaError, isServiceBusyError } from './server/services/geminiRetry.ts';
import {
  buildEvaluationSummary,
  deleteEvaluation,
  recordEvaluation,
} from './server/services/evaluation.ts';
import {
  authDbService,
  AuthDbError,
  normalizeEmail,
  PASSWORD_RESET_TTL_MS,
  sanitizeFullName,
  SESSION_TTL_MS,
} from './server/services/authDb.ts';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  isAllowedRequestOrigin,
  SESSION_COOKIE_NAME,
} from './server/services/oauthHelpers.ts';
import {
  sendPasswordResetEmail,
  sendVerificationEmail,
} from './server/services/emailService.ts';
import { getSmtpPublicStatus } from './server/services/smtpConfig.ts';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguageCode } from './src/i18n/languages.ts';

const SupportedLanguageEnum = z.enum(
  SUPPORTED_LANGUAGE_CODES as [SupportedLanguageCode, ...SupportedLanguageCode[]],
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Firebase Admin solely for cryptographic ID token verification (no IAM required).
const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
const firebaseProjectId = fs.existsSync(firebaseConfigPath)
  ? (JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as { projectId?: string }).projectId
  : undefined;
const firebaseAdminApp =
  firebaseProjectId && firebaseProjectId !== 'remixed-project-id'
    ? getApps().length > 0
      ? getApp()
      : initializeApp({ projectId: firebaseProjectId })
    : null;

const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB

function detectImageMimeFromMagicBytes(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_IMAGE_MIME.has(file.mimetype)) {
      cb(new Error('Unsupported file type. Please upload a JPG, PNG, or WEBP image.'));
      return;
    }
    cb(null, true);
  },
});

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

const ManualCheckSchema = z.object({
  document_type: z.string().max(120).optional(),
  doctor_notes: z.string().max(1000).optional(),
  medicines: z
    .array(
      z.object({
        brand_name_raw: z.string().trim().min(1).max(300),
        strength: z.string().trim().max(120).optional(),
        dosage_form_raw: z.string().trim().max(120).optional(),
        dosage: z.string().trim().max(120).optional().default('Not specified'),
        frequency: z.string().trim().max(200).optional().default('Not specified'),
        duration: z.string().trim().max(120).optional().default('Not specified'),
        total_quantity: z.string().trim().max(120).optional().default('Not specified'),
        alternative_brands: z.array(z.string().trim().max(200)).max(6).optional(),
        ocr_confidence: z.number().min(0).max(1).nullable().optional(),
      }),
    )
    .min(1, 'Add at least one medicine to check.')
    .max(30),
});

const EvaluationInputSchema = z.object({
  reference_text: z.string().trim().min(1, 'Enter ground-truth prescription text.').max(4000),
  hypothesis_text: z.string().trim().max(4000),
  reference_medicines: z
    .array(
      z.object({
        name: z.string().max(200),
        dosage: z.string().max(120),
        strength: z.string().max(120).optional(),
      }),
    )
    .max(30)
    .optional(),
  hypothesis_medicines: z
    .array(
      z.object({
        name: z.string().max(200),
        dosage: z.string().max(120),
        strength: z.string().max(120).optional(),
      }),
    )
    .max(30)
    .optional(),
  pipeline_used: z.enum(['opencv_trocr', 'opencv_only', 'gemini_vision_only']).optional(),
  note: z.string().max(300).optional(),
});

const VerifiedMedicineInputSchema = z.object({
  brand_name_raw: z.string().max(300),
  brand_name_original: z.string().max(300).optional(),
  alternative_brands: z.array(z.string().max(200)).max(6).optional(),
  normalized_name: z.string().max(300).optional(),
  matched_brand_name: z.string().max(200).nullable(),
  generic_name: z.string().max(300).nullable(),
  manufacturer: z.string().max(200).nullable(),
  dosage_form: z.string().max(100).nullable(),
  pack_size: z.string().max(120).nullable(),
  therapeutic_class: z.string().max(150).nullable(),
  active_ingredients: z.array(z.string().max(120)).max(20),
  verification_source: z
    .enum(['drugdb', 'local_catalog', 'ai_fallback', 'unverified'])
    .optional()
    .default('drugdb'),
  sources_checked: z
    .array(z.enum(['drugdb', 'local_catalog', 'ai_fallback']))
    .max(5)
    .optional(),
  dosage: z.string().max(150),
  strength: z.string().max(120).optional(),
  frequency: z.string().max(250),
  duration: z.string().max(150).optional(),
  total_quantity: z.string().max(150).optional(),
  ocr_confidence: z.number().min(0).max(1).nullable(),
  uncertain_fields: z
    .array(z.enum(['brand_name', 'strength', 'dosage', 'frequency', 'duration']))
    .max(5)
    .optional(),
  user_confirmed: z.boolean().optional(),
  matched_region_index: z.number().int().nullable().optional(),
  match_score: z.number().min(0).max(100),
  match_stage: z.enum([
    'drugdb',
    'exact',
    'fuzzy',
    'ingredient',
    'ai_fallback',
    'none',
  ]),
  confidence_level: z.enum(['GREEN', 'YELLOW', 'RED']),
  safety_note: z.string().max(500),
  review_required: z.boolean().optional(),
  review_reasons: z.string().max(300).optional(),
  is_discontinued: z.boolean().optional(),
  extra_combo_suffixes: z.array(z.string().max(20)).max(10).optional(),
  variant_suffix_warning: z.string().max(120).optional(),
  match_trace: z
    .object({
      raw_ocr_name: z.string().max(300),
      normalized_query: z.string().max(300),
      sources_checked: z
        .array(z.enum(['drugdb', 'local_catalog', 'ai_fallback']))
        .max(5),
      matched_source: z.enum([
        'drugdb',
        'local_catalog',
        'ai_fallback',
        'unverified',
      ]),
      top_candidates: z
        .array(
          z.object({
            brand_name: z.string().max(200),
            generic_name: z.string().max(300),
            match_score: z.number(),
            matched_on: z.enum(['brand', 'ingredient']).optional(),
          }),
        )
        .max(5),
    })
    .optional(),
  used_for: z.array(z.string().max(120)).max(6).optional(),
  how_it_works: z.string().max(600).nullable().optional(),
  common_side_effects: z.array(z.string().max(120)).max(8).optional(),
  when_to_seek_help: z.string().max(400).nullable().optional(),
  image_url: z.string().max(600).nullable().optional(),
  about_medicine: z.string().max(2000).nullable().optional(),
  drugdb_product_id: z.string().max(60).nullable().optional(),
  mrp: z.number().nullable().optional(),
  rx_required: z.boolean().nullable().optional(),
  essential_medicine: z.string().max(160).nullable().optional(),
  ceiling_price: z.any().nullable().optional(),
  drugdb_flags: z
    .object({
      fuzzy: z.boolean().optional(),
      searched_as: z.string().max(200).nullable().optional(),
      unit_ignored: z.boolean().optional(),
      ignored: z.array(z.string().max(60)).max(10).optional(),
    })
    .nullable()
    .optional(),
  alternatives: z
    .array(
      z.object({
        brand_name: z.string().max(200),
        match_score: z.number(),
        generic_name: z.string().max(300),
      }),
    )
    .max(5),
});

const SafetyWarningInputSchema = z.object({
  id: z.string().max(120),
  category: z.enum(['DUPLICATE_INGREDIENT', 'DRUG_INTERACTION', 'THERAPEUTIC_CLASS_DUPLICATE']),
  severity: z.enum(['HIGH', 'MODERATE']),
  title: z.string().max(200),
  description: z.string().max(1000),
  involved_medicines: z.array(z.string().max(200)).max(20),
  active_ingredients: z.array(z.string().max(120)).max(20),
  recommendation: z.string().max(500),
  evidence_level: z
    .enum(['ESTABLISHED_CLINICAL', 'MODERATE_CLINICAL', 'RESEARCH_ASSOCIATION'])
    .optional(),
  source_reference: z.string().max(240).optional(),
});

const SpeakRequestSchema = z.object({
  language: SupportedLanguageEnum.default('en'),
  scope: z.enum(['full', 'medicine', 'warnings']).default('full'),
  medicine_index: z.number().int().min(0).max(50).optional(),
  voice: z.enum(['Kore', 'Charon', 'Zephyr']).optional(),
  doctor_notes: z.string().max(1000).optional().default(''),
  medicines: z.array(VerifiedMedicineInputSchema).max(30),
  safety_warnings: z.array(SafetyWarningInputSchema).max(30),
});

const TranslateRequestSchema = z.object({
  target_language: SupportedLanguageEnum,
  analysis: z.object({
    analysis_id: z.string().max(80),
    created_at: z.string().max(80),
    source_mode: z.enum(['image_ocr', 'manual']),
    source_filename: z.string().max(200).optional(),
    document_type: z.string().max(200),
    detected_language: z.string().max(120).optional(),
    active_language: z.string().max(20).optional(),
    doctor_notes: z.string().max(2000),
    doctor_notes_original: z.string().max(2000).optional(),
    medicines: z.array(VerifiedMedicineInputSchema).max(30),
    safety_warnings: z.array(SafetyWarningInputSchema).max(30),
    summary: z.object({
      total: z.number(),
      green_count: z.number(),
      yellow_count: z.number(),
      red_count: z.number(),
      high_warning_count: z.number(),
      moderate_warning_count: z.number(),
    }),
    processing_ms: z.number(),
    catalog_size: z.number(),
    data_sources_checked: z
      .array(z.enum(['drugdb', 'local_catalog', 'ai_fallback']))
      .max(5)
      .optional(),
    disclaimer: z.string().max(1000),
  }),
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  // Health & catalog stats
  app.get('/api/v1/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'MedGuard AI', stats: medicineCatalogEngine.getStats() });
  });

  app.get('/api/v1/medicines/stats', (_req: Request, res: Response) => {
    res.json(medicineCatalogEngine.getStats());
  });

  // Live data quality & source provenance report (Phase 5)
  app.get('/api/v1/medicines/quality-report', (_req: Request, res: Response) => {
    res.json(medicineCatalogEngine.getDataQualityReport());
  });

  // ---------------------------------------------------------------------------
  // Authentication: Registration, Login & Sessions, Password Reset,
  // and Gmail SMTP Email Verification
  // ---------------------------------------------------------------------------
  // Initialize separate user database and run non-destructive versioned migrations
  authDbService.ensureInitialized();

  const COMMON_WEAK_PASSWORDS = new Set([
    'password',
    'password1',
    'password123',
    'password123!',
    'passw0rd!',
    'qwerty123!',
    'admin123!',
    'welcome1!',
    '12345678',
    '123456789',
  ]);

  const RegisterRequestSchema = z
    .object({
      full_name: z
        .string()
        .transform(sanitizeFullName)
        .refine((v) => v.length >= 2, 'Enter your full name (at least 2 characters).')
        .refine((v) => v.length <= 120, 'Full name must be 120 characters or fewer.')
        .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'Full name contains invalid characters.'),
      email: z
        .string()
        .transform(normalizeEmail)
        .refine((v) => v.length > 0, 'Email address is required.')
        .refine((v) => v.length <= 254, 'Email address is too long.')
        .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter a valid email address.'),
      password: z
        .string()
        .min(8, 'Password must be at least 8 characters long.')
        .max(128, 'Password must be 128 characters or fewer.')
        .refine((v) => /[a-z]/.test(v), 'Password must include at least one lowercase letter.')
        .refine((v) => /[A-Z]/.test(v), 'Password must include at least one uppercase letter.')
        .refine((v) => /\d/.test(v), 'Password must include at least one number.')
        .refine(
          (v) => /[^A-Za-z0-9\s]/.test(v),
          'Password must include at least one special character (e.g., !@#$%).',
        )
        .refine((v) => !COMMON_WEAK_PASSWORDS.has(v.toLowerCase()), 'Choose a stronger, less common password.'),
      confirm_password: z.string().min(1, 'Please confirm your password.'),
    })
    .superRefine((data, ctx) => {
      if (data.password !== data.confirm_password) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['confirm_password'],
          message: 'Passwords do not match.',
        });
      }
      const emailLocal = data.email.split('@')[0]?.toLowerCase() ?? '';
      if (emailLocal.length >= 4 && data.password.toLowerCase().includes(emailLocal)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['password'],
          message: 'Password should not contain your email name.',
        });
      }
    });

  const LoginRequestSchema = z.object({
    email: z
      .string()
      .transform(normalizeEmail)
      .refine((v) => v.length > 0, 'Enter your email address.')
      .refine((v) => v.length <= 254, 'Email address is too long.')
      .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter a valid email address.'),
    password: z.string().min(1, 'Enter your password.').max(128, 'Password is too long.'),
  });

  const VerifyEmailSchema = z.object({
    token: z.string().trim().min(20, 'Invalid verification token.').max(256, 'Invalid verification token.'),
  });

  const ResendVerificationSchema = z.object({
    email: z
      .string()
      .transform(normalizeEmail)
      .refine((v) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter a valid email address.')
      .optional(),
  });

  const ForgotPasswordSchema = z.object({
    email: z
      .string()
      .transform(normalizeEmail)
      .refine((v) => v.length > 0, 'Enter your email address.')
      .refine((v) => v.length <= 254, 'Email address is too long.')
      .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter a valid email address.'),
  });

  const ResetPasswordSchema = z
    .object({
      token: z.string().trim().min(20, 'Invalid password reset token.').max(256, 'Invalid password reset token.'),
      new_password: z
        .string()
        .min(8, 'Password must be at least 8 characters long.')
        .max(128, 'Password must be 128 characters or fewer.')
        .refine((v) => /[a-z]/.test(v), 'Password must include at least one lowercase letter.')
        .refine((v) => /[A-Z]/.test(v), 'Password must include at least one uppercase letter.')
        .refine((v) => /\d/.test(v), 'Password must include at least one number.')
        .refine(
          (v) => /[^A-Za-z0-9\s]/.test(v),
          'Password must include at least one special character (e.g., !@#$%).',
        )
        .refine((v) => !COMMON_WEAK_PASSWORDS.has(v.toLowerCase()), 'Choose a stronger, less common password.'),
      confirm_password: z.string().min(1, 'Please confirm your new password.'),
    })
    .superRefine((data, ctx) => {
      if (data.new_password !== data.confirm_password) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['confirm_password'],
          message: 'Passwords do not match.',
        });
      }
    });

  // Bounded in-memory rate limit helper for auth endpoints
  function createRateLimiter(windowMs: number, maxAttempts: number) {
    const store = new Map<string, number[]>();
    return (key: string): { allowed: boolean; retryAfterSec?: number } => {
      const now = Date.now();
      if (store.size > 2000) {
        for (const [k, stamps] of store.entries()) {
          const fresh = stamps.filter((t) => now - t < windowMs);
          if (fresh.length === 0) store.delete(k);
          else store.set(k, fresh);
        }
      }
      const existing = (store.get(key) ?? []).filter((t) => now - t < windowMs);
      if (existing.length >= maxAttempts) {
        const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - existing[0])) / 1000));
        return { allowed: false, retryAfterSec };
      }
      existing.push(now);
      store.set(key, existing);
      return { allowed: true };
    };
  }

  const checkRegisterRateLimit = createRateLimiter(15 * 60 * 1000, 20);
  const checkLoginRateLimit = createRateLimiter(15 * 60 * 1000, 20);
  const checkResendIpLimit = createRateLimiter(15 * 60 * 1000, 10);
  const checkResendEmailCooldown = createRateLimiter(60 * 1000, 1);
  const checkForgotPasswordIpLimit = createRateLimiter(15 * 60 * 1000, 10);
  const checkForgotPasswordEmailCooldown = createRateLimiter(60 * 1000, 1);
  const checkResetPasswordIpLimit = createRateLimiter(15 * 60 * 1000, 15);

  function getAuthenticatedSession(req: Request) {
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof rawCookie !== 'string' || !rawCookie) return null;
    return authDbService.getSessionUser(rawCookie);
  }

  function buildAuthProfileFields(userId: number) {
    const profile = authDbService.getUserProfile(userId);
    return {
      profile,
      onboarding_completed: Boolean(profile?.onboarding_completed),
      onboarding_step: profile?.onboarding_step ?? 1,
    };
  }

  function requireLegacySession(req: Request, res: Response, next: NextFunction): void {
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Please sign in to access this feature.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }
    if (!session.user.is_email_verified) {
      res.status(403).json({
        error: 'Please verify your email address before accessing MedGuard AI features.',
        code: 'EMAIL_NOT_VERIFIED',
      });
      return;
    }
    res.locals.authSession = session;
    next();
  }

  async function requireVerifiedSession(req: Request, res: Response, next: NextFunction): Promise<void> {
    const authHeader = req.get('authorization') || '';
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());

    if (bearerMatch && firebaseAdminApp) {
      try {
        const decoded = await getAuth(firebaseAdminApp).verifyIdToken(bearerMatch[1]);
        if (!decoded.email_verified) {
          res.status(403).json({
            error: 'Please verify your email address before accessing MedGuard AI features.',
            code: 'EMAIL_NOT_VERIFIED',
          });
          return;
        }
        res.locals.authUser = {
          uid: decoded.uid,
          email: decoded.email ?? null,
          emailVerified: true,
          provider: 'firebase',
        };
        next();
        return;
      } catch (err) {
        console.warn(
          '[auth] Firebase ID token verification failed:',
          err instanceof Error ? err.message.slice(0, 140) : String(err),
        );
        res.status(401).json({
          error: 'Your session expired or is invalid. Please sign in again.',
          code: 'AUTH_INVALID_TOKEN',
        });
        return;
      }
    }

    // Fallback for legacy SQLite cookie sessions
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Please sign in to access this feature.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }
    if (!session.user.is_email_verified) {
      res.status(403).json({
        error: 'Please verify your email address before accessing MedGuard AI features.',
        code: 'EMAIL_NOT_VERIFIED',
      });
      return;
    }
    res.locals.authSession = session;
    res.locals.authUser = {
      uid: String(session.user.id),
      email: session.user.email,
      emailVerified: true,
      provider: 'legacy',
    };
    next();
  }

  const ProfileUpdateSchema = z
    .object({
      full_name: z
        .string()
        .transform(sanitizeFullName)
        .refine((v) => v.length >= 2, 'Enter your full name (at least 2 characters).')
        .refine((v) => v.length <= 120, 'Full name must be 120 characters or fewer.')
        .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'Full name contains invalid characters.')
        .optional(),
      age: z
        .union([z.number().int().min(1, 'Age must be between 1 and 120.').max(120, 'Age must be between 1 and 120.'), z.null()])
        .optional(),
      preferred_language: z.union([SupportedLanguageEnum, z.null()]).optional(),
      gender: z
        .union([z.enum(['female', 'male', 'non_binary', 'prefer_not_to_say']), z.null()])
        .optional(),
      height_cm: z
        .union([
          z.number().min(30, 'Height must be between 30 and 260 cm.').max(260, 'Height must be between 30 and 260 cm.'),
          z.null(),
        ])
        .optional(),
      weight_kg: z
        .union([
          z.number().min(1, 'Weight must be between 1 and 400 kg.').max(400, 'Weight must be between 1 and 400 kg.'),
          z.null(),
        ])
        .optional(),
      emergency_contact_name: z
        .union([
          z
            .string()
            .transform(sanitizeFullName)
            .refine((v) => v.length <= 120, 'Emergency contact name must be 120 characters or fewer.')
            .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'Emergency contact name contains invalid characters.')
            .transform((v) => (v.length === 0 ? null : v)),
          z.null(),
        ])
        .optional(),
      emergency_contact_phone: z
        .union([
          z
            .string()
            .transform((v) => v.trim())
            .refine(
              (v) => v.length === 0 || /^\+?[0-9\s\-()]{7,20}$/.test(v),
              'Enter a valid emergency contact phone number (7–20 digits).',
            )
            .transform((v) => (v.length === 0 ? null : v)),
          z.null(),
        ])
        .optional(),
      onboarding_step: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      onboarding_completed: z.boolean().optional(),
    })
    .strip(); // Explicitly strips any untrusted client fields like user_id

  function issueSessionCookie(
    res: Response,
    userId: number,
    authMethod: 'email_password' | 'google',
    req: Request,
  ): void {
    const { rawToken } = authDbService.createSession(
      userId,
      authMethod,
      req.get('user-agent'),
    );
    res.append('Set-Cookie', buildSessionCookieHeader(rawToken, Math.floor(SESSION_TTL_MS / 1000)));
  }

  app.get('/api/v1/auth/config', (_req: Request, res: Response) => {
    const smtp = getSmtpPublicStatus();
    res.json({
      registration_enabled: true,
      smtp: {
        configured: smtp.configured,
        provider_ready: smtp.provider_ready,
      },
      login_available: true,
      email_verification_available: smtp.provider_ready,
    });
  });

  app.get('/api/v1/auth/me', (req: Request, res: Response) => {
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({
      authenticated: true,
      user: session.user,
      auth_method: session.authMethod,
      ...buildAuthProfileFields(session.user.id),
    });
  });

  // Protected Profile endpoints (always scoped strictly to authenticated + verified session user)
  app.get('/api/v1/profile/me', requireLegacySession, (_req: Request, res: Response) => {
    const session = res.locals.authSession as NonNullable<ReturnType<typeof getAuthenticatedSession>>;
    res.json({
      user: session.user,
      ...buildAuthProfileFields(session.user.id),
    });
  });

  app.put('/api/v1/profile/me', requireLegacySession, (req: Request, res: Response) => {
    if (
      !isAllowedRequestOrigin(
        req.get('origin'),
        req.get('host'),
        req.get('x-forwarded-proto'),
      )
    ) {
      res.status(403).json({ error: 'Forbidden origin for profile update request.' });
      return;
    }

    const session = res.locals.authSession as NonNullable<ReturnType<typeof getAuthenticatedSession>>;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsed = ProfileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        if (!fieldErrors[field]) fieldErrors[field] = issue.message;
      }
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Please check your profile details.',
        field_errors: fieldErrors,
      });
      return;
    }

    try {
      const { user, profile } = authDbService.upsertUserProfile(session.user.id, parsed.data);
      res.json({
        user,
        profile,
        onboarding_completed: profile.onboarding_completed,
        onboarding_step: profile.onboarding_step,
      });
    } catch (err) {
      if (err instanceof AuthDbError && err.code === 'INVALID_INPUT') {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to save your profile right now. Please try again.' });
    }
  });

  app.post('/api/v1/auth/register', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkRegisterRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'Too many registration attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsed = RegisterRequestSchema.safeParse(body);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        if (!fieldErrors[field]) {
          fieldErrors[field] = issue.message;
        }
      }
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Please check your registration details.',
        field_errors: fieldErrors,
      });
      return;
    }

    try {
      const user = await authDbService.registerEmailPasswordUser({
        fullName: parsed.data.full_name,
        email: parsed.data.email,
        password: parsed.data.password,
      });

      let verificationEmailSent = false;
      const smtp = getSmtpPublicStatus();
      if (smtp.provider_ready) {
        try {
          const { rawToken } = authDbService.createEmailVerificationToken(user.id, user.email);
          const sent = await sendVerificationEmail({
            to: user.email,
            fullName: user.full_name,
            rawToken,
          });
          verificationEmailSent = sent.sent;
        } catch {
          verificationEmailSent = false;
        }
      }

      // Issue session cookie so page refresh keeps the user on the Verification Pending screen
      // (all protected profile & dashboard routes still strictly reject unverified sessions with 403).
      issueSessionCookie(res, user.id, 'email_password', req);

      res.status(201).json({
        message: 'Account created successfully.',
        user,
        verification_email_sent: verificationEmailSent,
        onboarding_completed: false,
        onboarding_step: 1,
        next_step: verificationEmailSent
          ? `We sent a verification link to ${user.email}. Click it to verify your email address and continue to profile setup.`
          : smtp.provider_ready
            ? 'Your account was created, but we could not send the verification email right now. Please use Resend verification email below.'
            : 'Email verification is not configured on this server yet.',
      });
    } catch (err) {
      if (err instanceof AuthDbError) {
        if (err.code === 'EMAIL_EXISTS') {
          res.status(409).json({
            error: err.message,
            field_errors: { email: err.message },
          });
          return;
        }
        if (err.code === 'INVALID_INPUT') {
          res.status(400).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({
        error: 'Unable to create your account right now. Please try again later.',
      });
    }
  });

  // #2: Email & Password Login + Server-side Session Management
  app.post('/api/v1/auth/login', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'Too many sign-in attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsed = LoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        if (!fieldErrors[field]) fieldErrors[field] = issue.message;
      }
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Enter your email and password.',
        field_errors: fieldErrors,
      });
      return;
    }

    try {
      const user = await authDbService.verifyEmailPasswordLogin(
        parsed.data.email,
        parsed.data.password,
      );
      issueSessionCookie(res, user.id, 'email_password', req);
      res.json({
        message: 'Signed in successfully.',
        user,
        auth_method: 'email_password',
        ...buildAuthProfileFields(user.id),
      });
    } catch (err) {
      if (err instanceof AuthDbError) {
        if (err.code === 'INVALID_CREDENTIALS') {
          res.status(401).json({ error: err.message });
          return;
        }
        if (err.code === 'ACCOUNT_UNAVAILABLE') {
          res.status(403).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
    }
  });

  app.post('/api/v1/auth/logout', (req: Request, res: Response) => {
    if (
      !isAllowedRequestOrigin(
        req.get('origin'),
        req.get('host'),
        req.get('x-forwarded-proto'),
      )
    ) {
      res.status(403).json({ error: 'Forbidden origin for logout request.' });
      return;
    }
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof rawCookie === 'string' && rawCookie) {
      authDbService.revokeSession(rawCookie);
    }
    res.append('Set-Cookie', buildClearSessionCookieHeader());
    res.json({ message: 'Signed out successfully.' });
  });

  // #3: Gmail SMTP Email Verification Endpoints
  app.post('/api/v1/auth/verify-email', (req: Request, res: Response) => {
    const parsed = VerifyEmailSchema.safeParse(req.body && typeof req.body === 'object' ? req.body : {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification link.' });
      return;
    }

    try {
      const user = authDbService.consumeEmailVerificationToken(parsed.data.token);
      const existingSession = getAuthenticatedSession(req);
      if (!existingSession || existingSession.user.id !== user.id) {
        issueSessionCookie(res, user.id, 'email_password', req);
      }
      res.json({
        message: 'Your email address has been verified.',
        user,
        ...buildAuthProfileFields(user.id),
      });
    } catch (err) {
      if (err instanceof AuthDbError) {
        const status = err.code === 'TOKEN_EXPIRED' ? 410 : 400;
        res.status(status).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to verify your email right now.' });
    }
  });

  app.get('/api/v1/auth/verify-email', (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const parsed = VerifyEmailSchema.safeParse({ token });
    if (!parsed.success) {
      res.status(400).json({ error: 'Verification token is missing or invalid.' });
      return;
    }
    try {
      const user = authDbService.consumeEmailVerificationToken(parsed.data.token);
      const existingSession = getAuthenticatedSession(req);
      if (!existingSession || existingSession.user.id !== user.id) {
        issueSessionCookie(res, user.id, 'email_password', req);
      }
      res.json({
        message: 'Your email address has been verified.',
        user,
        ...buildAuthProfileFields(user.id),
      });
    } catch (err) {
      if (err instanceof AuthDbError) {
        const status = err.code === 'TOKEN_EXPIRED' ? 410 : 400;
        res.status(status).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Unable to verify your email right now.' });
    }
  });

  app.post('/api/v1/auth/resend-verification', async (req: Request, res: Response) => {
    const session = getAuthenticatedSession(req);
    if (
      session &&
      !isAllowedRequestOrigin(
        req.get('origin'),
        req.get('host'),
        req.get('x-forwarded-proto'),
      )
    ) {
      res.status(403).json({ error: 'Forbidden origin for request.' });
      return;
    }

    const smtp = getSmtpPublicStatus();
    if (!smtp.provider_ready) {
      res.status(503).json({
        error: 'Email delivery is not configured on this server yet.',
      });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipLimit = checkResendIpLimit(clientIp);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'Too many verification email requests. Please wait a few minutes.',
      });
      return;
    }

    const parsed = ResendVerificationSchema.safeParse(
      req.body && typeof req.body === 'object' ? req.body : {},
    );
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
      return;
    }

    const targetEmail = session?.user.email ?? parsed.data.email;
    if (!targetEmail) {
      res.status(400).json({ error: 'Enter the email address for your account.' });
      return;
    }

    const emailLimit = checkResendEmailCooldown(targetEmail);
    if (!emailLimit.allowed) {
      res.setHeader('Retry-After', String(emailLimit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'A verification email was just sent. Please wait a minute before trying again.',
      });
      return;
    }

    const genericSuccess = {
      message: 'If an unverified account exists for that email address, a new verification link has been sent.',
    };

    try {
      const targetUser = authDbService.findUserForVerificationResend(targetEmail);
      if (
        !targetUser ||
        targetUser.is_email_verified ||
        targetUser.account_status === 'suspended' ||
        targetUser.account_status === 'disabled'
      ) {
        res.json(genericSuccess);
        return;
      }

      const { rawToken } = authDbService.createEmailVerificationToken(targetUser.id, targetUser.email);
      const result = await sendVerificationEmail({
        to: targetUser.email,
        fullName: targetUser.full_name,
        rawToken,
      });

      if (!result.sent) {
        res.status(500).json({
          error: 'Could not send the verification email right now. Please try again later.',
        });
        return;
      }

      res.json(genericSuccess);
    } catch {
      res.status(500).json({
        error: 'Could not send the verification email right now. Please try again later.',
      });
    }
  });

  // Password Reset: Request reset link (enumeration-resistant, 30-min hashed single-use token)
  app.post('/api/v1/auth/forgot-password', async (req: Request, res: Response) => {
    const smtp = getSmtpPublicStatus();
    if (!smtp.provider_ready) {
      res.status(503).json({
        error: 'Password reset email delivery is not configured on this server yet.',
      });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipLimit = checkForgotPasswordIpLimit(clientIp);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'Too many password reset requests. Please wait a few minutes and try again.',
      });
      return;
    }

    const parsed = ForgotPasswordSchema.safeParse(
      req.body && typeof req.body === 'object' ? req.body : {},
    );
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Enter a valid email address.',
        field_errors: { email: parsed.error.issues[0]?.message || 'Enter a valid email address.' },
      });
      return;
    }

    const targetEmail = parsed.data.email;
    const emailLimit = checkForgotPasswordEmailCooldown(targetEmail);
    if (!emailLimit.allowed) {
      res.setHeader('Retry-After', String(emailLimit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'A reset request was just submitted for that email. Please wait a minute before trying again.',
      });
      return;
    }

    const genericSuccess = {
      message:
        "If an account exists for that email address, we've sent password reset instructions. Please check your inbox and spam folder.",
    };

    // Only accept a request Origin for the reset link base URL if it passes our strict allowlist
    const originHeader = req.get('origin');
    const trustedBaseUrl =
      originHeader &&
      isAllowedRequestOrigin(originHeader, req.get('host'), req.get('x-forwarded-proto'))
        ? new URL(originHeader).origin
        : undefined;

    try {
      const account = authDbService.findUserForPasswordReset(targetEmail);
      if (!account) {
        res.json(genericSuccess);
        return;
      }

      const { rawToken } = authDbService.createPasswordResetToken(
        account.user.id,
        PASSWORD_RESET_TTL_MS,
      );
      const sent = await sendPasswordResetEmail({
        to: account.user.email,
        fullName: account.user.full_name,
        rawToken,
        baseUrl: trustedBaseUrl,
      });

      if (!sent.sent) {
        res.status(500).json({
          error: 'Could not send the password reset email right now. Please try again later.',
        });
        return;
      }

      res.json(genericSuccess);
    } catch {
      res.status(500).json({
        error: 'Could not process your password reset request right now. Please try again later.',
      });
    }
  });

  // Password Reset: Consume single-use token and update password hash (Argon2id)
  app.post('/api/v1/auth/reset-password', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const ipLimit = checkResetPasswordIpLimit(clientIp);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec ?? 60));
      res.status(429).json({
        error: 'Too many password reset attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const parsed = ResetPasswordSchema.safeParse(
      req.body && typeof req.body === 'object' ? req.body : {},
    );
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        if (!fieldErrors[field]) fieldErrors[field] = issue.message;
      }
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Please check your new password.',
        field_errors: fieldErrors,
      });
      return;
    }

    try {
      await authDbService.resetPasswordWithToken({
        rawToken: parsed.data.token,
        newPassword: parsed.data.new_password,
        validatePasswordForEmail: (email, password) => {
          const emailLocal = email.split('@')[0]?.toLowerCase() ?? '';
          if (emailLocal.length >= 4 && password.toLowerCase().includes(emailLocal)) {
            return 'Password should not contain your email name.';
          }
          return null;
        },
      });

      // Clear any existing session cookie in this browser so the user logs in fresh
      res.append('Set-Cookie', buildClearSessionCookieHeader());
      res.json({
        message: 'Your password has been successfully updated.',
      });
    } catch (err) {
      if (err instanceof AuthDbError) {
        if (err.code === 'TOKEN_EXPIRED') {
          res.status(410).json({ error: err.message, code: err.code });
          return;
        }
        if (err.code === 'TOKEN_INVALID' || err.code === 'TOKEN_USED') {
          res.status(400).json({ error: err.message, code: err.code });
          return;
        }
        if (err.code === 'INVALID_INPUT') {
          res.status(400).json({
            error: err.message,
            field_errors: { new_password: err.message },
          });
          return;
        }
        if (err.code === 'ACCOUNT_UNAVAILABLE') {
          res.status(403).json({ error: err.message, code: err.code });
          return;
        }
      }
      res.status(500).json({
        error: 'Unable to reset your password right now. Please try again.',
      });
    }
  });

  // Anakin.io Wire API (Tata 1mg product lookup by slug — server-side secret only)
  const AnakinProductRequestSchema = z.object({
    slug: z.string().trim().min(3, 'Enter a valid Tata 1mg product slug or URL.').max(400),
    raw: z.boolean().optional().default(true),
  });

  app.get('/api/v1/anakin/status', (_req: Request, res: Response) => {
    res.json(getAnakinStatus());
  });

  app.post('/api/v1/anakin/tmg-product', async (req: Request, res: Response) => {
    const parsed = AnakinProductRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product slug request.' });
      return;
    }
    try {
      const product = await lookupTata1mgProductBySlug(parsed.data.slug, {
        raw: parsed.data.raw,
      });
      res.json(product);
    } catch (err) {
      if (err instanceof AnakinLookupError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: 'Unable to fetch product details from Anakin Wire API.' });
    }
  });

  // DrugDB India REST API proxy (https://drugdb.in/v1 — works with or without DRUGDB_API_KEY)
  const DrugDbMatchSchema = z.object({
    items: z
      .array(
        z.object({
          ref: z.string().trim().min(1).max(64),
          name: z.string().trim().min(1).max(200),
        }),
      )
      .min(1)
      .max(20),
  });

  const DrugDbInteractionsSchema = z.object({
    product_ids: z.array(z.string().trim().min(4).max(48)).min(2).max(20),
    patient: z
      .object({
        age_years: z.number().min(0).max(125).optional(),
        sex: z.string().max(20).optional(),
        weight_kg: z.number().positive().max(350).optional(),
        pregnant: z.boolean().optional(),
        renal_impairment: z.boolean().optional(),
        hepatic_impairment: z.boolean().optional(),
      })
      .optional(),
  });

  app.get('/api/v1/drugdb/status', (_req: Request, res: Response) => {
    res.json(getDrugDbStatus());
  });

  app.get('/api/v1/drugdb/search', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q || q.length > 160) {
      res.status(400).json({ error: 'Provide a search query between 1 and 160 characters.' });
      return;
    }
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : '';
    const type = rawType === 'drug' || rawType === 'otc' ? rawType : undefined;
    const rawIn = typeof req.query.in === 'string' ? req.query.in.trim().toLowerCase() : 'name';
    const inField: 'name' | 'use' | 'side_effect' =
      rawIn === 'use' || rawIn === 'side_effect' ? rawIn : 'name';
    const limitNum =
      typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 10;
    const offsetNum =
      typeof req.query.offset === 'string' ? Number.parseInt(req.query.offset, 10) : 0;

    try {
      const result = await searchDrugDb({
        q,
        type,
        inField,
        limit: Number.isFinite(limitNum) ? limitNum : 10,
        offset: Number.isFinite(offsetNum) && offsetNum >= 0 ? offsetNum : 0,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DrugDbError) {
        if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Unable to search DrugDB.' });
    }
  });

  app.get('/api/v1/drugdb/products/:productId', async (req: Request, res: Response) => {
    try {
      const product = await getDrugDbProduct(String(req.params.productId || ''));
      res.json(product);
    } catch (err) {
      if (err instanceof DrugDbError) {
        if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Unable to fetch DrugDB product details.' });
    }
  });

  app.post('/api/v1/drugdb/match', async (req: Request, res: Response) => {
    const parsed = DrugDbMatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid match request.' });
      return;
    }
    try {
      const result = await matchDrugDbNames(parsed.data.items);
      res.json(result);
    } catch (err) {
      if (err instanceof DrugDbError) {
        if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Unable to match names with DrugDB.' });
    }
  });

  app.post('/api/v1/drugdb/interactions', async (req: Request, res: Response) => {
    const parsed = DrugDbInteractionsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Select at least 2 valid DrugDB products.' });
      return;
    }
    try {
      const result = await checkDrugDbInteractions(parsed.data);
      res.json(result);
    } catch (err) {
      if (err instanceof DrugDbError) {
        if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Unable to check interactions via DrugDB.' });
    }
  });

  // Check optional local Python OpenCV + Microsoft TrOCR microservice status
  app.get('/api/v1/ocr/status', async (_req: Request, res: Response) => {
    const status = await checkTrOCRServiceHealth();
    res.json(status);
  });

  // Recognition evaluation endpoints (CER, WER, medicine-name & dosage accuracy)
  app.get('/api/v1/evaluation/results', (_req: Request, res: Response) => {
    res.json(buildEvaluationSummary());
  });

  app.post('/api/v1/evaluation/record', (req: Request, res: Response) => {
    const parsed = EvaluationInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid evaluation input.' });
      return;
    }
    const created = recordEvaluation(parsed.data);
    res.status(201).json({ record: created, summary: buildEvaluationSummary() });
  });

  app.delete('/api/v1/evaluation/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const removed = deleteEvaluation(id);
    if (!removed) {
      res.status(404).json({ error: 'Evaluation record not found.' });
      return;
    }
    res.json(buildEvaluationSummary());
  });

  app.get('/api/v1/medicines/search', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
    const limitParam = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 40;
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(1, limitParam), 100) : 40;
    res.json(medicineCatalogEngine.search(q, limit));
  });

  // Optional Kaggle / NRCeS CSV import into live persistent index
  app.post('/api/v1/medicines/import-csv', requireVerifiedSession, csvUpload.single('file'), (req: Request, res: Response) => {
    try {
      if (!req.file || req.file.size === 0) {
        res.status(400).json({ error: 'Please select a non-empty CSV file.' });
        return;
      }
      const csvText = req.file.buffer.toString('utf8');
      const sourceLabel = path.basename(req.file.originalname || 'Custom CSV Import').slice(0, 80);
      const result = medicineCatalogEngine.importCsvText(csvText, 50000, sourceLabel);
      res.json({ ...result, source_name: sourceLabel, stats: medicineCatalogEngine.getStats() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to parse CSV catalog file.';
      res.status(400).json({ error: message });
    }
  });

  // Manual safety verification endpoint (uses exact same DrugDB + catalog + safety pipeline)
  app.post('/api/v1/medicines/check-manual', requireVerifiedSession, async (req: Request, res: Response) => {
    const startedAtMs = Date.now();
    const parsed = ManualCheckSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid medicine list.',
      });
      return;
    }

    try {
      const analysis = await medicineCatalogEngine.verifyAndAnalyze({
        extracted: parsed.data.medicines.map((m) => ({
          brand_name_raw: m.brand_name_raw,
          strength: m.strength || undefined,
          dosage_form_raw: m.dosage_form_raw || undefined,
          dosage: m.dosage || 'Not specified',
          frequency: m.frequency || 'Not specified',
          duration: m.duration || 'Not specified',
          total_quantity: m.total_quantity || 'Not specified',
          alternative_brands: m.alternative_brands,
          ocr_confidence: typeof m.ocr_confidence === 'number' ? m.ocr_confidence : null,
          ocr_confidence_source: typeof m.ocr_confidence === 'number' ? 'vision_estimate' : 'unavailable',
        })),
        document_type: parsed.data.document_type || 'Manual Medication List',
        doctor_notes: parsed.data.doctor_notes || '',
        source_mode: 'manual',
        startedAtMs,
      });
      res.json(analysis);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to run safety checks.';
      res.status(500).json({ error: message });
    }
  });

  // Stage 1 -> 5: Upload prescription image -> Gemini Vision OCR -> DrugDB / Catalog Match -> Safety Checks
  app.post('/api/v1/prescriptions/analyze', requireVerifiedSession, imageUpload.single('file'), async (req: Request, res: Response) => {
    const startedAtMs = Date.now();

    try {
      if (!req.file || !req.file.buffer || req.file.size === 0) {
        res.status(400).json({ error: 'Please upload a non-empty prescription image (JPG, PNG, or WEBP).' });
        return;
      }

      const detectedMime = detectImageMimeFromMagicBytes(req.file.buffer);
      if (!detectedMime || !ALLOWED_IMAGE_MIME.has(detectedMime)) {
        res.status(400).json({ error: 'The uploaded file is not a valid JPG, PNG, or WEBP image.' });
        return;
      }

      const safeFilename = path.basename(req.file.originalname || 'prescription').slice(0, 120);

      // Stages 1 & 2: Optional OpenCV preprocessing + Microsoft TrOCR line recognition
      // Falls back gracefully to Gemini Vision-only when the Python microservice is offline.
      const preprocessing = await runOpenCvAndTrOCR(req.file.buffer, detectedMime, safeFilename);
      const trocrLines = preprocessing.trocr_status === 'ready' ? preprocessing.lines : undefined;

      // Stage 3: Gemini Vision comparison & structured extraction (never invents unreadable names)
      const extraction = await extractPrescriptionFromImage(
        req.file.buffer,
        detectedMime,
        trocrLines,
        {
          preprocessedPreviewDataUrl: preprocessing.preprocessed_preview_data_url,
          skewAngleDeg: preprocessing.skew_angle_deg,
        },
      );

      // Stage 4+: DrugDB primary + exact-first Indian catalog match + safety checks
      const analysis = await medicineCatalogEngine.verifyAndAnalyze({
        extracted: extraction.medicines,
        document_type: extraction.document_type,
        detected_language: extraction.detected_language,
        doctor_notes: extraction.doctor_notes,
        doctor_notes_original: extraction.doctor_notes_original,
        source_mode: 'image_ocr',
        source_filename: safeFilename,
        ocr_model_used: extraction.ocr_model_used,
        preprocessing,
        startedAtMs,
      });

      const requestedLangRaw =
        typeof req.body?.output_language === 'string' ? req.body.output_language : 'en';
      const langParse = SupportedLanguageEnum.safeParse(requestedLangRaw);
      const outputLang = langParse.success ? langParse.data : 'en';

      if (outputLang !== 'en') {
        try {
          const translated = await translateAnalysisReport(analysis, outputLang);
          res.json(translated);
          return;
        } catch (trErr) {
          console.warn(
            '[analyze] translation fallback to English:',
            trErr instanceof Error ? trErr.message.slice(0, 160) : String(trErr),
          );
          res.json(analysis);
          return;
        }
      }

      res.json(analysis);
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Prescription analysis failed.';
      let statusCode = 500;
      let userMessage = rawMessage;

      if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
        statusCode = 502;
        userMessage = 'Please check the GEMINI_API_KEY configuration in Settings > Secrets.';
      } else if (isDailyQuotaError(err)) {
        statusCode = 429;
        userMessage = 'Free-tier daily AI limit reached. Please try again later or select a billing-enabled API key in Settings > Secrets.';
      } else if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
        statusCode = 429;
        userMessage = 'Vision service rate limit reached. Please wait a moment and try again.';
      } else if (rawMessage.includes('GEMINI_API_KEY is not configured')) {
        statusCode = 503;
      } else if (isServiceBusyError(err)) {
        statusCode = 503;
        userMessage = 'The AI vision service is temporarily busy. Please wait a few seconds and try uploading again.';
      }

      console.error(`[analyze] failed (${statusCode}):`, rawMessage.slice(0, 200));
      res.status(statusCode).json({ error: userMessage });
    }
  });

  // Elder-friendly audio synthesis (Gemini 3.8 Flash Lite TTS via v1beta audioAi)
  app.post('/api/v1/audio/speak', requireVerifiedSession, async (req: Request, res: Response) => {
    const parsed = SpeakRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid audio request.',
      });
      return;
    }

    try {
      const result = await synthesizeElderFriendlyAudio({
        language: parsed.data.language,
        scope: parsed.data.scope,
        medicineIndex: parsed.data.medicine_index,
        voice: parsed.data.voice,
        doctorNotes: parsed.data.doctor_notes,
        medicines: parsed.data.medicines,
        warnings: parsed.data.safety_warnings,
      });
      res.json(result);
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to generate audio right now.';
      let statusCode = 500;
      let userMessage = rawMessage;

      if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
        statusCode = 502;
        userMessage = 'Please check the GEMINI_API_KEY configuration in Settings > Secrets.';
      } else if (isDailyQuotaError(err)) {
        statusCode = 429;
        userMessage = 'Free-tier daily AI limit reached. Please try again later or select a billing-enabled API key in Settings > Secrets.';
      } else if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
        statusCode = 429;
        userMessage = 'Voice service rate limit reached. Please wait a moment and try again.';
      } else if (rawMessage.includes('GEMINI_API_KEY is not configured')) {
        statusCode = 503;
      } else if (isServiceBusyError(err)) {
        statusCode = 503;
        userMessage = 'The voice service is temporarily busy. Please wait a few seconds and try again.';
      }

      res.status(statusCode).json({ error: userMessage });
    }
  });

  // Translate an existing analysis report into any supported language
  app.post('/api/v1/prescriptions/translate', requireVerifiedSession, async (req: Request, res: Response) => {
    const parsed = TranslateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid translation request.',
      });
      return;
    }

    try {
      const translated = await translateAnalysisReport(
        parsed.data.analysis,
        parsed.data.target_language,
      );
      res.json(translated);
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Unable to translate report right now.';
      let statusCode = 500;
      let userMessage = rawMessage;
      if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
        statusCode = 502;
        userMessage = 'Please check the GEMINI_API_KEY configuration in Settings > Secrets.';
      } else if (isDailyQuotaError(err)) {
        statusCode = 429;
        userMessage = 'Free-tier daily AI limit reached. Please try again later or select a billing-enabled API key in Settings > Secrets.';
      } else if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
        statusCode = 429;
        userMessage = 'Translation rate limit reached. Please wait a moment and try again.';
      } else if (rawMessage.includes('GEMINI_API_KEY is not configured')) {
        statusCode = 503;
      } else if (isServiceBusyError(err)) {
        statusCode = 503;
        userMessage = 'The translation service is temporarily busy. Please wait a few seconds and try again.';
      }
      res.status(statusCode).json({ error: userMessage });
    }
  });

  // Multer & JSON error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'File is too large. Maximum allowed image size is 15 MB.' });
        return;
      }
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof Error) {
      res.status(400).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Unexpected server error.' });
  });

  // Never let unknown /api/* paths fall through to the SPA HTML response
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Serve Vite in dev or built dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MedGuard AI server running on http://0.0.0.0:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start MedGuard AI server:', err);
  process.exit(1);
});
