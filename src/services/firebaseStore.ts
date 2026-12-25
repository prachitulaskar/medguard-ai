import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  FieldValue,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  FIREBASE_AUTH_PROVIDERS_URL,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type {
  AuthProvider,
  HistoryEntry,
  PrescriptionAnalysisResponse,
  ProfileResponse,
  PublicUser,
  UserGender,
  UserProfile,
} from '../types';

// Validation constants synchronized verbatim with firebase-blueprint.json
export const BLUEPRINT_LIMITS = {
  UID_MAX: 128,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  NAME_MAX: 120,
  EMAIL_MAX: 254,
  EMAIL_PATTERN: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  LANG_MIN: 2,
  LANG_MAX: 16,
  PHONE_MAX: 24,
  PHONE_PATTERN: /^$|^\+?[0-9\s\-()]{7,20}$/,
  AGE_MIN: 1,
  AGE_MAX: 120,
  HEIGHT_MIN: 30,
  HEIGHT_MAX: 260,
  WEIGHT_MIN: 1,
  WEIGHT_MAX: 400,
  DOC_TYPE_MAX: 120,
  FILENAME_MAX: 200,
  NOTES_MAX: 2000,
  MEDICINE_NAMES_MAX: 40,
  MEDICINE_NAME_LEN_MAX: 160,
  MAX_ANALYSES_FETCH: 25,
} as const;

const ALLOWED_GENDERS = new Set<UserGender>([
  'female',
  'male',
  'non_binary',
  'prefer_not_to_say',
]);

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (value && typeof value === 'object' && 'seconds' in value && typeof (value as { seconds?: unknown }).seconds === 'number') {
    return new Date((value as { seconds: number }).seconds * 1000).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

function clampString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function safeDocId(rawId: string, prefix = 'id'): string {
  const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, BLUEPRINT_LIMITS.UID_MAX);
  return cleaned || `${prefix}_${Date.now()}`;
}

/**
 * Recursively strips `undefined` values so Firestore setDoc/updateDoc never throws
 * "Unsupported field value: undefined". Preserves primitives, arrays, and plain objects.
 */
function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (
    value &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Timestamp) &&
    !(value instanceof FieldValue)
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

// Prevents duplicate concurrent create attempts when onAuthStateChanged and onSuccess fire together
const inFlightProfileLoads = new Map<string, Promise<ProfileResponse>>();

export function deriveAuthProvider(fbUser: FirebaseUser): AuthProvider {
  const providers = new Set(fbUser.providerData.map((p) => p.providerId));
  const hasPassword = providers.has('password');
  const hasGoogle = providers.has('google.com');
  if (hasPassword && hasGoogle) return 'both';
  if (hasGoogle) return 'google';
  return 'email_password';
}

export function deriveAuthMethod(fbUser: FirebaseUser): 'email_password' | 'google' {
  const providers = fbUser.providerData.map((p) => p.providerId);
  if (providers.includes('google.com') && !providers.includes('password')) {
    return 'google';
  }
  return 'email_password';
}

function mapDocToProfileResponse(
  fbUser: FirebaseUser,
  rawData: Record<string, unknown> | null,
): ProfileResponse {
  const email = (fbUser.email || '').trim().toLowerCase();
  const provider = deriveAuthProvider(fbUser);
  const createdAt = rawData ? timestampToIso(rawData.createdAt) : fbUser.metadata.creationTime || new Date().toISOString();
  const updatedAt = rawData ? timestampToIso(rawData.updatedAt) : createdAt;

  const fullName =
    clampString(rawData?.fullName, BLUEPRINT_LIMITS.NAME_MAX) ||
    clampString(fbUser.displayName, BLUEPRINT_LIMITS.NAME_MAX) ||
    clampString(email.split('@')[0], BLUEPRINT_LIMITS.NAME_MAX) ||
    'MedGuard User';

  const user: PublicUser = {
    id: fbUser.uid,
    full_name: fullName,
    email,
    auth_provider: (rawData?.authProvider as AuthProvider) || provider,
    is_email_verified: fbUser.emailVerified,
    account_status: fbUser.emailVerified ? 'active' : 'pending_verification',
    created_at: createdAt,
    updated_at: updatedAt,
  };

  if (!rawData) {
    return {
      user,
      profile: null,
      onboarding_completed: false,
      onboarding_step: 1,
    };
  }

  const onboardingStep =
    rawData.onboardingStep === 2 || rawData.onboardingStep === 3 ? rawData.onboardingStep : 1;
  const onboardingCompleted = rawData.onboardingCompleted === true;

  const profile: UserProfile = {
    user_id: fbUser.uid,
    age: typeof rawData.age === 'number' && Number.isInteger(rawData.age) ? rawData.age : null,
    preferred_language:
      typeof rawData.preferredLanguage === 'string' ? rawData.preferredLanguage : null,
    gender:
      typeof rawData.gender === 'string' && ALLOWED_GENDERS.has(rawData.gender as UserGender)
        ? (rawData.gender as UserGender)
        : null,
    height_cm: typeof rawData.heightCm === 'number' ? rawData.heightCm : null,
    weight_kg: typeof rawData.weightKg === 'number' ? rawData.weightKg : null,
    emergency_contact_name:
      typeof rawData.emergencyContactName === 'string' ? rawData.emergencyContactName : null,
    emergency_contact_phone:
      typeof rawData.emergencyContactPhone === 'string' ? rawData.emergencyContactPhone : null,
    onboarding_step: onboardingStep,
    onboarding_completed: onboardingCompleted,
    created_at: createdAt,
    updated_at: updatedAt,
  };

  return {
    user,
    profile,
    onboarding_completed: onboardingCompleted,
    onboarding_step: onboardingStep,
  };
}

