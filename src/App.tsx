import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Bell, Check, CheckCircle2, Loader2, Timer, User, X } from 'lucide-react';
import { onAuthStateChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import type {
  CatalogStatsResponse,
  HistoryEntry,
  PrescriptionAnalysisResponse,
  ProfileResponse,
  PublicUser,
  UserProfile,
  VerifiedMedicine,
} from './types';
import { auth } from './services/firebase';
import {
  clearUserAnalyses,
  deleteUserAnalysis,
  deriveAuthMethod,
  fetchUserAnalyses,
  loadOrCreateUserProfile,
  saveUserAnalysis,
} from './services/firebaseStore';
import {
  clearUserLocalPrescriptionImages,
  deleteLocalPrescriptionImage,
  getLocalPrescriptionImageUrl,
  revokeCachedLocalImageUrls,
  saveLocalPrescriptionImage,
} from './services/localPrescriptionImages';
import { UploadWorkspace } from './components/UploadWorkspace';
import { ManualCheckView, type ManualEntryRow } from './components/ManualCheckView';
import { CatalogView } from './components/CatalogView';
import { HistoryView } from './components/HistoryView';
import { AuthLandingView } from './components/AuthLandingView';
import { VerificationPendingView } from './components/VerificationPendingView';
import { OnboardingView } from './components/OnboardingView';
import { AccountView } from './components/AccountView';
import { LegalModal, type LegalDocType } from './components/LegalModal';
import { BrandLogo } from './components/BrandLogo';
import { ResetPasswordView } from './components/ResetPasswordView';
import { RemindersView } from './components/RemindersView';
import { useReminderEngine, type PendingSwAction } from './hooks/useReminderEngine';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguageCode } from './i18n/languages';
import { getUiStrings } from './i18n/uiStrings';

type AppTab = 'analyze' | 'manual' | 'catalog' | 'history' | 'reminders' | 'account';

const LANGUAGE_STORAGE_KEY = 'medguard_language_v1';
const MAX_HISTORY_ITEMS = 25;

function loadLanguage(): SupportedLanguageCode {
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw && SUPPORTED_LANGUAGE_CODES.includes(raw as SupportedLanguageCode)) {
      return raw as SupportedLanguageCode;
    }
  } catch {
    // Ignore storage errors
  }
  return 'en';
}

