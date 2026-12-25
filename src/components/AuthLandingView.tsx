import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import type { LoginResponse, RegisterResponse } from '../types';
import { auth } from '../services/firebase';
import { mapFirebaseAuthError } from '../services/firebaseStore';
import { FirebaseGoogleButton } from './FirebaseGoogleButton';
import { LegalModal, type LegalDocType } from './LegalModal';
import { BrandLogo } from './BrandLogo';
import { WelcomeSplashView } from './WelcomeSplashView';
import { ForgotPasswordView } from './ForgotPasswordView';

type AuthMode = 'login' | 'signup' | 'forgot';

const SPLASH_SESSION_KEY = 'medguard_welcome_seen_v1';
const HAS_VISITED_STORAGE_KEY = 'medguard_has_visited_v1';

interface AuthLandingViewProps {
  initialMode?: 'login' | 'signup' | 'forgot';
  skipSplash?: boolean;
  banner?: { kind: 'success' | 'error'; text: string } | null;
  onDismissBanner?: () => void;
  onAuthenticated: (payload: {
    user?: LoginResponse['user'] | RegisterResponse['user'];
    authMethod?: 'email_password' | 'google';
    onboardingCompleted?: boolean;
    onboardingStep?: number;
    fromRegister?: boolean;
    verificationEmailSent?: boolean;
    registerNotice?: string;
  }) => void;
}

interface PasswordRequirement {
  id: string;
  label: string;
  met: boolean;
}

function evaluatePasswordRules(password: string): PasswordRequirement[] {
  return [
    { id: 'len', label: '8+ characters', met: password.length >= 8 },
    { id: 'upper', label: 'Uppercase (A–Z)', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'Lowercase (a–z)', met: /[a-z]/.test(password) },
    { id: 'num', label: 'Number (0–9)', met: /\d/.test(password) },
    { id: 'sym', label: 'Symbol (!@#$…)', met: /[^A-Za-z0-9\s]/.test(password) },
  ];
}

function readIsReturningVisitor(): boolean {
  try {
    return Boolean(
      window.localStorage.getItem(HAS_VISITED_STORAGE_KEY) ||
        window.localStorage.getItem('medguard_history_v1') ||
        window.localStorage.getItem('medguard_language_v1'),
    );
  } catch {
    // Storage unavailable (private mode / blocked) — safely default to first-time welcome
    return false;
  }
}

function shouldShowInitialSplash(hasBanner: boolean): boolean {
  if (hasBanner) return false;
  try {
    return window.sessionStorage.getItem(SPLASH_SESSION_KEY) !== '1';
  } catch {
    return true;
  }
}

