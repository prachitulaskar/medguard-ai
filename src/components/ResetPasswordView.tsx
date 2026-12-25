import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LockKeyhole,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';

interface ResetPasswordViewProps {
  token: string;
  onReturnToLogin: () => void;
  onRequestNewLink: () => void;
}

interface PasswordRule {
  id: string;
  label: string;
  met: boolean;
}

function evaluatePasswordRules(password: string): PasswordRule[] {
  return [
    { id: 'len', label: '8+ characters', met: password.length >= 8 },
    { id: 'upper', label: 'Uppercase (A–Z)', met: /[A-Z]/.test(password) },
    { id: 'lower', label: 'Lowercase (a–z)', met: /[a-z]/.test(password) },
    { id: 'num', label: 'Number (0–9)', met: /\d/.test(password) },
    { id: 'sym', label: 'Symbol (!@#$…)', met: /[^A-Za-z0-9\s]/.test(password) },
  ];
}

export function ResetPasswordView({
  token,
  onReturnToLogin,
  onRequestNewLink,
}: ResetPasswordViewProps) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const passwordRules = useMemo(() => evaluatePasswordRules(newPassword), [newPassword]);
  const metCount = passwordRules.filter((r) => r.met).length;
  const strengthLabel =
    newPassword.length === 0 ? '' : metCount <= 2 ? 'Weak' : metCount <= 4 ? 'Fair' : 'Strong';
  const strengthColor =
    metCount <= 2 ? 'bg-[#D64545]' : metCount <= 4 ? 'bg-[#D4911C]' : 'bg-[#0A8F8A]';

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
    setTokenError(null);

    const nextErrors: Record<string, string> = {};
    if (metCount < 5) {
      nextErrors.new_password = 'Password must meet all requirements below.';
    }
    if (!confirmPassword) {
      nextErrors.confirm_password = 'Please confirm your new password.';
    } else if (newPassword !== confirmPassword) {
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
      const resp = await fetch('/api/v1/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          token,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data?.field_errors && typeof data.field_errors === 'object') {
          setFieldErrors(data.field_errors as Record<string, string>);
        }
        const message =
          typeof data?.error === 'string'
            ? data.error
            : 'Unable to reset your password. Please try again.';
        if (
          data?.code === 'TOKEN_EXPIRED' ||
          data?.code === 'TOKEN_INVALID' ||
          data?.code === 'TOKEN_USED'
        ) {
          setTokenError(message);
        } else {
          setFormError(message);
        }
        return;
      }

      setNewPassword('');
      setConfirmPassword('');
      setSucceeded(true);
    } catch {
      setFormError('Network error while resetting your password. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] w-full flex-col overflow-x-hidden bg-white sm:items-center sm:justify-center sm:bg-[#EEF4FB] sm:px-6 sm:py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 hidden overflow-hidden sm:block"
      >
        <div className="absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full bg-[radial-gradient(circle,rgba(29,99,216,0.12)_0%,transparent_70%)]" />
        <div className="absolute -bottom-32 -right-24 h-[460px] w-[460px] rounded-full bg-[radial-gradient(circle,rgba(10,143,138,0.11)_0%,transparent_70%)]" />
      </div>

      <main className="relative z-10 flex min-h-[100dvh] w-full flex-col justify-between bg-[linear-gradient(180deg,#E2EEFF_0%,#F3F8FF_16%,#FFFFFF_36%,#FFFFFF_100%)] px-6 pb-8 pt-10 animate-auth-enter sm:min-h-0 sm:max-w-[440px] sm:rounded-[32px] sm:border sm:border-[#DCE7F5] sm:px-9 sm:pb-8 sm:pt-9 sm:shadow-[0_24px_60px_-28px_rgba(11,37,69,0.22)]">
        <div>
          <div className="flex justify-center">
            <BrandLogo variant="header" size="md" />
          </div>

          {succeeded ? (
            <div className="mt-8 space-y-5 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#E8F7F4] text-[#0A8F8A]">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <div>
                <h1 className="font-display text-[26px] font-bold tracking-tight text-[#0B2545]">
                  Password Updated
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-[#48607D]">
                  Your password has been successfully updated.
                </p>
              </div>
              <p className="text-xs leading-relaxed text-[#6A7F96]">
                For your security, any previous sessions have been signed out. Log in with your new password to continue.
              </p>
              <button
                type="button"
                onClick={onReturnToLogin}
                className="inline-flex h-[52px] w-full items-center justify-center rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] cursor-pointer"
              >
                Return to Login
              </button>
            </div>
          ) : tokenError ? (
            <div className="mt-8 space-y-5 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FDF3F3] text-[#C43C3C]">
                <AlertCircle className="h-7 w-7" />
              </div>
              <div>
                <h1 className="font-display text-[24px] font-bold tracking-tight text-[#0B2545]">
                  Reset Link Unavailable
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-[#5B6E84]">{tokenError}</p>
              </div>
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={onRequestNewLink}
                  className="inline-flex h-[50px] w-full items-center justify-center rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_10px_22px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 cursor-pointer"
                >
                  Request a New Reset Link
                </button>
                <button
                  type="button"
                  onClick={onReturnToLogin}
                  className="inline-flex h-[44px] w-full items-center justify-center rounded-full border border-[#D5E2F0] bg-white px-5 text-sm font-semibold text-[#0B2545] transition-colors hover:bg-[#F5F9FF] cursor-pointer"
                >
                  Back to Login
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-7">
              <div className="text-center">
                <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F1FD] text-[#1652B8]">
                  <LockKeyhole className="h-6 w-6" />
                </div>
                <h1 className="font-display text-[26px] font-bold tracking-tight text-[#0B2545]">
                  Create New Password
                </h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#5B6E84]">
                  Choose a strong password for your MedGuard AI account.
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

              <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="reset-new-password"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    New Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="reset-new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        clearFieldError('new_password');
                        if (confirmPassword) clearFieldError('confirm_password');
                      }}
                      placeholder="Enter your new password"
                      className={`h-[50px] w-full rounded-full border bg-[#F7FAFE] pl-5 pr-12 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                        fieldErrors.new_password
                          ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                          : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-2 text-[#5B6E84] transition-colors hover:bg-[#E7EFFA] hover:text-[#0B2545] cursor-pointer"
                    >
                      {showNewPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {newPassword.length > 0 && (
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

                  {fieldErrors.new_password && (
                    <p className="mt-1 pl-3 text-xs text-[#B42318]">{fieldErrors.new_password}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="reset-confirm-password"
                    className="block pl-2 text-xs font-semibold text-[#233B59]"
                  >
                    Confirm New Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="reset-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        clearFieldError('confirm_password');
                      }}
                      placeholder="Re-enter your new password"
                      className={`h-[50px] w-full rounded-full border bg-[#F7FAFE] pl-5 pr-12 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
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

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Updating password...</span>
                    </>
                  ) : (
                    <span>Reset Password</span>
                  )}
                </button>
              </form>
            </div>
          )}
        </div>

        {!succeeded && !tokenError && (
          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={onReturnToLogin}
              className="text-xs font-semibold text-[#1652B8] underline-offset-2 hover:underline cursor-pointer"
            >
              Back to Login
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
