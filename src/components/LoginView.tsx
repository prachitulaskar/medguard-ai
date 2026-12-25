import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import type { LoginResponse, PublicUser } from '../types';

interface LoginViewProps {
  onBackToApp: () => void;
  onGoToSignUp: () => void;
  onAuthSuccess: (user?: PublicUser, authMethod?: 'email_password') => void;
}

export function LoginView({ onBackToApp, onGoToSignUp, onAuthSuccess }: LoginViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setResendMessage(null);
    setResendError(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setFormError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setFormError(
          typeof data?.error === 'string' ? data.error : 'Unable to sign in. Please try again.',
        );
        return;
      }

      const result = data as LoginResponse;
      setPassword('');
      onAuthSuccess(result.user, 'email_password');
    } catch {
      setFormError('Network error while signing in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    setResendMessage(null);
    setResendError(null);
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setResendError('Enter your email address above first.');
      return;
    }

    setResending(true);
    try {
      const resp = await fetch('/api/v1/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: trimmedEmail }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setResendError(
          typeof data?.error === 'string' ? data.error : 'Could not resend verification email.',
        );
        return;
      }
      setResendMessage(
        typeof data?.message === 'string'
          ? data.message
          : 'Verification email sent if an unverified account exists.',
      );
    } catch {
      setResendError('Network error while requesting verification email.');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="mx-auto max-w-[920px] animate-fade-up py-2 sm:py-4">
      <button
        type="button"
        onClick={onBackToApp}
        className="mb-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#4F6273] transition-colors hover:text-[#0B6E75] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to prescription analysis</span>
      </button>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5 lg:py-4">
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#0B6E75]">
            <ShieldCheck className="h-4 w-4" />
            <span>MedGuard AI Account</span>
          </div>
          <h1
            className="mt-3 font-display text-3xl font-bold tracking-tight text-[#0F1F2E]"
            style={{ textWrap: 'balance' }}
          >
            Sign in to your account
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#4F6273]">
            Access your MedGuard AI profile with your email and password.
          </p>

          <ul className="mt-6 space-y-3 border-t border-[#DCE4EA] pt-6 text-xs text-[#3D5163]">
            <li className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>Sessions are stored server-side with hashed opaque tokens and HTTP-only cookies.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>Passwords are hashed with Argon2id and never stored in plain text.</span>
            </li>
          </ul>
        </div>

        <div className="surface-card rounded-2xl p-6 sm:p-8 lg:col-span-7">
          <div className="space-y-4">

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Email address
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Password
                </label>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-11 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-[#5B6E80] transition-colors hover:bg-[#F2F6F8] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_6px_18px_rgba(11,110,117,0.34)] active:scale-[0.98] disabled:opacity-60 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Signing in...</span>
                  </>
                ) : (
                  <span>Sign in</span>
                )}
              </button>
            </form>

            {/* Resend verification email helper */}
            <div className="space-y-2 rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] p-3 text-xs text-[#4F6273]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Need a new verification email?</span>
                <button
                  type="button"
                  onClick={() => void handleResendVerification()}
                  disabled={resending}
                  className="font-semibold text-[#0B6E75] underline-offset-2 hover:underline disabled:opacity-60 cursor-pointer"
                >
                  {resending ? 'Sending...' : 'Resend link'}
                </button>
              </div>
              {resendMessage && (
                <p className="flex items-start gap-1.5 text-[#0E6F4E]">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{resendMessage}</span>
                </p>
              )}
              {resendError && (
                <p className="flex items-start gap-1.5 text-[#A62626]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{resendError}</span>
                </p>
              )}
            </div>

            <div className="border-t border-[#E6EDF1] pt-4 text-center text-xs text-[#4F6273]">
              <span>Don&apos;t have an account? </span>
              <button
                type="button"
                onClick={onGoToSignUp}
                className="font-semibold text-[#0B6E75] underline-offset-2 hover:underline cursor-pointer"
              >
                Create account
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