export function AuthLandingView({
  initialMode = 'login',
  skipSplash = false,
  banner,
  onDismissBanner,
  onAuthenticated,
}: AuthLandingViewProps) {
  const [isReturningVisitor] = useState<boolean>(() => readIsReturningVisitor());
  const [showSplash, setShowSplash] = useState<boolean>(() =>
    skipSplash || initialMode === 'forgot' ? false : shouldShowInitialSplash(Boolean(banner)),
  );
  const [mode, setMode] = useState<AuthMode>(() =>
    !skipSplash && !banner && !isReturningVisitor && initialMode === 'login'
      ? 'signup'
      : initialMode,
  );
  const [viewKey, setViewKey] = useState(0);
  const [legalDoc, setLegalDoc] = useState<LegalDocType | null>(null);

  // Persist non-sensitive first-visit indicator after initial load (never cleared on logout)
  useEffect(() => {
    try {
      window.localStorage.setItem(HAS_VISITED_STORAGE_KEY, '1');
    } catch {
      // Ignore unavailable storage gracefully
    }
  }, []);

  // Shared / Login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Sign Up state
  const [fullName, setFullName] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const passwordRules = useMemo(() => evaluatePasswordRules(password), [password]);
  const metCount = passwordRules.filter((r) => r.met).length;
  const strengthLabel =
    password.length === 0 ? '' : metCount <= 2 ? 'Weak' : metCount <= 4 ? 'Fair' : 'Strong';
  const strengthColor =
    metCount <= 2 ? 'bg-[#D64545]' : metCount <= 4 ? 'bg-[#D4911C]' : 'bg-[#0A8F8A]';

  const handleWelcomeSelect = (targetMode: 'login' | 'signup') => {
    try {
      window.sessionStorage.setItem(SPLASH_SESSION_KEY, '1');
    } catch {
      // Non-fatal
    }
    setMode(targetMode);
    setFormError(null);
    setFieldErrors({});
    setShowSplash(false);
    setViewKey((k) => k + 1);
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setViewKey((k) => k + 1);
    setFormError(null);
    setFieldErrors({});
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
  };

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setFieldErrors({ email: 'Enter a valid email address.' });
      setFormError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setFieldErrors({ password: 'Enter your password.' });
      setFormError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, trimmedEmail, password);
      setPassword('');
      onAuthenticated({
        authMethod: 'email_password',
        fromRegister: !cred.user.emailVerified,
      });
    } catch (error) {
      setFormError(mapFirebaseAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignUpSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const nextErrors: Record<string, string> = {};
    const trimmedName = fullName.replace(/\s+/g, ' ').trim();
    const trimmedEmail = email.trim().toLowerCase();

    if (trimmedName.length < 2) {
      nextErrors.full_name = 'Enter your full name (at least 2 characters).';
    }
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address.';
    }
    if (metCount < 5) {
      nextErrors.password = 'Password must meet all requirements below.';
    }
    if (!confirmPassword) {
      nextErrors.confirm_password = 'Please confirm your password.';
    } else if (password !== confirmPassword) {
      nextErrors.confirm_password = 'Passwords do not match.';
    }
    if (!acceptedTerms) {
      nextErrors.terms = 'Please accept the Terms of Service and Privacy Policy.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError('Please fix the highlighted fields before continuing.');
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
      await updateProfile(cred.user, { displayName: trimmedName }).catch(() => {
        // Non-fatal if displayName sync fails temporarily
      });
      let verificationEmailSent = false;
      try {
        await sendEmailVerification(cred.user);
        verificationEmailSent = true;
      } catch {
        verificationEmailSent = false;
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated({
        authMethod: 'email_password',
        onboardingCompleted: false,
        onboardingStep: 1,
        fromRegister: true,
        verificationEmailSent,
        registerNotice: verificationEmailSent
          ? `We sent a verification link to ${trimmedEmail}. Click it to verify your email address and continue to profile setup.`
          : 'Your account was created, but we could not send the verification email right now. Please tap Resend email below.',
      });
    } catch (error) {
      setFormError(mapFirebaseAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  if (showSplash) {
    return (
      <WelcomeSplashView
        isReturningVisitor={isReturningVisitor}
        onGetStarted={() => handleWelcomeSelect('signup')}
        onLogIn={() => handleWelcomeSelect('login')}
      />
    );
  }

  return (
    <div className="relative flex min-h-[100dvh] w-full flex-col overflow-x-hidden bg-white sm:items-center sm:justify-center sm:bg-[#EEF4FB] sm:px-6 sm:py-10">
      {/* Subtle medical-blue geometric background for tablet/desktop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 hidden overflow-hidden sm:block"
      >
        <div className="absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full bg-[radial-gradient(circle,rgba(29,99,216,0.12)_0%,transparent_70%)]" />
        <div className="absolute -bottom-32 -right-24 h-[460px] w-[460px] rounded-full bg-[radial-gradient(circle,rgba(10,143,138,0.11)_0%,transparent_70%)]" />
        <div className="absolute right-[8%] top-[12%] h-[220px] w-[220px] rounded-full border-[32px] border-[#1D63D8]/[0.04]" />
        <div className="absolute bottom-[10%] left-[6%] h-[260px] w-[260px] rounded-full border-[36px] border-[#0A8F8A]/[0.045]" />
      </div>

      {/* Centered authentication card (full-screen on mobile, elevated card on tablet/desktop) */}
      <main
        key={viewKey}
        className="relative z-10 flex min-h-[100dvh] w-full flex-col justify-between bg-[linear-gradient(180deg,#E2EEFF_0%,#F3F8FF_16%,#FFFFFF_36%,#FFFFFF_100%)] px-6 pb-8 pt-10 animate-auth-enter sm:min-h-0 sm:max-w-[440px] sm:rounded-[32px] sm:border sm:border-[#DCE7F5] sm:px-9 sm:pb-8 sm:pt-9 sm:shadow-[0_24px_60px_-28px_rgba(11,37,69,0.22)]"
      >
        <div>
          {/* Top centered MedGuard AI logo */}
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => {
                setShowSplash(true);
                setFormError(null);
              }}
              title="View welcome screen"
              className="rounded-xl px-2 py-1 transition-opacity hover:opacity-85 cursor-pointer"
            >
              <BrandLogo variant="header" size="md" />
            </button>
          </div>

          {banner && (
            <div
              role="status"
              className={`mt-5 flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
                banner.kind === 'success'
                  ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#1D4E3D]'
                  : 'border-[#F0C6C6] bg-[#FDF3F3] text-[#7F1D1D]'
              }`}
            >
              <div className="flex items-start gap-2">
                {banner.kind === 'success' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0A8F8A]" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C43C3C]" />
                )}
                <span>{banner.text}</span>
              </div>
              {onDismissBanner && (
                <button
                  type="button"
                  onClick={onDismissBanner}
                  className="shrink-0 text-xs font-semibold underline-offset-2 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          {mode === 'forgot' ? (
            <ForgotPasswordView
              initialEmail={email}
              onBackToLogin={() => switchMode('login')}
            />
          ) : mode === 'login' ? (
            <div className="mt-8">
              <div className="text-center">
                <h1 className="font-display text-[28px] font-bold tracking-tight text-[#0B2545]">
                  {isReturningVisitor ? 'Welcome Back!' : 'Log In'}
                </h1>
                <p className="mt-1.5 text-sm text-[#5B6E84]">
                  {isReturningVisitor
                    ? 'Your medicine safety journey continues here.'
                    : 'Sign in to access your MedGuard AI account.'}
                </p>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2 rounded-2xl border border-[#F0C6C6] bg-[#FDF3F3] px-4 py-3 text-xs text-[#7F1D1D]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C43C3C]" />
                  <span>{formError}</span>
                </div>
              )}

              <form onSubmit={handleLoginSubmit} noValidate className="mt-6 space-y-4">
                <div>
                  <label
                    htmlFor="auth-login-email"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Email address
                  </label>
                  <input
                    id="auth-login-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      clearFieldError('email');
                    }}
                    placeholder="Enter your email address"
                    className={`mt-1.5 h-[50px] w-full rounded-full border bg-[#F7FAFE] px-5 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                      fieldErrors.email
                        ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                        : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                    }`}
                  />
                  {fieldErrors.email && (
                    <p className="mt-1.5 pl-3 text-xs text-[#B42318]">{fieldErrors.email}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="auth-login-password"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="auth-login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        clearFieldError('password');
                      }}
                      placeholder="Enter your password"
                      className={`h-[50px] w-full rounded-full border bg-[#F7FAFE] pl-5 pr-12 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                        fieldErrors.password
                          ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                          : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-2 text-[#5B6E84] transition-colors hover:bg-[#E7EFFA] hover:text-[#0B2545] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  {fieldErrors.password && (
                    <p className="mt-1.5 pl-3 text-xs text-[#B42318]">{fieldErrors.password}</p>
                  )}
                </div>

                <div className="flex justify-end px-2">
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="text-xs font-semibold text-[#0A8F8A] underline-offset-2 transition-colors hover:text-[#086E6A] hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Logging in...</span>
                    </>
                  ) : (
                    <span>Login</span>
                  )}
                </button>
              </form>

              <div className="relative my-6 flex items-center">
                <div className="flex-grow border-t border-[#E2EAF3]" />
                <span className="mx-3.5 text-xs font-medium tracking-wider text-[#7A8CA3]">
                  OR
                </span>
                <div className="flex-grow border-t border-[#E2EAF3]" />
              </div>

              <FirebaseGoogleButton
                label="Continue with Google"
                onSuccess={() => onAuthenticated({ authMethod: 'google' })}
                onError={(msg) => setFormError(msg || null)}
              />
            </div>
          ) : (
            <div className="mt-7">
              <div className="text-center">
                <h1 className="font-display text-[26px] font-bold tracking-tight text-[#0B2545]">
                  Create Your Account
                </h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#5B6E84]">
                  Join MedGuard AI and take a smarter approach to medicine safety.
                </p>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="mt-4 flex items-start gap-2 rounded-2xl border border-[#F0C6C6] bg-[#FDF3F3] px-4 py-3 text-xs text-[#7F1D1D]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C43C3C]" />
                  <span>{formError}</span>
                </div>
              )}

              <form onSubmit={handleSignUpSubmit} noValidate className="mt-5 space-y-3.5">
                <div>
                  <label
                    htmlFor="auth-signup-name"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Full name
                  </label>
                  <input
                    id="auth-signup-name"
                    type="text"
                    autoComplete="name"
                    required
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      clearFieldError('full_name');
                    }}
                    placeholder="Enter your full name"
                    className={`mt-1 h-[48px] w-full rounded-full border bg-[#F7FAFE] px-5 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                      fieldErrors.full_name
                        ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                        : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                    }`}
                  />
                  {fieldErrors.full_name && (
                    <p className="mt-1 pl-3 text-xs text-[#B42318]">{fieldErrors.full_name}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="auth-signup-email"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Email address
                  </label>
                  <input
                    id="auth-signup-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      clearFieldError('email');
                    }}
                    placeholder="Enter your email address"
                    className={`mt-1 h-[48px] w-full rounded-full border bg-[#F7FAFE] px-5 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                      fieldErrors.email
                        ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                        : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                    }`}
                  />
                  {fieldErrors.email && (
                    <p className="mt-1 pl-3 text-xs text-[#B42318]">{fieldErrors.email}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="auth-signup-password"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Password
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="auth-signup-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        clearFieldError('password');
                        if (confirmPassword) clearFieldError('confirm_password');
                      }}
                      placeholder="Create a strong password"
                      className={`h-[48px] w-full rounded-full border bg-[#F7FAFE] pl-5 pr-12 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                        fieldErrors.password
                          ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                          : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-2 text-[#5B6E84] transition-colors hover:bg-[#E7EFFA] hover:text-[#0B2545] cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {password.length > 0 && (
                    <div className="mt-2 px-2 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[#5B6E84]">Strength</span>
                        <span
                          className={`font-semibold ${
                            metCount <= 2
                              ? 'text-[#B42318]'
                              : metCount <= 4
                                ? 'text-[#9A5A06]'
                                : 'text-[#0A8F8A]'
                          }`}
                        >
                          {strengthLabel}
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1">
                        {[1, 2, 3, 4, 5].map((step) => (
                          <div
                            key={step}
                            className={`h-1.5 rounded-full transition-colors ${
                              step <= metCount ? strengthColor : 'bg-[#E3EBF4]'
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  <ul className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 px-2 text-xs">
                    {passwordRules.map((rule) => (
                      <li
                        key={rule.id}
                        className={`flex items-center gap-1.5 ${
                          rule.met ? 'text-[#0A8F8A]' : 'text-[#6A7F96]'
                        }`}
                      >
                        <CheckCircle2
                          className={`h-3 w-3 shrink-0 ${
                            rule.met ? 'text-[#0A8F8A]' : 'text-[#C6D3E1]'
                          }`}
                        />
                        <span>{rule.label}</span>
                      </li>
                    ))}
                  </ul>

                  {fieldErrors.password && (
                    <p className="mt-1 pl-3 text-xs text-[#B42318]">{fieldErrors.password}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="auth-signup-confirm"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Confirm password
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="auth-signup-confirm"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        clearFieldError('confirm_password');
                      }}
                      placeholder="Re-enter your password"
                      className={`h-[48px] w-full rounded-full border bg-[#F7FAFE] pl-5 pr-12 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                        fieldErrors.confirm_password
                          ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                          : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={
                        showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-2 text-[#5B6E84] transition-colors hover:bg-[#E7EFFA] hover:text-[#0B2545] cursor-pointer"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  {fieldErrors.confirm_password && (
                    <p className="mt-1 pl-3 text-xs text-[#B42318]">
                      {fieldErrors.confirm_password}
                    </p>
                  )}
                </div>

                {/* Terms & Privacy acceptance checkbox */}
                <div className="px-2 pt-0.5">
                  <label className="flex items-start gap-2.5 text-xs leading-relaxed text-[#48607D] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => {
                        setAcceptedTerms(e.target.checked);
                        clearFieldError('terms');
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[#1652B8] cursor-pointer"
                    />
                    <span>
                      I agree to the{' '}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setLegalDoc('terms');
                        }}
                        className="font-semibold text-[#1652B8] underline underline-offset-2 hover:text-[#0F3F8E] cursor-pointer"
                      >
                        Terms of Service
                      </button>{' '}
                      and{' '}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setLegalDoc('privacy');
                        }}
                        className="font-semibold text-[#1652B8] underline underline-offset-2 hover:text-[#0F3F8E] cursor-pointer"
                      >
                        Privacy Policy
                      </button>
                      .
                    </span>
                  </label>
                  {fieldErrors.terms && (
                    <p className="mt-1 pl-6 text-xs text-[#B42318]">{fieldErrors.terms}</p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Creating account...</span>
                    </>
                  ) : (
                    <span>Create Account</span>
                  )}
                </button>
              </form>

              <div className="relative my-5 flex items-center">
                <div className="flex-grow border-t border-[#E2EAF3]" />
                <span className="mx-3.5 text-xs font-medium tracking-wider text-[#7A8CA3]">
                  OR
                </span>
                <div className="flex-grow border-t border-[#E2EAF3]" />
              </div>

              <FirebaseGoogleButton
                label="Continue with Google"
                onSuccess={() => onAuthenticated({ authMethod: 'google' })}
                onError={(msg) => setFormError(msg || null)}
              />
            </div>
          )}
        </div>

        {/* Bottom switcher + legal links */}
        {mode !== 'forgot' && (
          <div className="mt-7 space-y-2.5 text-center text-xs text-[#5B6E84]">
            <p className="text-[13px]">
              {mode === 'login' ? "Don't have an account? " : 'Already have an account? '}
              <button
                type="button"
                onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')}
                className="font-semibold text-[#1652B8] underline-offset-2 hover:underline cursor-pointer"
              >
                {mode === 'login' ? 'Sign Up' : 'Log In'}
              </button>
            </p>
            {mode === 'login' && (
              <div className="flex items-center justify-center gap-3 text-xs text-[#7A8CA3]">
                <button
                  type="button"
                  onClick={() => setLegalDoc('terms')}
                  className="hover:text-[#0B2545] cursor-pointer"
                >
                  Terms
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setLegalDoc('privacy')}
                  className="hover:text-[#0B2545] cursor-pointer"
                >
                  Privacy
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      <LegalModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </div>
  );
}