export async function loadOrCreateUserProfile(
  fbUser: FirebaseUser,
  preferredName?: string,
): Promise<ProfileResponse> {
  const existingPromise = inFlightProfileLoads.get(fbUser.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<ProfileResponse> => {
    const path = `users/${fbUser.uid}`;
    const ref = doc(db, 'users', fbUser.uid);

    let snapData: Record<string, unknown> | null = null;
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        snapData = snap.data() as Record<string, unknown>;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (snapData) {
      return mapDocToProfileResponse(fbUser, snapData);
    }

    // Security rule requires email_verified == true for all writes.
    // Unverified users wait on VerificationPendingView until verified.
    if (!fbUser.emailVerified) {
      return mapDocToProfileResponse(fbUser, null);
    }

    // Refresh ID token before initial profile creation so email_verified/email claims are current.
    await fbUser.getIdToken(true).catch(() => {
      // Proceed with existing token if offline/transient refresh error occurs
    });

    const email = (fbUser.email || '').trim().toLowerCase();
    const fullName =
      clampString(preferredName, BLUEPRINT_LIMITS.NAME_MAX) ||
      clampString(fbUser.displayName, BLUEPRINT_LIMITS.NAME_MAX) ||
      clampString(email.split('@')[0], BLUEPRINT_LIMITS.NAME_MAX) ||
      'MedGuard User';

    const authProvider = deriveAuthProvider(fbUser);

    const payload = {
      uid: fbUser.uid,
      fullName,
      email,
      authProvider,
      onboardingStep: 1,
      onboardingCompleted: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(ref, payload);
    } catch (error) {
      // Handle cross-tab create race: if another tab created the doc between getDoc and setDoc,
      // Firestore evaluates setDoc as an update and rejects immutable createdAt/uid/email.
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code === 'permission-denied') {
        const retrySnap = await getDoc(ref).catch(() => null);
        if (retrySnap?.exists()) {
          return mapDocToProfileResponse(fbUser, retrySnap.data() as Record<string, unknown>);
        }
      }
      handleFirestoreError(error, OperationType.CREATE, path);
    }

    const nowIso = new Date().toISOString();
    return mapDocToProfileResponse(fbUser, {
      uid: fbUser.uid,
      fullName,
      email,
      authProvider,
      onboardingStep: 1,
      onboardingCompleted: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  })();

  inFlightProfileLoads.set(fbUser.uid, task);
  try {
    return await task;
  } finally {
    if (inFlightProfileLoads.get(fbUser.uid) === task) {
      inFlightProfileLoads.delete(fbUser.uid);
    }
  }
}

export interface ProfileUpdateInput {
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
}

export async function saveUserProfile(
  fbUser: FirebaseUser,
  updates: ProfileUpdateInput,
): Promise<ProfileResponse> {
  const path = `users/${fbUser.uid}`;
  const ref = doc(db, 'users', fbUser.uid);

  // Ensure profile doc exists first
  const existingSnap = await getDoc(ref).catch((error) => {
    handleFirestoreError(error, OperationType.GET, path);
  });

  if (!existingSnap.exists()) {
    await loadOrCreateUserProfile(fbUser, updates.full_name);
  }

  const sanitized: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (typeof updates.full_name === 'string') {
    const clean = clampString(updates.full_name.replace(/\s+/g, ' '), BLUEPRINT_LIMITS.NAME_MAX);
    if (clean.length >= 1) sanitized.fullName = clean;
  }
  if (updates.age === null) {
    sanitized.age = null;
  } else if (typeof updates.age === 'number' && Number.isInteger(updates.age)) {
    if (updates.age >= BLUEPRINT_LIMITS.AGE_MIN && updates.age <= BLUEPRINT_LIMITS.AGE_MAX) {
      sanitized.age = updates.age;
    }
  }
  if (updates.preferred_language === null) {
    sanitized.preferredLanguage = null;
  } else if (typeof updates.preferred_language === 'string') {
    const lang = clampString(updates.preferred_language, BLUEPRINT_LIMITS.LANG_MAX);
    if (lang.length >= BLUEPRINT_LIMITS.LANG_MIN) sanitized.preferredLanguage = lang;
  }
  if (updates.gender === null) {
    sanitized.gender = null;
  } else if (typeof updates.gender === 'string' && ALLOWED_GENDERS.has(updates.gender)) {
    sanitized.gender = updates.gender;
  }
  if (updates.height_cm === null) {
    sanitized.heightCm = null;
  } else if (
    typeof updates.height_cm === 'number' &&
    Number.isFinite(updates.height_cm) &&
    updates.height_cm >= BLUEPRINT_LIMITS.HEIGHT_MIN &&
    updates.height_cm <= BLUEPRINT_LIMITS.HEIGHT_MAX
  ) {
    sanitized.heightCm = Math.round(updates.height_cm * 10) / 10;
  }
  if (updates.weight_kg === null) {
    sanitized.weightKg = null;
  } else if (
    typeof updates.weight_kg === 'number' &&
    Number.isFinite(updates.weight_kg) &&
    updates.weight_kg >= BLUEPRINT_LIMITS.WEIGHT_MIN &&
    updates.weight_kg <= BLUEPRINT_LIMITS.WEIGHT_MAX
  ) {
    sanitized.weightKg = Math.round(updates.weight_kg * 10) / 10;
  }
  if (updates.emergency_contact_name === null) {
    sanitized.emergencyContactName = null;
  } else if (typeof updates.emergency_contact_name === 'string') {
    sanitized.emergencyContactName =
      clampString(updates.emergency_contact_name, BLUEPRINT_LIMITS.NAME_MAX) || null;
  }
  if (updates.emergency_contact_phone === null) {
    sanitized.emergencyContactPhone = null;
  } else if (typeof updates.emergency_contact_phone === 'string') {
    const phone = clampString(updates.emergency_contact_phone, BLUEPRINT_LIMITS.PHONE_MAX);
    if (!phone || BLUEPRINT_LIMITS.PHONE_PATTERN.test(phone)) {
      sanitized.emergencyContactPhone = phone || null;
    }
  }
  if (
    updates.onboarding_step === 1 ||
    updates.onboarding_step === 2 ||
    updates.onboarding_step === 3
  ) {
    sanitized.onboardingStep = updates.onboarding_step;
  }
  if (typeof updates.onboarding_completed === 'boolean') {
    sanitized.onboardingCompleted = updates.onboarding_completed;
  }

  try {
    await updateDoc(ref, sanitized);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const refreshed = await getDoc(ref).catch((error) => {
    handleFirestoreError(error, OperationType.GET, path);
  });
  return mapDocToProfileResponse(fbUser, refreshed.exists() ? (refreshed.data() as Record<string, unknown>) : null);
}

export async function fetchUserAnalyses(uid: string): Promise<HistoryEntry[]> {
  if (!uid || !auth.currentUser) return [];
  const path = `users/${uid}/analyses`;
  try {
    const q = query(
      collection(db, 'users', uid, 'analyses'),
      where('userId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(BLUEPRINT_LIMITS.MAX_ANALYSES_FETCH),
    );
    const snap = await getDocs(q);
    const results: HistoryEntry[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      if (data.reportData && typeof data.reportData === 'object') {
        const analysis = data.reportData as PrescriptionAnalysisResponse;
        results.push({
          analysis: {
            ...analysis,
            analysis_id: analysis.analysis_id || docSnap.id,
          },
        });
      }
    });
    return results;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserAnalysis(
  fbUser: FirebaseUser,
  analysis: PrescriptionAnalysisResponse,
): Promise<void> {
  if (!fbUser.emailVerified) return;
  const docId = safeDocId(analysis.analysis_id, 'rx');
  const path = `users/${fbUser.uid}/analyses/${docId}`;
  const ref = doc(db, 'users', fbUser.uid, 'analyses', docId);

  // Strip bulky/binary fields before saving to Firestore (1MB doc limit & quota efficiency)
  const { preprocessing: _preprocessing, ...compactRest } = analysis;
  const compactReport = stripUndefinedDeep({
    ...compactRest,
    analysis_id: docId,
    doctor_notes: clampString(analysis.doctor_notes, BLUEPRINT_LIMITS.NOTES_MAX),
    medicines: (analysis.medicines || []).slice(0, BLUEPRINT_LIMITS.MEDICINE_NAMES_MAX).map((m) => ({
      ...m,
      image_url: null,
    })),
    safety_warnings: (analysis.safety_warnings || []).slice(0, 40),
  });

  const medicineNames = (analysis.medicines || [])
    .slice(0, BLUEPRINT_LIMITS.MEDICINE_NAMES_MAX)
    .map((m) => clampString(m.matched_brand_name ?? m.brand_name_raw, BLUEPRINT_LIMITS.MEDICINE_NAME_LEN_MAX))
    .filter(Boolean);

  const clampCount = (n: unknown) => {
    const val = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0;
    return Math.max(0, Math.min(100, val));
  };

  const cleanLang = analysis.active_language
    ? clampString(analysis.active_language, BLUEPRINT_LIMITS.LANG_MAX)
    : '';
  const cleanFilename = analysis.source_filename
    ? clampString(analysis.source_filename, BLUEPRINT_LIMITS.FILENAME_MAX)
    : '';

  // Keep serverTimestamp() sentinels OUTSIDE stripUndefinedDeep so they remain Firestore FieldValues.
  const payload = {
    analysisId: docId,
    userId: fbUser.uid,
    sourceMode: analysis.source_mode === 'manual' ? 'manual' : 'image_ocr',
    documentType: clampString(analysis.document_type, BLUEPRINT_LIMITS.DOC_TYPE_MAX) || 'Prescription',
    activeLanguage: cleanLang.length >= BLUEPRINT_LIMITS.LANG_MIN ? cleanLang : null,
    sourceFilename: cleanFilename || null,
    doctorNotes: clampString(analysis.doctor_notes, BLUEPRINT_LIMITS.NOTES_MAX),
    summaryTotal: clampCount(analysis.summary?.total),
    summaryGreen: clampCount(analysis.summary?.green_count),
    summaryYellow: clampCount(analysis.summary?.yellow_count),
    summaryRed: clampCount(analysis.summary?.red_count),
    summaryHighWarnings: clampCount(analysis.summary?.high_warning_count),
    medicineNames,
    reportData: compactReport,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  let opType: OperationType = OperationType.WRITE;
  try {
    opType = OperationType.GET;
    const existing = await getDoc(ref);
    if (existing.exists()) {
      opType = OperationType.UPDATE;
      await updateDoc(ref, {
        documentType: payload.documentType,
        activeLanguage: payload.activeLanguage,
        doctorNotes: payload.doctorNotes,
        summaryTotal: payload.summaryTotal,
        summaryGreen: payload.summaryGreen,
        summaryYellow: payload.summaryYellow,
        summaryRed: payload.summaryRed,
        summaryHighWarnings: payload.summaryHighWarnings,
        medicineNames: payload.medicineNames,
        reportData: payload.reportData,
        updatedAt: serverTimestamp(),
      });
    } else {
      opType = OperationType.CREATE;
      await setDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, opType, path);
  }
}

export async function deleteUserAnalysis(uid: string, analysisId: string): Promise<void> {
  const docId = safeDocId(analysisId, 'rx');
  const path = `users/${uid}/analyses/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'analyses', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearUserAnalyses(uid: string, analysisIds: string[]): Promise<void> {
  if (!analysisIds.length) return;
  const path = `users/${uid}/analyses`;
  try {
    const batch = writeBatch(db);
    for (const id of analysisIds.slice(0, 100)) {
      const docId = safeDocId(id, 'rx');
      batch.delete(doc(db, 'users', uid, 'analyses', docId));
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function mapFirebaseAuthError(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/email-already-in-use':
      return 'An account already exists for this email address. Try logging in instead.';
    case 'auth/weak-password':
      return 'Choose a stronger password (at least 8 characters with uppercase, lowercase, number, and symbol).';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In was closed before finishing.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/account-exists-with-different-credential':
      return 'This email is already linked to another sign-in method. Please sign in with your original method.';
    case 'auth/operation-not-allowed':
      return `Email/Password Sign-In needs to be enabled in Firebase Console (${FIREBASE_AUTH_PROVIDERS_URL}). You can use Continue with Google in the meantime.`;
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact support.';
    default:
      return error instanceof Error && error.message && !error.message.includes('Firebase:')
        ? error.message
        : 'Unable to complete authentication right now. Please try again.';
  }
}
