import { useMemo, useState, type FormEvent } from 'react';
import {
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Lock,
  Mail,
  User,
  Info,
  ArrowLeft,
} from 'lucide-react';
import type { PublicUser, RegisterResponse } from '../types';

interface SignUpViewProps {
  onBackToApp: () => void;
  onGoToLogin: () => void;
}

interface PasswordRequirement {
  id: string;
  label: string;
  met: boolean;
}

function evaluatePasswordRules(password: string): PasswordRequirement[] {
  return [
    { id: 'len', label: 'At least 8 characters', met: password.length >= 8 },
    { id: 'upper', label: 'One uppercase letter (A–Z)', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'One lowercase letter (a–z)', met: /[a-z]/.test(password) },
    { id: 'num', label: 'One number (0–9)', met: /\d/.test(password) },
    { id: 'sym', label: 'One symbol (!@#$%…)', met: /[^A-Za-z0-9\s]/.test(password) },
  ];
}

export function SignUpView({ onBackToApp, onGoToLogin }: SignUpViewProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [createdUser, setCreatedUser] = useState<PublicUser | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<string | null>(null);

  const passwordRules = useMemo(() => evaluatePasswordRules(password), [password]);
  const metCount = passwordRules.filter((r) => r.met).length;
  const strengthLabel =
    password.length === 0
      ? ''
      : metCount <= 2
        ? 'Weak'
        : metCount <= 4
          ? 'Fair'
          : 'Strong';
  const strengthColor =
    metCount <= 2 ? 'bg-[#C43C3C]' : metCount <= 4 ? 'bg-[#C98A1A]' : 'bg-[#0E6F4E]';

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setResendFeedback(null);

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
      nextErrors.password = 'Password must meet all strength requirements below.';
    }
    if (!confirmPassword) {
      nextErrors.confirm_password = 'Please confirm your password.';
    } else if (password !== confirmPassword) {
      nextErrors.confirm_password = 'Passwords do not match.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError('Please fix the highlighted fields before continuing.');
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const resp = await fetch('/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: trimmedName,
          email: trimmedEmail,
          password,
          confirm_password: confirmPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data?.field_errors && typeof data.field_errors === 'object') {
          setFieldErrors(data.field_errors as Record<string, string>);
        }
        setFormError(
          typeof data?.error === 'string'
            ? data.error
            : 'Unable to create your account right now. Please try again.',
        );
        return;
      }

      const result = data as RegisterResponse;
      setCreatedUser(result.user);
      setCreatedNotice(result.next_step);
      setPassword('');
      setConfirmPassword('');
    } catch {
      setFormError('Network error while creating your account. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!createdUser || resending) return;
    setResending(true);
    setResendFeedback(null);
    try {
      const resp = await fetch('/api/v1/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: createdUser.email }),
      });
      const data = await resp.json().catch(() => ({}));
      setResendFeedback(
        typeof data?.message === 'string'
          ? data.message
          : typeof data?.error === 'string'
            ? data.error
            : 'Unable to resend verification email right now.',
      );
    } catch {
      setResendFeedback('Network error while resending verification email.');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="mx-auto max-w-[960px] animate-fade-up py-2 sm:py-4">
      <button
        type="button"
        onClick={onBackToApp}
        className="mb-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#4F6273] transition-colors hover:text-[#0B6E75] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to prescription analysis</span>
      </button>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left column: calm clinical context */}
        <div className="lg:col-span-5 lg:py-4">
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#0B6E75]">
            <ShieldCheck className="h-4 w-4" />
            <span>MedGuard AI Account</span>
          </div>
          <h1
            className="mt-3 font-display text-3xl font-bold tracking-tight text-[#0F1F2E]"
            style={{ textWrap: 'balance' }}
          >
            Create your account
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#4F6273]">
            Register with your email and a strong password, or continue instantly with Google Sign-In.
          </p>

          <ul className="mt-6 space-y-3 border-t border-[#DCE4EA] pt-6 text-xs text-[#3D5163]">
            <li className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>
                Passwords are protected with strong Argon2id hashing and are never stored in plain text.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>
                Email addresses are normalized and checked for duplicates. Verification status starts as unverified until email verification is enabled.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
              <span>
                Your account record is structured to support connecting both email/password and Google Sign-In safely later.
              </span>
            </li>
          </ul>
        </div>

        {/* Right column: Registration form card */}
        <div className="surface-card rounded-2xl p-6 sm:p-8 lg:col-span-7">
          {createdUser ? (
            <div className="space-y-5">
              <div className="flex items-start gap-3 rounded-xl border border-[#BFE3D5] bg-[#F2FAF6] p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#0E6F4E]" />
                <div className="min-w-0 space-y-1">
                  <h2 className="font-display text-base font-bold text-[#0E6F4E]">
                    Account created
                  </h2>
                  <p className="text-xs leading-relaxed text-[#2D4A3F]">
                    Welcome, <span className="font-semibold">{createdUser.full_name}</span>. Your account has been saved safely.
                  </p>
                </div>
              </div>

              <dl className="divide-y divide-[#E6EDF1] rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 text-xs">
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#5B6E80]">Email</dt>
                  <dd className="font-mono font-medium text-[#0F1F2E] break-all">
                    {createdUser.email}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#5B6E80]">Email verification</dt>
                  <dd className="font-semibold text-[#9A5A06]">
                    {createdUser.is_email_verified ? 'Verified' : 'Pending verification'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#5B6E80]">Sign-in method</dt>
                  <dd className="font-medium text-[#0F1F2E]">Email &amp; password</dd>
                </div>
              </dl>

              {createdNotice && (
                <div className="flex items-start gap-2.5 rounded-xl border border-[#C6DCE0] bg-[#F3F9FA] p-3.5 text-xs text-[#2D4A53]">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
                  <span>{createdNotice}</span>
                </div>
              )}

              {resendFeedback && (
                <div className="rounded-xl border border-[#C6DCE0] bg-[#F3F9FA] p-3 text-xs text-[#2D4A53]">
                  {resendFeedback}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onGoToLogin}
                  className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-[#0B6E75] px-5 py-2 text-sm font-semibold text-white shadow-[0_2px_10px_rgba(11,110,117,0.24)] transition-colors hover:bg-[#08585E] cursor-pointer"
                >
                  Go to Sign in
                </button>
                <button
                  type="button"
                  onClick={() => void handleResendVerification()}
                  disabled={resending}
                  className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-[#CED8DF] bg-white px-4 py-2 text-sm font-medium text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] disabled:opacity-60 cursor-pointer"
                >
                  {resending ? 'Sending...' : 'Resend verification email'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatedUser(null);
                    setCreatedNotice(null);
                    setResendFeedback(null);
                    setFullName('');
                    setEmail('');
                    setPassword('');
                    setConfirmPassword('');
                  }}
                  className="inline-flex min-h-[42px] items-center justify-center rounded-xl px-3 py-2 text-xs font-medium text-[#4F6273] transition-colors hover:text-[#0F1F2E] cursor-pointer"
                >
                  Register another
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">

              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Full Name */}
              <div>
                <label
                  htmlFor="signup-full-name"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Full name
                </label>
                <div className="relative mt-1.5">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="signup-full-name"
                    name="full_name"
                    type="text"
                    autoComplete="name"
                    required
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      clearFieldError('full_name');
                    }}
                    placeholder="e.g., Priya Sharma"
                    aria-invalid={Boolean(fieldErrors.full_name)}
                    className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:outline-none focus:ring-2 ${
                      fieldErrors.full_name
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                </div>
                {fieldErrors.full_name && (
                  <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.full_name}</p>
                )}
              </div>

              {/* Email */}
              <div>
                <label
                  htmlFor="signup-email"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Email address
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="signup-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      clearFieldError('email');
                    }}
                    placeholder="you@example.com"
                    aria-invalid={Boolean(fieldErrors.email)}
                    className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:outline-none focus:ring-2 ${
                      fieldErrors.email
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                </div>
                {fieldErrors.email && (
                  <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.email}</p>
                )}
              </div>

              {/* Password */}
              <div>
                <label
                  htmlFor="signup-password"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Password
                </label>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="signup-password"
                    name="password"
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
                    aria-invalid={Boolean(fieldErrors.password)}
                    className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-11 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:outline-none focus:ring-2 ${
                      fieldErrors.password
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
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

                {/* Strength meter */}
                {password.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#5B6E80]">Password strength</span>
                      <span
                        className={`font-semibold ${
                          metCount <= 2
                            ? 'text-[#A62626]'
                            : metCount <= 4
                              ? 'text-[#9A5A06]'
                              : 'text-[#0E6F4E]'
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
                            step <= metCount ? strengthColor : 'bg-[#E6EDF1]'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                )}

                <ul className="mt-2 grid grid-cols-1 gap-1 text-[11px] sm:grid-cols-2">
                  {passwordRules.map((rule) => (
                    <li
                      key={rule.id}
                      className={`flex items-center gap-1.5 ${
                        rule.met ? 'text-[#0E6F4E]' : 'text-[#5B6E80]'
                      }`}
                    >
                      <CheckCircle2
                        className={`h-3 w-3 shrink-0 ${
                          rule.met ? 'text-[#0E6F4E]' : 'text-[#CBD5E1]'
                        }`}
                      />
                      <span>{rule.label}</span>
                    </li>
                  ))}
                </ul>

                {fieldErrors.password && (
                  <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.password}</p>
                )}
              </div>

              {/* Confirm Password */}
              <div>
                <label
                  htmlFor="signup-confirm-password"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Confirm password
                </label>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="signup-confirm-password"
                    name="confirm_password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      clearFieldError('confirm_password');
                    }}
                    placeholder="Re-enter your password"
                    aria-invalid={Boolean(fieldErrors.confirm_password)}
                    className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-11 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:outline-none focus:ring-2 ${
                      fieldErrors.confirm_password
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-[#5B6E80] transition-colors hover:bg-[#F2F6F8] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                {fieldErrors.confirm_password && (
                  <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.confirm_password}</p>
                )}
              </div>

              {/* Submit */}
              <button
                type="submit"
                disabled={submitting}
                className="mt-2 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_6px_18px_rgba(11,110,117,0.34)] active:scale-[0.98] disabled:opacity-60 cursor-pointer"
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

              {/* Login link */}
              <div className="border-t border-[#E6EDF1] pt-4 text-center text-xs text-[#4F6273]">
                <span>Already have an account? </span>
                <button
                  type="button"
                  onClick={onGoToLogin}
                  className="font-semibold text-[#0B6E75] underline-offset-2 hover:underline cursor-pointer"
                >
                  Log in
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
