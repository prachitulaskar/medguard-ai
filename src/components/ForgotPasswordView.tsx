import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Mail,
} from 'lucide-react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '../services/firebase';
import { mapFirebaseAuthError } from '../services/firebaseStore';

interface ForgotPasswordViewProps {
  initialEmail?: string;
  onBackToLogin: () => void;
}

export function ForgotPasswordView({
  initialEmail = '',
  onBackToLogin,
}: ForgotPasswordViewProps) {
  const [email, setEmail] = useState(initialEmail);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmationMessage, setConfirmationMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setConfirmationMessage(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setErrorMessage('Enter a valid email address.');
      return;
    }

    setSubmitting(true);
    try {
      await sendPasswordResetEmail(auth, trimmedEmail);
      setConfirmationMessage(
        "If an account exists for that email address, we've sent password reset instructions. Please check your inbox and spam folder.",
      );
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      // Avoid enumerating whether an account exists
      if (code === 'auth/user-not-found') {
        setConfirmationMessage(
          "If an account exists for that email address, we've sent password reset instructions. Please check your inbox and spam folder.",
        );
      } else {
        setErrorMessage(mapFirebaseAuthError(error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mt-7 space-y-5">
      <button
        type="button"
        onClick={onBackToLogin}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#48607D] transition-colors hover:text-[#1652B8] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to Login</span>
      </button>

      <div className="text-center">
        <div className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F1FD] text-[#1652B8]">
          <Mail className="h-6 w-6" />
        </div>
        <h1 className="font-display text-[26px] font-bold tracking-tight text-[#0B2545]">
          Forgot Your Password?
        </h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-[#5B6E84]">
          Enter your registered email address and we&apos;ll send you a secure link to reset your password.
        </p>
      </div>

      {confirmationMessage ? (
        <div className="space-y-5">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-2xl border border-[#BFE3D5] bg-[#F2FAF6] p-4 text-xs leading-relaxed text-[#1D4E3D]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0A8F8A]" />
            <div className="space-y-1.5">
              <p className="font-semibold text-[#0B2545]">Check your email</p>
              <p>{confirmationMessage}</p>
              <p className="text-[#48607D]">
                Reset links expire in 30 minutes and can only be used once.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onBackToLogin}
            className="inline-flex h-[50px] w-full items-center justify-center rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_10px_22px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] cursor-pointer"
          >
            Back to Login
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-[#F0C6C6] bg-[#FDF3F3] px-4 py-3 text-xs text-[#7F1D1D]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C43C3C]" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="forgot-email"
              className="block pl-2 text-xs font-semibold text-[#233B59]"
            >
              Email address
            </label>
            <input
              id="forgot-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder="Enter your email address"
              className={`mt-1.5 h-[50px] w-full rounded-full border bg-[#F7FAFE] px-5 text-sm text-[#0B2545] placeholder:text-[#8699B0] transition-colors focus:bg-white focus:outline-none focus:ring-2 ${
                errorMessage
                  ? 'border-[#D64545] focus:border-[#D64545] focus:ring-[#D64545]/15'
                  : 'border-[#D5E2F0] focus:border-[#1D63D8] focus:ring-[#1D63D8]/15'
              }`}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#13479B] to-[#1D63D8] px-5 text-sm font-semibold text-white shadow-[0_12px_24px_-10px_rgba(29,99,216,0.65)] transition-all hover:brightness-105 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Sending link...</span>
              </>
            ) : (
              <span>Send Reset Link</span>
            )}
          </button>
        </form>
      )}
    </div>
  );
}