interface SessionResult {
  authenticated: boolean;
  verified: boolean;
  onboardingCompleted: boolean;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('analyze');
  const [language, setLanguage] = useState<SupportedLanguageCode>(() => loadLanguage());
  const [analysis, setAnalysis] = useState<PrescriptionAnalysisResponse | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogStats, setCatalogStats] = useState<CatalogStatsResponse | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [manualSeedRows, setManualSeedRows] = useState<ManualEntryRow[] | null>(null);
  const [manualSeedNotes, setManualSeedNotes] = useState('');

  // Firebase Auth & Cloud Firestore session state (readiness-gated via onAuthStateChanged)
  const [authLoading, setAuthLoading] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authMethod, setAuthMethod] = useState<'email_password' | 'google' | undefined>(undefined);
  const [registerMeta, setRegisterMeta] = useState<{
    notice?: string;
    verificationEmailSent?: boolean;
  } | null>(null);
  const [verifyBanner, setVerifyBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [legalDoc, setLegalDoc] = useState<LegalDocType | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'signup' | 'forgot'>('login');
  const [skipSplashOnAuth, setSkipSplashOnAuth] = useState(false);
  const [importAnalysisForReminders, setImportAnalysisForReminders] =
    useState<PrescriptionAnalysisResponse | null>(null);
  const [pendingSwAction, setPendingSwAction] = useState<PendingSwAction | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlActionHandledRef = useRef(false);
  const activeAnalysisIdRef = useRef<string | null>(null);

  const t = getUiStrings(language);

  const reminderEngine = useReminderEngine(
    firebaseUser,
    Boolean(currentUser?.is_email_verified && profile?.onboarding_completed),
    pendingSwAction,
    () => setPendingSwAction(null),
  );

  const syncPreferredLanguage = useCallback((nextProfile: UserProfile | null | undefined) => {
    const pref = nextProfile?.preferred_language;
    if (pref && SUPPORTED_LANGUAGE_CODES.includes(pref as SupportedLanguageCode)) {
      const code = pref as SupportedLanguageCode;
      setLanguage(code);
      try {
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  const syncUserSession = useCallback(
    async (fbUser: FirebaseUser | null): Promise<SessionResult> => {
      if (!fbUser) {
        setFirebaseUser(null);
        setCurrentUser(null);
        setProfile(null);
        setAuthMethod(undefined);
        setHistory([]);
        return { authenticated: false, verified: false, onboardingCompleted: false };
      }

      setFirebaseUser(fbUser);
      setAuthMethod(deriveAuthMethod(fbUser));

      try {
        const profResp = await loadOrCreateUserProfile(fbUser);
        setCurrentUser(profResp.user);
        setProfile(profResp.profile);
        syncPreferredLanguage(profResp.profile);

        if (fbUser.emailVerified) {
          const saved = await fetchUserAnalyses(fbUser.uid).catch(() => [] as HistoryEntry[]);
          setHistory(saved);
        } else {
          setHistory([]);
        }

        return {
          authenticated: true,
          verified: fbUser.emailVerified,
          onboardingCompleted: profResp.onboarding_completed,
        };
      } catch {
        // Fallback so UI doesn't hang if profile fetch throws temporarily
        return {
          authenticated: true,
          verified: fbUser.emailVerified,
          onboardingCompleted: false,
        };
      }
    },
    [syncPreferredLanguage],
  );

  const loadSession = useCallback(async (): Promise<SessionResult> => {
    const active = auth.currentUser;
    if (active) {
      await active.reload().catch(() => {
        // Ignore transient reload failure
      });
      await active.getIdToken(true).catch(() => {
        // Refresh token so email_verified claim is current for Firestore security rules
      });
    }
    return syncUserSession(auth.currentUser);
  }, [syncUserSession]);

  const handleLanguageChange = (nextLang: SupportedLanguageCode) => {
    setLanguage(nextLang);
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, nextLang);
    } catch {
      // Ignore storage errors
    }
  };

  // Fetch public catalog stats once on mount
  useEffect(() => {
    fetch('/api/v1/medicines/stats')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setCatalogStats(data as CatalogStatsResponse);
      })
      .catch(() => {
        // Non-fatal
      });
  }, []);

  // Handle URL parameters once (?reset_token=...) and subscribe to Firebase Auth state
  useEffect(() => {
    if (!urlActionHandledRef.current) {
      urlActionHandledRef.current = true;
      const params = new URLSearchParams(window.location.search);
      const urlResetToken = params.get('reset_token');
      const authError = params.get('auth_error');
      const urlTab = params.get('tab');
      const urlAction = params.get('action');
      const urlReminderId = params.get('reminderId');
      const urlDate = params.get('date');
      const urlTime = params.get('time');
      if (
        urlResetToken ||
        authError ||
        params.get('verify_token') ||
        params.get('auth') ||
        urlTab ||
        urlAction
      ) {
        params.delete('verify_token');
        params.delete('reset_token');
        params.delete('auth');
        params.delete('auth_error');
        params.delete('tab');
        params.delete('action');
        params.delete('reminderId');
        params.delete('date');
        params.delete('time');
        const cleanQuery = params.toString();
        const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
      }
      if (urlTab === 'reminders') {
        setActiveTab('reminders');
      }
      if (
        (urlAction === 'taken' || urlAction === 'snooze') &&
        urlReminderId &&
        urlDate &&
        urlTime
      ) {
        setPendingSwAction({
          action: urlAction,
          reminderId: urlReminderId,
          scheduledDate: urlDate,
          scheduledTime: urlTime,
        });
      }
      if (urlResetToken) {
        setResetToken(urlResetToken);
      }
      if (authError) {
        setVerifyBanner({ kind: 'error', text: authError });
      }
    }

    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      void syncUserSession(fbUser).finally(() => {
        setAuthLoading(false);
      });
    });

    return () => unsubscribe();
  }, [syncUserSession]);

  const handleAuthenticated = async (payload: {
    user?: PublicUser;
    authMethod?: 'email_password' | 'google';
    onboardingCompleted?: boolean;
    onboardingStep?: number;
    fromRegister?: boolean;
    verificationEmailSent?: boolean;
    registerNotice?: string;
  }) => {
    setVerifyBanner(null);

    if (payload.fromRegister) {
      setRegisterMeta({
        notice: payload.registerNotice,
        verificationEmailSent: payload.verificationEmailSent,
      });
      await syncUserSession(auth.currentUser);
      return;
    }

    setRegisterMeta(null);
    await syncUserSession(auth.currentUser);
    setActiveTab('analyze');
  };

  const handleProfileResponse = (response: ProfileResponse) => {
    setCurrentUser(response.user);
    setProfile(response.profile);
    syncPreferredLanguage(response.profile);
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
    } catch {
      // Clear local UI state even if signOut encounters a network issue
    }
    reminderEngine.cleanup();
    revokeCachedLocalImageUrls();
    activeAnalysisIdRef.current = null;
    setImportAnalysisForReminders(null);
    setPendingSwAction(null);
    setFirebaseUser(null);
    setCurrentUser(null);
    setProfile(null);
    setAuthMethod(undefined);
    setRegisterMeta(null);
    setVerifyBanner(null);
    setAnalysis(null);
    setImagePreview(null);
    setHistory([]);
    setActiveTab('analyze');
  };

  const pushHistory = (nextAnalysis: PrescriptionAnalysisResponse, preview?: string) => {
    setHistory((prev) => {
      const updated: HistoryEntry[] = [
        { analysis: nextAnalysis, image_preview: preview },
        ...prev.filter((h) => h.analysis.analysis_id !== nextAnalysis.analysis_id),
      ].slice(0, MAX_HISTORY_ITEMS);
      return updated;
    });

    if (firebaseUser && firebaseUser.emailVerified) {
      void saveUserAnalysis(firebaseUser, nextAnalysis).catch(() => {
        // Non-fatal: keep analysis visible in memory if a transient write error occurs
      });
    }
  };

  const handleAnalysisComplete = (
    result: PrescriptionAnalysisResponse,
    previewUrl: string,
    uploadedFile?: File,
  ) => {
    activeAnalysisIdRef.current = result.analysis_id;
    setAnalysis(result);
    setImagePreview(previewUrl || null);
    pushHistory(result, previewUrl || undefined);

    if (
      uploadedFile &&
      firebaseUser &&
      firebaseUser.emailVerified &&
      result.source_mode === 'image_ocr'
    ) {
      void saveLocalPrescriptionImage(firebaseUser.uid, result.analysis_id, uploadedFile).catch(
        () => {
          // Non-fatal: report still works and persists in Firestore even if browser storage is full/blocked
        },
      );
    }
  };

  const handleInspectCatalog = (query: string) => {
    setCatalogQuery(query);
    setActiveTab('catalog');
  };

  const handleEditInManual = (medicines: VerifiedMedicine[], notes: string) => {
    setManualSeedRows(
      medicines.map((m, idx) => ({
        id: `seed-${Date.now()}-${idx}`,
        brand_name_raw:
          m.confidence_level === 'GREEN'
            ? (m.matched_brand_name ?? m.brand_name_raw)
            : m.brand_name_raw,
        dosage: m.dosage === 'Not specified' ? '' : m.dosage,
        frequency: m.frequency === 'Not specified' ? '' : m.frequency,
      })),
    );
    setManualSeedNotes(notes);
    setActiveTab('manual');
  };

  const handleUpdateAnalysis = (updated: PrescriptionAnalysisResponse) => {
    setAnalysis(updated);
    pushHistory(updated, imagePreview ?? undefined);
  };

  const handleUploadCtaClick = () => {
    setActiveTab('analyze');
    window.setTimeout(() => {
      fileInputRef.current?.click();
    }, 30);
  };

  const handleOpenHistory = (entry: HistoryEntry) => {
    if (entry.analysis.source_mode === 'manual') {
      activeAnalysisIdRef.current = null;
      setManualSeedRows(
        entry.analysis.medicines.map((m, idx) => ({
          id: `hist-${Date.now()}-${idx}`,
          brand_name_raw: m.matched_brand_name ?? m.brand_name_raw,
          dosage: m.dosage === 'Not specified' ? '' : m.dosage,
          frequency: m.frequency === 'Not specified' ? '' : m.frequency,
        })),
      );
      setManualSeedNotes(entry.analysis.doctor_notes);
      setActiveTab('manual');
    } else {
      const targetId = entry.analysis.analysis_id;
      activeAnalysisIdRef.current = targetId;
      setAnalysis(entry.analysis);
      setImagePreview(entry.image_preview ?? null);
      setActiveTab('analyze');

      if (!entry.image_preview && firebaseUser) {
        void getLocalPrescriptionImageUrl(firebaseUser.uid, targetId).then((blobUrl) => {
          if (blobUrl && activeAnalysisIdRef.current === targetId) {
            setImagePreview(blobUrl);
            setHistory((prev) =>
              prev.map((h) =>
                h.analysis.analysis_id === targetId && !h.image_preview
                  ? { ...h, image_preview: blobUrl }
                  : h,
              ),
            );
          }
        });
      }
    }
  };

  const handleDeleteHistory = (analysisId: string) => {
    setHistory((prev) => prev.filter((e) => e.analysis.analysis_id !== analysisId));
    if (analysis?.analysis_id === analysisId) {
      activeAnalysisIdRef.current = null;
      setAnalysis(null);
      setImagePreview(null);
    }
    if (firebaseUser) {
      void deleteLocalPrescriptionImage(firebaseUser.uid, analysisId);
      if (firebaseUser.emailVerified) {
        void deleteUserAnalysis(firebaseUser.uid, analysisId).catch(() => {
          // Non-fatal
        });
      }
    }
  };

  const handleClearHistory = () => {
    const ids = history.map((e) => e.analysis.analysis_id);
    setHistory([]);
    if (firebaseUser) {
      void clearUserLocalPrescriptionImages(firebaseUser.uid);
      if (firebaseUser.emailVerified && ids.length > 0) {
        void clearUserAnalyses(firebaseUser.uid, ids).catch(() => {
          // Non-fatal
        });
      }
    }
  };

  // Gate 0: Initial session check (prevents flashing login screen on refresh)
  if (authLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-[#0F1F2E]">
        <BrandLogo variant="stacked" size="md" />
        <div className="flex items-center gap-2 text-xs text-[#5B6E80]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0B6E75]" />
          <span>Checking your session...</span>
        </div>
      </div>
    );
  }

  // Gate 0b: Password reset link (?reset_token=...) always opens the dedicated Reset Password page
  if (resetToken) {
    return (
      <ResetPasswordView
        token={resetToken}
        onReturnToLogin={() => {
          setResetToken(null);
          setCurrentUser(null);
          setProfile(null);
          setAuthMethod(undefined);
          setVerifyBanner(null);
          setAuthInitialMode('login');
          setSkipSplashOnAuth(true);
          void loadSession();
        }}
        onRequestNewLink={() => {
          setResetToken(null);
          setCurrentUser(null);
          setProfile(null);
          setAuthMethod(undefined);
          setVerifyBanner(null);
          setAuthInitialMode('forgot');
          setSkipSplashOnAuth(true);
        }}
      />
    );
  }

  // Gate 1: Unauthenticated → Welcome & Authentication Landing Page
  if (!currentUser) {
    return (
      <AuthLandingView
        key={`${authInitialMode}-${skipSplashOnAuth ? 'direct' : 'splash'}`}
        initialMode={authInitialMode}
        skipSplash={skipSplashOnAuth}
        banner={verifyBanner}
        onDismissBanner={() => setVerifyBanner(null)}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  // Gate 2: Authenticated but email not verified → Verification Pending Screen
  if (!currentUser.is_email_verified) {
    return (
      <VerificationPendingView
        user={currentUser}
        initialNotice={registerMeta?.notice ?? verifyBanner?.text ?? null}
        verificationEmailSent={registerMeta?.verificationEmailSent}
        onCheckVerified={async () => {
          const session = await loadSession();
          if (session.verified) {
            setRegisterMeta(null);
            setVerifyBanner({
              kind: 'success',
              text: session.onboardingCompleted
                ? 'Your email address is verified.'
                : 'Your email address is verified. Complete your profile to get started.',
            });
            return true;
          }
          return false;
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  // Gate 3: Verified but profile setup incomplete → Multi-Step Onboarding Wizard
  if (!profile?.onboarding_completed) {
    return (
      <OnboardingView
        user={currentUser}
        initialProfile={profile}
        onProgressSaved={handleProfileResponse}
        onComplete={(res) => {
          handleProfileResponse(res);
          setVerifyBanner(null);
          setActiveTab('analyze');
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  // Gate 4: Verified & onboarded → Full MedGuard AI Dashboard
  const navItems: Array<{ id: AppTab; label: string }> = [
    { id: 'analyze', label: t.nav.analyze },
    { id: 'manual', label: t.nav.manual },
    { id: 'catalog', label: t.nav.catalog },
    { id: 'history', label: t.nav.history },
    { id: 'reminders', label: t.nav.reminders },
  ];

  const firstName = currentUser.full_name.trim().split(/\s+/)[0] || 'Account';

  return (
    <div className="flex min-h-screen flex-col text-[#0F1F2E]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#DCE4EA]/90 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-[68px] max-w-[1360px] items-center justify-between gap-6 px-5 sm:px-6">
          {/* Zone 1: Clean wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('analyze')}
            className="group flex items-center gap-2.5 font-display text-[19px] font-bold tracking-tight text-[#0F1F2E] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BrandLogo variant="header" size="md" />
          </button>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav className="hidden items-center gap-1 md:flex" aria-label="Primary navigation">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative rounded-lg px-3.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'bg-[#EBF4F5] text-[#08585E]'
                      : 'text-[#4A5E70] hover:bg-[#F2F6F8] hover:text-[#0F1F2E]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-3.5 -bottom-[15px] h-[2px] rounded-full bg-[#0B6E75]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Account button + 1 primary action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'account'
                  ? 'border-[#0B6E75] bg-[#EBF4F5] text-[#08585E]'
                  : 'border-[#CED8DF] bg-white text-[#0F1F2E] hover:border-[#96BFC4] hover:bg-[#F7FAFC]'
              }`}
            >
              <User className="h-3.5 w-3.5 text-[#0B6E75]" />
              <span>{firstName}</span>
            </button>
            <button
              type="button"
              onClick={handleUploadCtaClick}
              className="inline-flex min-h-[40px] items-center rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white shadow-[0_2px_8px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_4px_12px_rgba(11,110,117,0.34)] active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.nav.uploadCta}
            </button>
          </div>
        </div>

        {/* Mobile navigation row */}
        <nav
          className="flex items-center gap-1.5 overflow-x-auto border-t border-[#E6ECEF] bg-white px-4 py-2 md:hidden"
          aria-label="Mobile navigation"
        >
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-[#EBF4F5] text-[#08585E]'
                    : 'text-[#526476] hover:bg-[#F3F6F8] hover:text-[#0F1F2E]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Viewport */}
      <main className="mx-auto w-full max-w-[1360px] flex-1 px-5 py-7 sm:px-6 sm:py-9">
        {verifyBanner && (
          <div
            role="status"
            className={`mb-5 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
              verifyBanner.kind === 'success'
                ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#2D4A3F]'
                : 'border-[#EBC4C4] bg-[#FDF3F3] text-[#7F1D1D]'
            }`}
          >
            <div className="flex items-center gap-2">
              {verifyBanner.kind === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0E6F4E]" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 text-[#A62626]" />
              )}
              <span>{verifyBanner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setVerifyBanner(null)}
              aria-label="Dismiss message"
              className="rounded-md p-1 opacity-70 transition-opacity hover:opacity-100 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {reminderEngine.dueBanner && (
          <div
            role="alert"
            className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#0B6E75] bg-[#EBF4F5] px-4 py-3 text-xs text-[#08585E] shadow-[0_2px_10px_rgba(11,110,117,0.12)]"
          >
            <div className="flex items-center gap-2.5">
              <Bell className="h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>
                <strong>Dose due now ({reminderEngine.dueBanner.scheduledTime}):</strong>{' '}
                {reminderEngine.dueBanner.reminder.medicineName} (
                {reminderEngine.dueBanner.reminder.rawDosage})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void reminderEngine.actOnDose({
                    reminderId: reminderEngine.dueBanner!.reminder.reminderId,
                    medicineName: reminderEngine.dueBanner!.reminder.medicineName,
                    scheduledDate: reminderEngine.dueBanner!.scheduledDate,
                    scheduledTime: reminderEngine.dueBanner!.scheduledTime,
                    status: 'taken',
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-[#0E6F4E] px-3 py-1.5 font-semibold text-white hover:bg-[#0A593E] cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Mark taken</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void reminderEngine.actOnDose({
                    reminderId: reminderEngine.dueBanner!.reminder.reminderId,
                    medicineName: reminderEngine.dueBanner!.reminder.medicineName,
                    scheduledDate: reminderEngine.dueBanner!.scheduledDate,
                    scheduledTime: reminderEngine.dueBanner!.scheduledTime,
                    status: 'snoozed',
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#0B6E75] bg-white px-2.5 py-1.5 font-semibold text-[#08585E] hover:bg-[#F7FAFC] cursor-pointer"
              >
                <Timer className="h-3.5 w-3.5" />
                <span>Snooze</span>
              </button>
              <button
                type="button"
                onClick={() => reminderEngine.dismissBanner(reminderEngine.dueBanner!.logId)}
                aria-label="Dismiss reminder banner"
                className="rounded-md p-1 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {activeTab === 'analyze' && (
          <UploadWorkspace
            analysis={analysis}
            imagePreview={imagePreview}
            language={language}
            onLanguageChange={handleLanguageChange}
            onAnalysisComplete={handleAnalysisComplete}
            onClearAnalysis={() => {
              activeAnalysisIdRef.current = null;
              setAnalysis(null);
              setImagePreview(null);
            }}
            onInspectCatalog={handleInspectCatalog}
            onEditInManual={handleEditInManual}
            onUpdateAnalysis={handleUpdateAnalysis}
            onSetReminders={(rep) => {
              setImportAnalysisForReminders(rep);
              setActiveTab('reminders');
            }}
            fileInputRef={fileInputRef}
            catalogSize={catalogStats?.total_medicines ?? 165}
          />
        )}

        {activeTab === 'manual' && (
          <ManualCheckView
            initialRows={manualSeedRows}
            initialNotes={manualSeedNotes}
            language={language}
            onLanguageChange={handleLanguageChange}
            onInspectCatalog={handleInspectCatalog}
            onSaveHistory={(result) => pushHistory(result)}
          />
        )}

        {activeTab === 'catalog' && (
          <CatalogView
            initialQuery={catalogQuery}
            stats={catalogStats}
            onStatsUpdated={setCatalogStats}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            entries={history}
            userId={firebaseUser?.uid ?? null}
            onOpenEntry={handleOpenHistory}
            onDeleteEntry={handleDeleteHistory}
            onClearAll={handleClearHistory}
            onStartNew={() => setActiveTab('analyze')}
          />
        )}

        {activeTab === 'reminders' && (
          <RemindersView
            settings={reminderEngine.settings}
            hasSavedSettings={reminderEngine.hasSavedSettings}
            reminders={reminderEngine.reminders}
            logs={reminderEngine.logs}
            todaySchedule={reminderEngine.todaySchedule}
            historyEntries={history}
            loading={reminderEngine.loading}
            error={reminderEngine.error}
            permissionStatus={reminderEngine.permissionStatus}
            swReady={reminderEngine.swReady}
            swNotice={reminderEngine.swNotice}
            isInIframe={reminderEngine.isInIframe}
            initialImportAnalysis={importAnalysisForReminders}
            onClearInitialImport={() => setImportAnalysisForReminders(null)}
            onSaveSettings={reminderEngine.saveSettings}
            onCreateReminder={reminderEngine.addReminder}
            onUpdateReminder={reminderEngine.editReminder}
            onDeleteReminder={reminderEngine.removeReminder}
            onActOnDose={reminderEngine.actOnDose}
            onUndoLog={reminderEngine.undoLog}
            onRequestPermission={reminderEngine.requestNotificationPermission}
            onSendTestNotification={reminderEngine.sendTestNotification}
            onDismissError={reminderEngine.clearError}
          />
        )}

        {activeTab === 'account' && (
          <AccountView
            user={currentUser}
            profile={profile}
            authMethod={authMethod}
            onBackToApp={() => setActiveTab('analyze')}
            onRefreshUser={() => void loadSession()}
            onProfileUpdated={handleProfileResponse}
            onSignedOut={() => {
              reminderEngine.cleanup();
              revokeCachedLocalImageUrls();
              activeAnalysisIdRef.current = null;
              setImportAnalysisForReminders(null);
              setPendingSwAction(null);
              setCurrentUser(null);
              setProfile(null);
              setAuthMethod(undefined);
              setRegisterMeta(null);
              setAnalysis(null);
              setImagePreview(null);
              setActiveTab('analyze');
            }}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="no-print border-t border-[#DCE4EA] bg-white/80">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-3 px-5 py-5 text-xs text-[#4F6273] sm:px-6">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-display font-semibold text-[#0F1F2E]">MedGuard AI</span>
            <span aria-hidden="true">·</span>
            <span>Informational prescription verification &amp; voice guidance</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Always confirm medications and dosages with a licensed pharmacist or doctor.</span>
            <button
              type="button"
              onClick={() => setLegalDoc('terms')}
              className="hover:text-[#0F1F2E] cursor-pointer"
            >
              Terms
            </button>
            <button
              type="button"
              onClick={() => setLegalDoc('privacy')}
              className="hover:text-[#0F1F2E] cursor-pointer"
            >
              Privacy
            </button>
          </div>
        </div>
      </footer>

      <LegalModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </div>
  );
}
