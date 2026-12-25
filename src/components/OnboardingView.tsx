import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Globe,
  Loader2,
  LogOut,
  Phone,
  Ruler,
  User,
} from 'lucide-react';
import { SUPPORTED_LANGUAGES, type SupportedLanguageCode } from '../i18n/languages';
import type { ProfileResponse, PublicUser, UserGender, UserProfile } from '../types';
import { auth } from '../services/firebase';
import { saveUserProfile, type ProfileUpdateInput } from '../services/firebaseStore';
import { BrandLogo } from './BrandLogo';

interface OnboardingViewProps {
  user: PublicUser;
  initialProfile: UserProfile | null;
  onComplete: (response: ProfileResponse) => void;
  onProgressSaved: (response: ProfileResponse) => void;
  onSignOut: () => Promise<void>;
}

const GENDER_OPTIONS: Array<{ value: UserGender | ''; label: string }> = [
  { value: '', label: 'Prefer not to share right now' },
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
];

const STEPS = [
  { num: 1 as const, label: 'Essentials' },
  { num: 2 as const, label: 'Optional details' },
  { num: 3 as const, label: 'Review' },
];

function formatGenderLabel(value: UserGender | ''): string {
  if (!value) return 'Not provided';
  const match = GENDER_OPTIONS.find((opt) => opt.value === value);
  return match ? match.label : 'Not provided';
}

function formatLanguageLabel(code: string): string {
  const match = SUPPORTED_LANGUAGES.find((lang) => lang.code === code);
  return match ? `${match.name} (${match.nativeName})` : code;
}

