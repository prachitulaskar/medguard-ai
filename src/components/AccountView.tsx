import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Edit3,
  Globe,
  Loader2,
  LogOut,
  Mail,
  Phone,
  Ruler,
  User,
} from 'lucide-react';
import { sendEmailVerification, signOut } from 'firebase/auth';
import { SUPPORTED_LANGUAGES, type SupportedLanguageCode } from '../i18n/languages';
import type { ProfileResponse, PublicUser, UserGender, UserProfile } from '../types';
import { auth } from '../services/firebase';
import { mapFirebaseAuthError, saveUserProfile } from '../services/firebaseStore';
import { LegalModal, type LegalDocType } from './LegalModal';

interface AccountViewProps {
  user: PublicUser;
  profile: UserProfile | null;
  authMethod?: 'email_password' | 'google';
  onBackToApp: () => void;
  onRefreshUser: () => void;
  onProfileUpdated: (response: ProfileResponse) => void;
  onSignedOut: () => void;
}

const GENDER_OPTIONS: Array<{ value: UserGender | ''; label: string }> = [
  { value: '', label: 'Not provided' },
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
];

function formatProvider(provider: PublicUser['auth_provider']): string {
  if (provider === 'both') return 'Email & password + Google';
  if (provider === 'google') return 'Google Sign-In';
  return 'Email & password';
}

function formatGender(value: UserGender | null | undefined): string {
  if (!value) return 'Not provided';
  return GENDER_OPTIONS.find((opt) => opt.value === value)?.label ?? 'Not provided';
}

function formatLanguage(code: string | null | undefined): string {
  if (!code) return 'English';
  const match = SUPPORTED_LANGUAGES.find((lang) => lang.code === code);
  return match ? `${match.name} (${match.nativeName})` : code;
}

