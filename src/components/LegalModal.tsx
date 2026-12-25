import { useEffect } from 'react';
import { X } from 'lucide-react';

export type LegalDocType = 'terms' | 'privacy';

interface LegalModalProps {
  doc: LegalDocType | null;
  onClose: () => void;
}

export function LegalModal({ doc, onClose }: LegalModalProps) {
  useEffect(() => {
    if (!doc) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [doc, onClose]);

  if (!doc) return null;

  const isTerms = doc === 'terms';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[620px] max-h-[85vh] overflow-y-auto rounded-2xl border border-[#DCE4EA] bg-white p-6 sm:p-8 shadow-[0_24px_60px_-20px_rgba(15,31,46,0.28)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#E6EDF1] pb-4">
          <div>
            <p className="text-xs font-medium text-[#0B6E75]">MedGuard AI</p>
            <h2
              id="legal-modal-title"
              className="mt-1 font-display text-xl font-bold text-[#0F1F2E]"
            >
              {isTerms ? 'Terms of Service' : 'Privacy Policy'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal notice"
            className="rounded-lg p-2 text-[#5B6E80] transition-colors hover:bg-[#F2F6F8] hover:text-[#0F1F2E] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-4 text-sm leading-relaxed text-[#3D5163]">
          {isTerms ? (
            <>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  1. Informational decision support only
                </h3>
                <p className="mt-1">
                  MedGuard AI reads prescription text, matches medicines against reference catalogs, and highlights possible interactions for informational purposes only. It is not a medical diagnosis, prescription, or substitute for a licensed doctor or pharmacist.
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  2. Verify before taking medication
                </h3>
                <p className="mt-1">
                  Always verify medicine names, strengths, dosages, and schedules directly with your prescribing clinician or pharmacist, especially when a reading is flagged as uncertain or incomplete.
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  3. Your account responsibility
                </h3>
                <p className="mt-1">
                  Keep your password confidential and ensure your email address is verified. Do not attempt to access accounts belonging to other individuals or submit unlawful content.
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  4. Service availability
                </h3>
                <p className="mt-1">
                  External lookup and translation features may occasionally be unavailable or updated to improve accuracy. MedGuard AI may update these terms as new capabilities are introduced.
                </p>
              </section>
            </>
          ) : (
            <>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  1. Information we collect
                </h3>
                <p className="mt-1">
                  We collect your name, email address, sign-in method (email/password or Google Sign-In managed by Firebase Authentication), required onboarding details (age and preferred language), optional health context (gender, height, weight, emergency contact), and saved prescription verification reports (without storing uploaded prescription images in the database).
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  2. How we protect your account
                </h3>
                <p className="mt-1">
                  Accounts and sessions are managed securely by Firebase Authentication. Your profile and saved reports are stored in Cloud Firestore with strict per-user security rules so only your verified signed-in account can read or modify your data.
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  3. Email verification &amp; password reset
                </h3>
                <p className="mt-1">
                  Email/password accounts require email verification before saving profile details or viewing prescription history. Password reset emails are sent securely through Firebase Authentication.
                </p>
              </section>
              <section>
                <h3 className="font-display text-sm font-semibold text-[#0F1F2E]">
                  4. Your control over profile data
                </h3>
                <p className="mt-1">
                  Every profile is linked strictly to your signed-in account. You can skip optional onboarding fields and edit your saved details at any time from your Account view.
                </p>
              </section>
            </>
          )}
        </div>

        <div className="mt-6 flex justify-end border-t border-[#E6EDF1] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-xl bg-[#0B6E75] px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#08585E] cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