export function OnboardingView({
  user,
  initialProfile,
  onComplete,
  onProgressSaved,
  onSignOut,
}: OnboardingViewProps) {
  const initialStep: 1 | 2 | 3 =
    initialProfile?.onboarding_step === 2 || initialProfile?.onboarding_step === 3
      ? initialProfile.onboarding_step
      : 1;

  const [step, setStep] = useState<1 | 2 | 3>(initialStep);

  // Required fields (Step 1)
  const [fullName, setFullName] = useState(user.full_name || '');
  const [age, setAge] = useState(initialProfile?.age ? String(initialProfile.age) : '');
  const [preferredLanguage, setPreferredLanguage] = useState<SupportedLanguageCode>(
    (initialProfile?.preferred_language as SupportedLanguageCode) || 'en',
  );

  // Optional fields (Step 2)
  const [gender, setGender] = useState<UserGender | ''>(initialProfile?.gender || '');
  const [heightCm, setHeightCm] = useState(
    initialProfile?.height_cm ? String(initialProfile.height_cm) : '',
  );
  const [weightKg, setWeightKg] = useState(
    initialProfile?.weight_kg ? String(initialProfile.weight_kg) : '',
  );
  const [emergencyName, setEmergencyName] = useState(
    initialProfile?.emergency_contact_name || '',
  );
  const [emergencyPhone, setEmergencyPhone] = useState(
    initialProfile?.emergency_contact_phone || '',
  );

  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const saveProfile = async (payload: ProfileUpdateInput): Promise<ProfileResponse | null> => {
    setSaving(true);
    setFormError(null);
    setFieldErrors({});
    try {
      if (!auth.currentUser) {
        setFormError('Your session expired. Please sign in again.');
        return null;
      }
      return await saveUserProfile(auth.currentUser, payload);
    } catch {
      setFormError('Could not save your profile right now. Please try again.');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleStep1Submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const cleanName = fullName.replace(/\s+/g, ' ').trim();
    const parsedAge = Number(age.trim());

    if (cleanName.length < 2) {
      errs.full_name = 'Enter your full name (at least 2 characters).';
    }
    if (!age.trim() || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      errs.age = 'Enter a valid age between 1 and 120.';
    }
    if (!preferredLanguage) {
      errs.preferred_language = 'Select your preferred language.';
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setFormError('Please complete the required details to continue.');
      return;
    }

    const updated = await saveProfile({
      full_name: cleanName,
      age: parsedAge,
      preferred_language: preferredLanguage,
      onboarding_step: 2,
    });
    if (updated) {
      onProgressSaved(updated);
      setStep(2);
    }
  };

  const handleStep2Save = async (skip: boolean) => {
    if (skip) {
      const updated = await saveProfile({
        onboarding_step: 3,
      });
      if (updated) {
        onProgressSaved(updated);
        setStep(3);
      }
      return;
    }

    const errs: Record<string, string> = {};
    let parsedHeight: number | null = null;
    let parsedWeight: number | null = null;

    if (heightCm.trim()) {
      const n = Number(heightCm.trim());
      if (!Number.isFinite(n) || n < 30 || n > 260) {
        errs.height_cm = 'Enter a height between 30 and 260 cm.';
      } else {
        parsedHeight = Math.round(n * 10) / 10;
      }
    }

    if (weightKg.trim()) {
      const n = Number(weightKg.trim());
      if (!Number.isFinite(n) || n < 1 || n > 400) {
        errs.weight_kg = 'Enter a weight between 1 and 400 kg.';
      } else {
        parsedWeight = Math.round(n * 10) / 10;
      }
    }

    const cleanEmPhone = emergencyPhone.trim();
    if (cleanEmPhone && !/^\+?[0-9\s\-()]{7,20}$/.test(cleanEmPhone)) {
      errs.emergency_contact_phone = 'Enter a valid phone number (7–20 digits).';
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setFormError('Please fix the highlighted fields or skip optional details.');
      return;
    }

    const updated = await saveProfile({
      gender: gender === '' ? null : gender,
      height_cm: parsedHeight,
      weight_kg: parsedWeight,
      emergency_contact_name: emergencyName.trim() || null,
      emergency_contact_phone: cleanEmPhone || null,
      onboarding_step: 3,
    });
    if (updated) {
      onProgressSaved(updated);
      setStep(3);
    }
  };

  const handleFinish = async () => {
    const cleanName = fullName.replace(/\s+/g, ' ').trim();
    const parsedAge = Number(age.trim());
    const updated = await saveProfile({
      full_name: cleanName,
      age: parsedAge,
      preferred_language: preferredLanguage,
      onboarding_step: 3,
      onboarding_completed: true,
    });
    if (updated) {
      onComplete(updated);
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

      <main className="mx-auto w-full max-w-[760px] flex-1 px-5 py-8 sm:py-12">
        <div className="mb-7">
          <p className="text-xs font-semibold text-[#0B6E75]">
            First-time setup · Step {step} of 3
          </p>
          <h1
            className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#0F1F2E]"
            style={{ textWrap: 'balance' }}
          >
            {step === 1
              ? 'Tell us a bit about you'
              : step === 2
                ? 'Add optional health context'
                : 'Review your profile'}
          </h1>
          <p className="mt-2 text-sm text-[#4F6273]">
            {step === 1
              ? 'Your progress saves automatically as you move through setup.'
              : step === 2
                ? 'Every field below is optional and can be skipped or updated later.'
                : 'Confirm your details before opening the MedGuard AI dashboard.'}
          </p>
        </div>

        {/* Progress indicator */}
        <ol className="mb-7 grid grid-cols-3 gap-3" aria-label="Onboarding progress">
          {STEPS.map((item) => {
            const isActive = step === item.num;
            const isDone = step > item.num;
            return (
              <li key={item.num} className="space-y-2">
                <div
                  className={`h-1.5 rounded-full transition-colors ${
                    isDone || isActive ? 'bg-[#0B6E75]' : 'bg-[#DCE4EA]'
                  }`}
                />
                <div className="flex items-center gap-1.5 text-xs">
                  {isDone ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0E6F4E]" />
                  ) : (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        isActive ? 'font-semibold text-[#0B6E75]' : 'text-[#64748B]'
                      }`}
                    >
                      0{item.num}
                    </span>
                  )}
                  <span
                    className={`truncate ${
                      isActive ? 'font-semibold text-[#0F1F2E]' : 'text-[#5B6E80]'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="surface-card rounded-2xl p-6 sm:p-8">
          {formError && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
              <span>{formError}</span>
            </div>
          )}

          {step === 1 && (
            <form onSubmit={handleStep1Submit} noValidate className="space-y-5">
              <div>
                <label
                  htmlFor="onboard-full-name"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Full name <span className="text-[#A62626]">*</span>
                </label>
                <div className="relative mt-1.5">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="onboard-full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      clearFieldError('full_name');
                    }}
                    placeholder="Your full name"
                    className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] focus:outline-none focus:ring-2 ${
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

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="onboard-age"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Age (years) <span className="text-[#A62626]">*</span>
                  </label>
                  <input
                    id="onboard-age"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={120}
                    step={1}
                    required
                    value={age}
                    onChange={(e) => {
                      setAge(e.target.value);
                      clearFieldError('age');
                    }}
                    placeholder="e.g., 34"
                    className={`mt-1.5 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                      fieldErrors.age
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                  <p className="mt-1 text-xs text-[#64748B]">
                    We only ask for your age, never your full date of birth.
                  </p>
                  {fieldErrors.age && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.age}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="onboard-language"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Preferred language <span className="text-[#A62626]">*</span>
                  </label>
                  <div className="relative mt-1.5">
                    <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <select
                      id="onboard-language"
                      value={preferredLanguage}
                      onChange={(e) => {
                        setPreferredLanguage(e.target.value as SupportedLanguageCode);
                        clearFieldError('preferred_language');
                      }}
                      className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.name} ({lang.nativeName})
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Used for dashboard labels, translations, and voice summaries.
                  </p>
                </div>
              </div>

              <div className="flex justify-end border-t border-[#E6EDF1] pt-5">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                >
                  {saving ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </div>
            </form>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <label
                  htmlFor="onboard-gender"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Gender (optional)
                </label>
                <select
                  id="onboard-gender"
                  value={gender}
                  onChange={(e) => setGender(e.target.value as UserGender | '')}
                  className="mt-1.5 w-full rounded-xl border border-[#D4DFE6] bg-white px-3.5 py-2.5 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                >
                  {GENDER_OPTIONS.map((opt) => (
                    <option key={opt.value || 'none'} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-[#64748B]">
                  Helps surface sex-specific safety guidance when checking medicine interactions.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="onboard-height"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Height in cm (optional)
                  </label>
                  <div className="relative mt-1.5">
                    <Ruler className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="onboard-height"
                      type="number"
                      inputMode="decimal"
                      min={30}
                      max={260}
                      step="0.1"
                      value={heightCm}
                      onChange={(e) => {
                        setHeightCm(e.target.value);
                        clearFieldError('height_cm');
                      }}
                      placeholder="e.g., 168"
                      className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                        fieldErrors.height_cm
                          ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                          : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                      }`}
                    />
                  </div>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Useful reference context when discussing dosages with a clinician.
                  </p>
                  {fieldErrors.height_cm && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.height_cm}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="onboard-weight"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Weight in kg (optional)
                  </label>
                  <input
                    id="onboard-weight"
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={400}
                    step="0.1"
                    value={weightKg}
                    onChange={(e) => {
                      setWeightKg(e.target.value);
                      clearFieldError('weight_kg');
                    }}
                    placeholder="e.g., 64"
                    className={`mt-1.5 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                      fieldErrors.weight_kg
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                  <p className="mt-1 text-xs text-[#64748B]">
                    Supports weight-aware context for certain medications.
                  </p>
                  {fieldErrors.weight_kg && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.weight_kg}</p>
                  )}
                </div>
              </div>

              <div className="border-t border-[#E6EDF1] pt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="onboard-em-name"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Emergency contact name (optional)
                  </label>
                  <input
                    id="onboard-em-name"
                    type="text"
                    value={emergencyName}
                    onChange={(e) => setEmergencyName(e.target.value)}
                    placeholder="e.g., Family member or caregiver"
                    className="mt-1.5 w-full rounded-xl border border-[#D4DFE6] bg-white px-3.5 py-2.5 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                  <p className="mt-1 text-xs text-[#64748B]">
                    Kept private in your account for quick caregiver reference.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="onboard-em-phone"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Emergency contact phone (optional)
                  </label>
                  <div className="relative mt-1.5">
                    <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="onboard-em-phone"
                      type="tel"
                      value={emergencyPhone}
                      onChange={(e) => {
                        setEmergencyPhone(e.target.value);
                        clearFieldError('emergency_contact_phone');
                      }}
                      placeholder="e.g., +91 98765 43210"
                      className={`w-full rounded-xl border bg-white py-2.5 pl-10 pr-3.5 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                        fieldErrors.emergency_contact_phone
                          ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                          : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                      }`}
                    />
                  </div>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Easy to find if you ever need urgent assistance with a prescription.
                  </p>
                  {fieldErrors.emergency_contact_phone && (
                    <p className="mt-1 text-xs text-[#A62626]">
                      {fieldErrors.emergency_contact_phone}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E6EDF1] pt-5">
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setFieldErrors({});
                    setStep(1);
                  }}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#4F6273] transition-colors hover:text-[#0F1F2E] cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleStep2Save(true)}
                    className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-[#CED8DF] bg-white px-4 py-2 text-xs font-semibold text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] disabled:opacity-60 cursor-pointer"
                  >
                    Skip optional details
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleStep2Save(false)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                  >
                    {saving ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <span>Save &amp; review</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-semibold text-[#0F1F2E]">
                    Required details
                  </h2>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="text-xs font-semibold text-[#0B6E75] underline-offset-2 hover:underline cursor-pointer"
                  >
                    Edit
                  </button>
                </div>
                <dl className="divide-y divide-[#E6EDF1] rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 text-xs">
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Full name</dt>
                    <dd className="font-medium text-[#0F1F2E]">{fullName || user.full_name}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Age</dt>
                    <dd className="font-medium text-[#0F1F2E] tabular-nums">
                      {age ? `${age} years` : 'Missing'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Preferred language</dt>
                    <dd className="font-medium text-[#0F1F2E]">
                      {formatLanguageLabel(preferredLanguage)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-semibold text-[#0F1F2E]">
                    Optional health context
                  </h2>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="text-xs font-semibold text-[#0B6E75] underline-offset-2 hover:underline cursor-pointer"
                  >
                    Edit
                  </button>
                </div>
                <dl className="divide-y divide-[#E6EDF1] rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 text-xs">
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Gender</dt>
                    <dd className="font-medium text-[#0F1F2E]">{formatGenderLabel(gender)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Height</dt>
                    <dd className="font-medium text-[#0F1F2E] tabular-nums">
                      {heightCm ? `${heightCm} cm` : 'Not provided'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Weight</dt>
                    <dd className="font-medium text-[#0F1F2E] tabular-nums">
                      {weightKg ? `${weightKg} kg` : 'Not provided'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-[#5B6E80]">Emergency contact</dt>
                    <dd className="font-medium text-[#0F1F2E]">
                      {emergencyName || emergencyPhone
                        ? [emergencyName, emergencyPhone].filter(Boolean).join(' · ')
                        : 'Not provided'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E6EDF1] pt-5">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-[#4F6273] transition-colors hover:text-[#0F1F2E] cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleFinish()}
                  className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                >
                  {saving ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Finishing setup...</span>
                    </>
                  ) : (
                    <>
                      <span>Go to MedGuard AI Dashboard</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