export function AccountView({
  user,
  profile,
  authMethod,
  onBackToApp,
  onRefreshUser,
  onProfileUpdated,
  onSignedOut,
}: AccountViewProps) {
  const [signingOut, setSigningOut] = useState(false);
  const [resending, setResending] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [legalDoc, setLegalDoc] = useState<LegalDocType | null>(null);

  // Edit profile state
  const [editing, setEditing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [fullName, setFullName] = useState(user.full_name || '');
  const [age, setAge] = useState(profile?.age ? String(profile.age) : '');
  const [preferredLanguage, setPreferredLanguage] = useState<SupportedLanguageCode>(
    (profile?.preferred_language as SupportedLanguageCode) || 'en',
  );
  const [gender, setGender] = useState<UserGender | ''>(profile?.gender || '');
  const [heightCm, setHeightCm] = useState(profile?.height_cm ? String(profile.height_cm) : '');
  const [weightKg, setWeightKg] = useState(profile?.weight_kg ? String(profile.weight_kg) : '');
  const [emergencyName, setEmergencyName] = useState(profile?.emergency_contact_name || '');
  const [emergencyPhone, setEmergencyPhone] = useState(profile?.emergency_contact_phone || '');

  const openEditForm = () => {
    setFullName(user.full_name || '');
    setAge(profile?.age ? String(profile.age) : '');
    setPreferredLanguage((profile?.preferred_language as SupportedLanguageCode) || 'en');
    setGender(profile?.gender || '');
    setHeightCm(profile?.height_cm ? String(profile.height_cm) : '');
    setWeightKg(profile?.weight_kg ? String(profile.weight_kg) : '');
    setEmergencyName(profile?.emergency_contact_name || '');
    setEmergencyPhone(profile?.emergency_contact_phone || '');
    setFieldErrors({});
    setErrorMessage(null);
    setStatusMessage(null);
    setEditing(true);
  };

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const errs: Record<string, string> = {};
    const cleanName = fullName.replace(/\s+/g, ' ').trim();
    const parsedAge = Number(age.trim());

    if (cleanName.length < 2) {
      errs.full_name = 'Enter your full name (at least 2 characters).';
    }
    if (!age.trim() || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      errs.age = 'Enter a valid age between 1 and 120.';
    }

    let parsedHeight: number | null = null;
    if (heightCm.trim()) {
      const h = Number(heightCm.trim());
      if (!Number.isFinite(h) || h < 30 || h > 260) {
        errs.height_cm = 'Enter a height between 30 and 260 cm.';
      } else {
        parsedHeight = Math.round(h * 10) / 10;
      }
    }

    let parsedWeight: number | null = null;
    if (weightKg.trim()) {
      const w = Number(weightKg.trim());
      if (!Number.isFinite(w) || w < 1 || w > 400) {
        errs.weight_kg = 'Enter a weight between 1 and 400 kg.';
      } else {
        parsedWeight = Math.round(w * 10) / 10;
      }
    }

    const cleanPhone = emergencyPhone.trim();
    if (cleanPhone && !/^\+?[0-9\s\-()]{7,20}$/.test(cleanPhone)) {
      errs.emergency_contact_phone = 'Enter a valid phone number (7–20 digits).';
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setErrorMessage('Please fix the highlighted profile fields.');
      return;
    }

    setFieldErrors({});
    setSavingProfile(true);
    try {
      if (!auth.currentUser) {
        setErrorMessage('Your session expired. Please sign in again.');
        return;
      }
      const updated = await saveUserProfile(auth.currentUser, {
        full_name: cleanName,
        age: parsedAge,
        preferred_language: preferredLanguage,
        gender: gender === '' ? null : gender,
        height_cm: parsedHeight,
        weight_kg: parsedWeight,
        emergency_contact_name: emergencyName.trim() || null,
        emergency_contact_phone: cleanPhone || null,
        onboarding_completed: true,
      });
      onProfileUpdated(updated);
      setEditing(false);
      setStatusMessage('Your profile has been updated.');
    } catch {
      setErrorMessage('Unable to save your profile changes right now.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleLogout = async () => {
    setSigningOut(true);
    setErrorMessage(null);
    try {
      await signOut(auth);
      onSignedOut();
    } catch {
      setErrorMessage('Unable to sign out right now.');
    } finally {
      setSigningOut(false);
    }
  };

  const handleResendVerification = async () => {
    setResending(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      if (!auth.currentUser) {
        setErrorMessage('Your session expired. Please sign in again.');
        return;
      }
      await sendEmailVerification(auth.currentUser);
      setStatusMessage('Verification link sent. Please check your inbox.');
    } catch (error) {
      setErrorMessage(mapFirebaseAuthError(error));
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="mx-auto max-w-[780px] animate-fade-up py-2 sm:py-4">
      <button
        type="button"
        onClick={onBackToApp}
        className="mb-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#4F6273] transition-colors hover:text-[#0B6E75] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to prescription analysis</span>
      </button>

      <div className="surface-card rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E6EDF1] pb-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EBF4F5] text-[#0B6E75]">
              <User className="h-6 w-6" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#0F1F2E]">{user.full_name}</h1>
              <p className="text-xs font-mono text-[#5B6E80] break-all">{user.email}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={signingOut}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#CED8DF] bg-white px-4 py-2 text-xs font-semibold text-[#0F1F2E] transition-colors hover:border-[#C43C3C] hover:bg-[#FDF3F3] hover:text-[#A62626] disabled:opacity-60 cursor-pointer"
          >
            {signingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
          </button>
        </div>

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

        {/* Personal profile details & inline editor */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-[#0F1F2E]">
                Personal profile
              </h2>
              <p className="text-xs text-[#5B6E80]">
                Saved privately with your account and editable anytime.
              </p>
            </div>
            {!editing && (
              <button
                type="button"
                onClick={openEditForm}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0F1F2E] transition-colors hover:border-[#0B6E75] hover:bg-[#F3F9FA] hover:text-[#08585E] cursor-pointer"
              >
                <Edit3 className="h-3.5 w-3.5" />
                <span>Edit profile</span>
              </button>
            )}
          </div>

          {!editing ? (
            <dl className="divide-y divide-[#E6EDF1] rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 text-xs">
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Full name</dt>
                <dd className="font-medium text-[#0F1F2E]">{user.full_name}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Age</dt>
                <dd className="font-medium text-[#0F1F2E] tabular-nums">
                  {profile?.age ? `${profile.age} years` : 'Not set'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Preferred language</dt>
                <dd className="font-medium text-[#0F1F2E]">
                  {formatLanguage(profile?.preferred_language)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Gender</dt>
                <dd className="font-medium text-[#0F1F2E]">{formatGender(profile?.gender)}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Height</dt>
                <dd className="font-medium text-[#0F1F2E] tabular-nums">
                  {profile?.height_cm ? `${profile.height_cm} cm` : 'Not provided'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Weight</dt>
                <dd className="font-medium text-[#0F1F2E] tabular-nums">
                  {profile?.weight_kg ? `${profile.weight_kg} kg` : 'Not provided'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-[#5B6E80]">Emergency contact</dt>
                <dd className="text-right font-medium text-[#0F1F2E]">
                  {profile?.emergency_contact_name || profile?.emergency_contact_phone
                    ? [profile.emergency_contact_name, profile.emergency_contact_phone]
                        .filter(Boolean)
                        .join(' · ')
                    : 'Not provided'}
                </dd>
              </div>
            </dl>
          ) : (
            <form
              onSubmit={handleSaveProfile}
              noValidate
              className="space-y-4 rounded-xl border border-[#C6DCE0] bg-[#F7FBFC] p-4 sm:p-5"
            >
              <div>
                <label
                  htmlFor="account-full-name"
                  className="block text-xs font-semibold text-[#2A3D4F]"
                >
                  Full name <span className="text-[#A62626]">*</span>
                </label>
                <input
                  id="account-full-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    clearFieldError('full_name');
                  }}
                  className={`mt-1.5 w-full rounded-xl border bg-white px-3.5 py-2 text-sm text-[#0F1F2E] focus:outline-none focus:ring-2 ${
                    fieldErrors.full_name
                      ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                      : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                  }`}
                />
                {fieldErrors.full_name && (
                  <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.full_name}</p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="account-age"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Age (years) <span className="text-[#A62626]">*</span>
                  </label>
                  <input
                    id="account-age"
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
                    className={`mt-1.5 w-full rounded-xl border bg-white px-3.5 py-2 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                      fieldErrors.age
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                  {fieldErrors.age && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.age}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="account-language"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Preferred language <span className="text-[#A62626]">*</span>
                  </label>
                  <div className="relative mt-1.5">
                    <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <select
                      id="account-language"
                      value={preferredLanguage}
                      onChange={(e) =>
                        setPreferredLanguage(e.target.value as SupportedLanguageCode)
                      }
                      className="w-full rounded-xl border border-[#D4DFE6] bg-white py-2 pl-9 pr-3 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.name} ({lang.nativeName})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="account-gender"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Gender (optional)
                  </label>
                  <select
                    id="account-gender"
                    value={gender}
                    onChange={(e) => setGender(e.target.value as UserGender | '')}
                    className="mt-1.5 w-full rounded-xl border border-[#D4DFE6] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  >
                    {GENDER_OPTIONS.map((opt) => (
                      <option key={opt.value || 'none'} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="account-height"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Height in cm (optional)
                  </label>
                  <div className="relative mt-1.5">
                    <Ruler className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="account-height"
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
                      className={`w-full rounded-xl border bg-white py-2 pl-9 pr-3 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                        fieldErrors.height_cm
                          ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                          : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                      }`}
                    />
                  </div>
                  {fieldErrors.height_cm && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.height_cm}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="account-weight"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Weight in kg (optional)
                  </label>
                  <input
                    id="account-weight"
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
                    className={`mt-1.5 w-full rounded-xl border bg-white px-3 py-2 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                      fieldErrors.weight_kg
                        ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                        : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                    }`}
                  />
                  {fieldErrors.weight_kg && (
                    <p className="mt-1 text-xs text-[#A62626]">{fieldErrors.weight_kg}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="account-em-name"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Emergency contact name (optional)
                  </label>
                  <input
                    id="account-em-name"
                    type="text"
                    value={emergencyName}
                    onChange={(e) => setEmergencyName(e.target.value)}
                    placeholder="Caregiver or family member"
                    className="mt-1.5 w-full rounded-xl border border-[#D4DFE6] bg-white px-3.5 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                </div>

                <div>
                  <label
                    htmlFor="account-em-phone"
                    className="block text-xs font-semibold text-[#2A3D4F]"
                  >
                    Emergency contact phone (optional)
                  </label>
                  <div className="relative mt-1.5">
                    <Phone className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="account-em-phone"
                      type="tel"
                      value={emergencyPhone}
                      onChange={(e) => {
                        setEmergencyPhone(e.target.value);
                        clearFieldError('emergency_contact_phone');
                      }}
                      placeholder="+91 98765 43210"
                      className={`w-full rounded-xl border bg-white py-2 pl-9 pr-3 text-sm text-[#0F1F2E] tabular-nums focus:outline-none focus:ring-2 ${
                        fieldErrors.emergency_contact_phone
                          ? 'border-[#C43C3C] focus:border-[#C43C3C] focus:ring-[#C43C3C]/15'
                          : 'border-[#D4DFE6] focus:border-[#0B6E75] focus:ring-[#0B6E75]/15'
                      }`}
                    />
                  </div>
                  {fieldErrors.emergency_contact_phone && (
                    <p className="mt-1 text-xs text-[#A62626]">
                      {fieldErrors.emergency_contact_phone}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#DCE4EA] pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setFieldErrors({});
                    setErrorMessage(null);
                  }}
                  className="inline-flex min-h-[38px] items-center rounded-xl border border-[#CED8DF] bg-white px-4 py-1.5 text-xs font-semibold text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[#0B6E75] px-5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                >
                  {savingProfile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{savingProfile ? 'Saving...' : 'Save changes'}</span>
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Account & session details */}
        <section className="space-y-3">
          <h2 className="font-display text-sm font-semibold text-[#0F1F2E]">
            Account &amp; security
          </h2>
          <dl className="divide-y divide-[#E6EDF1] rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 text-xs">
            <div className="flex items-center justify-between gap-4 py-3.5">
              <dt className="text-[#5B6E80]">Email verification</dt>
              <dd
                className={`font-semibold ${
                  user.is_email_verified ? 'text-[#0E6F4E]' : 'text-[#9A5A06]'
                }`}
              >
                {user.is_email_verified ? 'Verified' : 'Pending verification'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-3.5">
              <dt className="text-[#5B6E80]">Linked sign-in methods</dt>
              <dd className="font-medium text-[#0F1F2E]">
                {formatProvider(user.auth_provider)}
              </dd>
            </div>
            {authMethod && (
              <div className="flex items-center justify-between gap-4 py-3.5">
                <dt className="text-[#5B6E80]">Current session</dt>
                <dd className="font-medium text-[#0F1F2E]">
                  {authMethod === 'google' ? 'Google Sign-In' : 'Email & password'}
                </dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-4 py-3.5">
              <dt className="text-[#5B6E80]">Account status</dt>
              <dd className="font-medium capitalize text-[#0F1F2E]">
                {user.account_status.replace('_', ' ')}
              </dd>
            </div>
          </dl>
        </section>

        {!user.is_email_verified && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EBD5A7] bg-[#FFF9EC] p-4 text-xs text-[#6B4307]">
            <div className="flex items-start gap-2.5">
              <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
              <span>
                Your email address is not verified yet. Check your inbox or request a fresh link.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleResendVerification()}
              disabled={resending}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#9A5A06] px-3.5 py-1.5 font-semibold text-white transition-colors hover:bg-[#7D4905] disabled:opacity-60 cursor-pointer"
            >
              {resending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>{resending ? 'Sending...' : 'Resend verification email'}</span>
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-4 border-t border-[#E6EDF1] pt-4 text-xs text-[#5B6E80]">
          <button
            type="button"
            onClick={() => setLegalDoc('terms')}
            className="hover:text-[#0B6E75] cursor-pointer"
          >
            Terms of Service
          </button>
          <button
            type="button"
            onClick={() => setLegalDoc('privacy')}
            className="hover:text-[#0B6E75] cursor-pointer"
          >
            Privacy Policy
          </button>
        </div>
      </div>

      <LegalModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </div>
  );
}
