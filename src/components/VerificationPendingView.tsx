import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
} from 'lucide-react';
import { sendEmailVerification } from 'firebase/auth';
import type { PublicUser } from '../types';
import { auth } from '../services/firebase';
import { mapFirebaseAuthError } from '../services/firebaseStore';
import { BrandLogo } from './BrandLogo';

interface VerificationPendingViewProps {
  user: PublicUser;
  initialNotice?: string | null;
  verificationEmailSent?: boolean;
  onCheckVerified: () => Promise<boolean>;
  onSignOut: () => Promise<void>;
}

export function VerificationPendingView({
  user,
  initialNotice,
  verificationEmailSent,
  onCheckVerified,
  onSignOut,
}: VerificationPendingViewProps) {
  const [resending, setResending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(verificationEmailSent ? 60 : 0);
  const [statusMessage, setStatusMessage] = useState<string | null>(initialNotice ?? null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const handleResend = async () => {
    if (resending || cooldownSec > 0) return;
    setResending(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      if (!auth.currentUser) {
        setErrorMessage('Your session has expired. Please sign in again.');
        return;
      }
      await sendEmailVerification(auth.currentUser);
      setCooldownSec(60);
      setStatusMessage('A new verification link has been sent to your email address.');
    } catch (error) {
      setErrorMessage(mapFirebaseAuthError(error));
    } finally {
      setResending(false);
    }
  };

  const handleRefreshStatus = async () => {
    setChecking(true);
    setErrorMessage(null);
    try {
      const verified = await onCheckVerified();
      if (!verified) {
        setStatusMessage(
          'Your email is still pending verification. Please open the link in your inbox, then check again.',
        );
      }
    } finally {
      setChecking(false);
    }
  };

  const handleSignOutClick = async () => {
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col text-[#0F1F2E]">
      <header className="sticky top-0 z-30 border-b border-[#DCE4EA]/90 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-[68px] max-w-[1280px] items-center justify-between gap-6 px-5 sm:px-8">
          <BrandLogo variant="header" size="md" />

          <button
            type="button"
            onClick={() => void handleSignOutClick()}
            disabled={signingOut}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {signingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>Sign out</span>
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[600px] flex-1 flex-col justify-center px-5 py-10">
        <div className="surface-card rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EBF4F5] text-[#0B6E75]">
            <Mail className="h-6 w-6" />
          </div>

          <div>
            <p className="text-xs font-semibold text-[#0B6E75]">
              Email verification required
            </p>
            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-[#0F1F2E]">
              Verify your email to continue
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[#4F6273]">
              Before you can set up your profile and access prescription analysis, confirm the email address registered to your account:
            </p>
            <p className="mt-2 font-mono text-sm font-medium text-[#0F1F2E] break-all">
              {user.email}
            </p>
          </div>

          <ol className="space-y-2 border-t border-[#E6EDF1] pt-5 text-xs leading-relaxed text-[#3D5163]">
            <li>1. Open the verification email from <strong>MedGuard AI</strong> (check your spam or junk folder if needed).</li>
            <li>2. Click the verification link — it works once and expires after 24 hours.</li>
            <li>3. You will be taken straight to your profile onboarding setup.</li>
          </ol>

          {statusMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#BFE3D5] bg-[#F2FAF6] p-3.5 text-xs text-[#2D4A3F]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F4E]" />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3.5 text-xs text-[#7F1D1D]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={() => void handleRefreshStatus()}
              disabled={checking}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
            >
              {checking ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span>I have verified my email</span>
            </button>

            <button
              type="button"
              onClick={() => void handleResend()}
              disabled={resending || cooldownSec > 0}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#CED8DF] bg-white px-4 py-2.5 text-sm font-semibold text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] disabled:opacity-60 cursor-pointer tabular-nums"
            >
              {resending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sending...</span>
                </>
              ) : cooldownSec > 0 ? (
                <span>Resend in {cooldownSec}s</span>
              ) : (
                <span>Resend email</span>
              )}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
