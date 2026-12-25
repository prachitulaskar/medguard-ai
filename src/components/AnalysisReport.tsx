import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Check,
  Printer,
  Search,
  ShieldAlert,
  ShieldCheck,
  RotateCcw,
  Volume2,
  Pause,
  Loader2,
  ChevronDown,
  Info,
  Pencil,
  Bell,
} from 'lucide-react';
import type {
  ConfidenceLevel,
  DataSourceKey,
  MedicineUserStatus,
  OriginalOcrSnapshot,
  PrescriptionAnalysisResponse,
  SafetyWarning,
  VerificationSource,
  VerifiedMedicine,
} from '../types';
import { authFetch } from '../services/apiFetch';
import {
  AudioGuideBar,
  type ActiveAudioRequest,
  type AudioScope,
} from './AudioGuideBar';
import { PrescriptionVerificationPanel } from './PrescriptionVerificationPanel';
import { EvaluationDrawer } from './EvaluationDrawer';
import type { SupportedLanguageCode } from '../i18n/languages';
import { getUiStrings, type UiStrings } from '../i18n/uiStrings';
import medicinePlaceholderImg from '../assets/images/medicine_placeholder_1797950127427.jpg';

function getSafePhotoUrl(url: string | null | undefined): string {
  if (!url) return medicinePlaceholderImg;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    // Fall back to local clinical dummy image
  }
  return medicinePlaceholderImg;
}

interface AnalysisReportProps {
  analysis: PrescriptionAnalysisResponse;
  imagePreview?: string | null;
  showImageInPanel?: boolean;
  language: SupportedLanguageCode;
  onLanguageChange: (lang: SupportedLanguageCode) => void;
  onInspectCatalog: (query: string) => void;
  onEditInManual: (medicines: VerifiedMedicine[], notes: string) => void;
  onUpdateAnalysis?: (updated: PrescriptionAnalysisResponse) => void;
  onSetReminders?: (analysis: PrescriptionAnalysisResponse) => void;
  onReset?: () => void;
}

type FilterTab = 'ALL' | ConfidenceLevel;

const CONFIDENCE_STYLES: Record<
  ConfidenceLevel,
  {
    label: string;
    cardBorder: string;
    headerBg: string;
    statusText: string;
    noteText: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  GREEN: {
    label: 'Exact match',
    cardBorder: 'border-[#BFE3D5]',
    headerBg: 'bg-[#F2FAF6]',
    statusText: 'text-[#0E6F4E]',
    noteText: 'text-[#2D4A3F]',
    icon: CheckCircle2,
  },
  YELLOW: {
    label: 'Needs confirmation',
    cardBorder: 'border-[#EAD3A8]',
    headerBg: 'bg-[#FDF8EE]',
    statusText: 'text-[#9A5A06]',
    noteText: 'text-[#5C431C]',
    icon: AlertTriangle,
  },
  RED: {
    label: 'Medicine not identified',
    cardBorder: 'border-[#EBC4C4]',
    headerBg: 'bg-[#FDF3F3]',
    statusText: 'text-[#A62626]',
    noteText: 'text-[#5E2828]',
    icon: AlertOctagon,
  },
};

const USER_STATUS_BADGE_STYLES: Record<MedicineUserStatus, string> = {
  'Verified by user': 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]',
  'Needs confirmation': 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
  'Uncertain OCR': 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F]',
  'Catalogue match suggested': 'border-[#C6DCE0] bg-[#EBF4F5] text-[#08585E]',
  'Medicine not identified': 'border-[#E5B8B8] bg-[#FAE8E8] text-[#991B1B]',
  'Strength mismatch': 'border-[#E5B8B8] bg-[#FAE8E8] text-[#991B1B]',
  'Dosage information missing': 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
};

const DATA_SOURCE_LABELS: Record<DataSourceKey, string> = {
  drugdb: 'DrugDB India',
  local_catalog: 'Local Catalog',
  ai_fallback: 'AI Reference',
};

function getSourceBadge(source: VerificationSource, level: ConfidenceLevel): {
  label: string;
  className: string;
} {
  if (source === 'drugdb') {
    return level === 'GREEN'
      ? {
          label: 'Primary · DrugDB India',
          className: 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]',
        }
      : {
          label: 'Suggested · DrugDB India',
          className: 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
        };
  }
  if (source === 'ai_fallback') {
    return {
      label: 'AI Reference – Confirm with Pharmacist',
      className: 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
    };
  }
  if (source === 'unverified' || level === 'RED') {
    return {
      label: 'Not identified – Ask Pharmacist',
      className: 'border-[#E5B8B8] bg-[#FAE8E8] text-[#991B1B]',
    };
  }
  return level === 'GREEN'
    ? {
        label: 'Exact match · Local Indian Catalog',
        className: 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]',
      }
    : {
        label: 'Suggested · Local Indian Catalog',
        className: 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
      };
}

function WarningItem({ warning }: { warning: SafetyWarning }) {
  const isHigh = warning.severity === 'HIGH';
  return (
    <div
      className={`rounded-2xl border p-4 sm:p-5 shadow-[0_1px_2px_rgba(15,31,46,0.03)] ${
        isHigh ? 'border-[#EBC4C4] bg-[#FDF4F4]' : 'border-[#ECD4A5] bg-[#FDF9EF]'
      }`}
    >
      <div className="flex items-start gap-3.5">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
            isHigh ? 'bg-[#FAE3E3] text-[#A62626]' : 'bg-[#F9ECCF] text-[#9A5A06]'
          }`}
        >
          {isHigh ? (
            <ShieldAlert className="h-5 w-5" />
          ) : (
            <AlertTriangle className="h-5 w-5" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h4 className={`text-sm font-bold ${isHigh ? 'text-[#7F1D1D]' : 'text-[#78450A]'}`}>
              {warning.title}
            </h4>
            <span className="text-xs text-[#64748B]" aria-hidden="true">·</span>
            <span className={`text-xs font-semibold ${isHigh ? 'text-[#A62626]' : 'text-[#9A5A06]'}`}>
              {isHigh ? 'High severity' : 'Moderate severity'}
            </span>
            <span className="text-xs text-[#64748B]" aria-hidden="true">·</span>
            <span className="text-xs text-[#4F6273]">
              {warning.category === 'DUPLICATE_INGREDIENT'
                ? 'Duplicate active ingredient'
                : warning.category === 'DRUG_INTERACTION'
                  ? 'Drug interaction'
                  : 'Same drug class'}
            </span>
          </div>
          <p className="mt-1.5 text-sm leading-relaxed text-[#243444]">{warning.description}</p>
          <p className="mt-2.5 rounded-lg bg-white/75 px-3 py-2 text-xs font-medium text-[#0F1F2E]">
            Safety note: <span className="font-normal text-[#334659]">{warning.recommendation}</span>
          </p>
          {(warning.evidence_level || warning.source_reference) && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#4F6273]">
              {warning.evidence_level && (
                <span className="font-semibold text-[#243444]">
                  {warning.evidence_level === 'ESTABLISHED_CLINICAL'
                    ? 'Established clinical interaction'
                    : warning.evidence_level === 'MODERATE_CLINICAL'
                      ? 'Clinical caution'
                      : 'Research association'}
                </span>
              )}
              {warning.evidence_level && warning.source_reference && <span aria-hidden="true">·</span>}
              {warning.source_reference && <span>Source: {warning.source_reference}</span>}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function MedicineCard({
  med,
  index,
  t,
  onInspectCatalog,
  onListen,
  onCorrect,
  isUpdating,
  isPlayingThis,
  isLoadingThis,
}: {
  med: VerifiedMedicine;
  index: number;
  t: UiStrings;
  onInspectCatalog: (query: string) => void;
  onListen: () => void;
  onCorrect?: (
    nextName: string,
    nextStrength: string,
    nextDosage: string,
    nextFrequency: string,
    nextDuration: string,
    nextDosageForm: string,
  ) => Promise<void>;
  isUpdating?: boolean;
  isPlayingThis: boolean;
  isLoadingThis: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(med.brand_name_raw);
  const [draftStrength, setDraftStrength] = useState(med.strength ?? '');
  const [draftDosageForm, setDraftDosageForm] = useState(med.dosage_form_raw ?? med.dosage_form ?? '');
  const [draftDosage, setDraftDosage] = useState(med.dosage === 'Not specified' ? '' : med.dosage);
  const [draftFreq, setDraftFreq] = useState(med.frequency === 'Not specified' ? '' : med.frequency);
  const [draftDuration, setDraftDuration] = useState(
    med.duration === 'Not specified' ? '' : med.duration ?? '',
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCorrect) return;
    const trimmed = draftName.trim();
    if (!trimmed) {
      setEditError('Please enter a medicine name.');
      return;
    }
    setEditError(null);
    try {
      await onCorrect(
        trimmed,
        draftStrength.trim(),
        draftDosage.trim() || 'Not specified',
        draftFreq.trim() || 'Not specified',
        draftDuration.trim() || 'Not specified',
        draftDosageForm.trim(),
      );
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to re-check medicine.');
    }
  };

  const style = CONFIDENCE_STYLES[med.confidence_level];
  const StatusIcon = style.icon;
  const displayName =
    med.user_confirmed || med.match_stage === 'exact'
      ? (med.matched_brand_name ?? med.brand_name_raw)
      : med.brand_name_raw;
  const sourceKey: VerificationSource =
    med.verification_source ??
    (med.confidence_level === 'RED' ? 'unverified' : 'local_catalog');
  const sourceBadge = getSourceBadge(sourceKey, med.confidence_level);
  const hasOcrConf =
    typeof med.ocr_confidence === 'number' && Number.isFinite(med.ocr_confidence);
  const userStatus: MedicineUserStatus = med.user_confirmed
    ? 'Verified by user'
    : med.user_status ??
      (med.confidence_level === 'RED'
        ? 'Medicine not identified'
        : med.confidence_level === 'GREEN'
          ? 'Needs confirmation'
          : 'Catalogue match suggested');
  const isRed = med.confidence_level === 'RED';
  const hasAbout = !isRed && Boolean(med.about_medicine);
  const hasUses = !isRed && Array.isArray(med.used_for) && med.used_for.length > 0;
  const hasEffect = !isRed && Boolean(med.how_it_works);
  const hasSideEffects =
    !isRed && Array.isArray(med.common_side_effects) && med.common_side_effects.length > 0;
  const hasSeekHelp = !isRed && Boolean(med.when_to_seek_help);
  const hasAnyPatientInfo = hasAbout || hasUses || hasEffect || hasSideEffects || hasSeekHelp;
  const photoSrc = !isRed && !imgFailed ? getSafePhotoUrl(med.image_url) : medicinePlaceholderImg;
  const hasRealPhoto = !isRed && !imgFailed && Boolean(med.image_url) && photoSrc !== medicinePlaceholderImg;

  return (
    <article
      className={`overflow-hidden rounded-2xl border bg-white shadow-[0_1px_2px_rgba(15,31,46,0.03),0_8px_20px_-16px_rgba(15,31,46,0.16)] transition-shadow hover:shadow-[0_2px_6px_rgba(15,31,46,0.045),0_12px_26px_-16px_rgba(15,31,46,0.2)] ${style.cardBorder}`}
    >
      {/* Card Header */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 ${style.headerBg} ${style.cardBorder}`}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          <span className="font-mono text-xs text-[#526476] tabular-nums">
            {String(index + 1).padStart(2, '0')}.
          </span>
          <h3 className="font-display text-base font-bold text-[#0F1F2E]">{displayName}</h3>
          <span
            className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 ${sourceBadge.className}`}
          >
            {sourceBadge.label}
          </span>
          {med.is_discontinued && (
            <span className="inline-flex items-center rounded border border-[#E5B8B8] bg-[#FAE8E8] px-2 py-0.5 text-[11px] font-semibold text-[#991B1B] whitespace-nowrap shrink-0">
              Discontinued
            </span>
          )}
          {med.review_required && (
            <span
              title={med.review_reasons || 'Flagged review_required in medicines_cleaned'}
              className="inline-flex items-center rounded border border-[#E6CE9D] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#78350F] whitespace-nowrap shrink-0"
            >
              Review required
            </span>
          )}
          {med.variant_suffix_warning && (
            <span className="inline-flex items-center gap-1 rounded border border-[#E6CE9D] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#78350F] whitespace-nowrap shrink-0">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              {med.variant_suffix_warning}
            </span>
          )}
          {med.brand_name_original && (
            <span className="text-xs text-[#526476]">
              {t.report.writtenAs} “{med.brand_name_original}”
            </span>
          )}
          {!med.brand_name_original &&
            med.matched_brand_name &&
            med.matched_brand_name.toLowerCase() !== med.brand_name_raw.toLowerCase() && (
              <span className="text-xs text-[#526476]">
                {t.report.writtenAs} “{med.brand_name_raw}”
              </span>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-2 whitespace-nowrap shrink-0">
          <span
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${USER_STATUS_BADGE_STYLES[userStatus]}`}
          >
            <StatusIcon className="h-3.5 w-3.5" />
            <span>{userStatus}</span>
          </span>
        </div>
      </div>

      {/* Responsive Two-Column Body: Details (Left) | Uses & Effects (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left Column: Medicine Identification, Dosage & Actions */}
        <div className="flex flex-col justify-between gap-4 p-5 lg:col-span-6">
          <div className="space-y-4">
            {/* Medicine Photo (DrugDB photo or clinical dummy placeholder) + Identification */}
            <div className="flex items-start gap-3.5">
              <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[#DCE5EA] bg-[#F4F8F9] sm:h-20 sm:w-20">
                <img
                  src={photoSrc}
                  alt={hasRealPhoto ? (med.matched_brand_name ?? med.brand_name_raw) : 'Medicine placeholder'}
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="h-full w-full object-contain p-1"
                />
                {!hasRealPhoto && (
                  <span className="absolute bottom-0 inset-x-0 bg-[#0F1F2E]/65 px-1 py-0.5 text-center text-[9px] font-medium text-white">
                    No photo
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                {/* Generic Name + Form + Standard Codes */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4F6273]">
                  {med.generic_name ? (
                    <span className="font-medium text-[#2A3D4F]">{med.generic_name}</span>
                  ) : med.matched_brand_name ? (
                    <span className="text-[#526476]">Composition not listed in source</span>
                  ) : (
                    <span>No verified match across DrugDB, catalog, or AI reference</span>
                  )}
                  {med.dosage_form && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{med.dosage_form}</span>
                    </>
                  )}
                  {med.drugdb_product_id && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[#0B6E75]">
                        {med.drugdb_product_id}
                      </span>
                    </>
                  )}
                </div>

                {/* DrugDB NLEM 2022, MRP & Ceiling Price */}
                {(med.essential_medicine || med.mrp != null || med.ceiling_price) && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {med.essential_medicine && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[#E8F6EE] px-1.5 py-0.5 font-semibold text-[#0E6F4E]">
                        <ShieldCheck className="h-3 w-3" />
                        NLEM 2022
                      </span>
                    )}
                    {typeof med.mrp === 'number' && (
                      <span className="font-mono font-medium text-[#334659]">
                        MRP ₹{med.mrp.toFixed(2)}
                      </span>
                    )}
                    {med.ceiling_price && (
                      <span className="font-mono text-[#0E6F4E]">
                        Cap ₹{med.ceiling_price.price.toFixed(2)}/{med.ceiling_price.per}
                      </span>
                    )}
                  </div>
                )}

                {/* DrugDB transparency flags (fuzzy / searched_as / unit_ignored / ignored) */}
                {med.drugdb_flags &&
                  (med.drugdb_flags.fuzzy ||
                    med.drugdb_flags.unit_ignored ||
                    med.drugdb_flags.searched_as ||
                    (med.drugdb_flags.ignored && med.drugdb_flags.ignored.length > 0)) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {med.drugdb_flags.fuzzy && (
                        <span className="rounded border border-[#E6CE9D] bg-[#FBF2DF] px-1.5 py-0.5 font-semibold text-[#854D0E]">
                          Fuzzy typo match
                        </span>
                      )}
                      {med.drugdb_flags.unit_ignored && (
                        <span className="rounded border border-[#E6CE9D] bg-[#FEF3C7] px-1.5 py-0.5 font-semibold text-[#78350F]">
                          Unit ignored — verify mcg/mg/g
                        </span>
                      )}
                      {med.drugdb_flags.ignored && med.drugdb_flags.ignored.length > 0 && (
                        <span className="rounded border border-[#E6CE9D] bg-[#FDF8EE] px-1.5 py-0.5 font-medium text-[#78350F]">
                          Form ignored: {med.drugdb_flags.ignored.join(', ')}
                        </span>
                      )}
                      {med.drugdb_flags.searched_as && (
                        <span className="rounded bg-[#EBF4F5] px-1.5 py-0.5 font-mono text-[#08585E]">
                          Searched as: {med.drugdb_flags.searched_as}
                        </span>
                      )}
                    </div>
                  )}
              </div>
            </div>

            {/* Active Ingredient Pills */}
            {med.active_ingredients.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {med.active_ingredients.map((ing) => (
                  <span
                    key={ing}
                    className="rounded-md bg-[#EBF4F5] px-2 py-0.5 font-mono text-[11px] font-medium text-[#08585E]"
                  >
                    {ing.charAt(0).toUpperCase() + ing.slice(1)}
                  </span>
                ))}
              </div>
            )}

            {/* Separate OCR confidence vs. Catalogue match confidence */}
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#DCE5EA] bg-[#FBFDFE] px-3 py-2 text-[11px]">
              <div>
                <p className="font-medium text-[#526476]">OCR confidence</p>
                <p className="mt-0.5 font-semibold text-[#0F1F2E]">
                  {hasOcrConf ? (
                    <span className="font-mono tabular-nums">
                      {((med.ocr_confidence as number) * 100).toFixed(0)}%
                      <span className="ml-1 font-sans text-[10px] font-normal text-[#64748B]">
                        ({med.ocr_confidence_source === 'trocr' ? 'TrOCR' : 'Vision est.'})
                      </span>
                    </span>
                  ) : (
                    <span className="text-[#64748B]">Confidence unavailable</span>
                  )}
                </p>
              </div>
              <div>
                <p className="font-medium text-[#526476]">Catalogue match</p>
                <p className="mt-0.5 font-semibold">
                  {med.matched_brand_name ? (
                    <span className="font-mono text-[#0B6E75] tabular-nums">
                      {med.match_score.toFixed(0)}%
                      <span className="ml-1 font-sans text-[10px] font-normal text-[#526476]">
                        ({med.match_stage})
                      </span>
                    </span>
                  ) : (
                    <span className="text-[#A62626]">No match</span>
                  )}
                </p>
              </div>
            </div>

            {isRed && (
              <p className="rounded-lg border border-[#EBC4C4] bg-[#FDF3F3] px-3 py-1.5 text-xs font-semibold text-[#991B1B]">
                Medicine could not be identified confidently
              </p>
            )}

            {/* Audit snapshot when user edited this entry */}
            {med.user_corrected && med.original_ocr_snapshot && (
              <p className="rounded-lg border border-[#C6DCE0] bg-[#F2F8F9] px-3 py-1.5 text-[11px] text-[#2A3D4F]">
                <span className="font-semibold text-[#0B6E75]">Original OCR preserved: </span>
                “{med.original_ocr_snapshot.brand_name}”
                {med.original_ocr_snapshot.strength ? ` · ${med.original_ocr_snapshot.strength}` : ''}
                {med.original_ocr_snapshot.dosage_form ? ` · ${med.original_ocr_snapshot.dosage_form}` : ''}
                {` · ${med.original_ocr_snapshot.dosage} · ${med.original_ocr_snapshot.frequency}`}
                {med.original_ocr_snapshot.duration ? ` · ${med.original_ocr_snapshot.duration}` : ''}
              </p>
            )}

            {/* Strength, Dosage & Frequency */}
            <dl className="grid grid-cols-2 gap-3 rounded-xl bg-[#F6F9FB] px-3.5 py-2.5 sm:grid-cols-3">
              {med.strength && (
                <div>
                  <dt className="text-[11px] font-medium text-[#526476]">Strength</dt>
                  <dd className="mt-0.5 font-mono text-sm font-semibold text-[#0F1F2E] tabular-nums">
                    {med.strength}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-[11px] font-medium text-[#526476]">{t.report.dosage}</dt>
                <dd className="mt-0.5 font-mono text-sm font-semibold text-[#0F1F2E] tabular-nums">
                  {med.dosage}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-[#526476]">{t.report.frequency}</dt>
                <dd className="mt-0.5 text-sm font-semibold text-[#0F1F2E]">{med.frequency}</dd>
              </div>
            </dl>

            {/* Safety Note */}
            <p className={`text-xs leading-relaxed ${style.noteText}`}>{med.safety_note}</p>

            {/* Flag details when record carries review_required / discontinued status */}
            {(med.review_required || med.is_discontinued) && (
              <div className="rounded-lg border border-[#ECD4A5] bg-[#FDF9EF] px-3 py-2 text-[11px] text-[#78350F]">
                <span className="font-semibold">Database flag: </span>
                {med.is_discontinued && 'Discontinued record'}
                {med.is_discontinued && med.review_required && ' · '}
                {med.review_required && (
                  <>
                    Review required
                    {med.review_reasons ? ` (${med.review_reasons.replace(/[,;]+/g, ', ')})` : ''}
                  </>
                )}
              </div>
            )}

            {/* Fuzzy Suggestions for Yellow / Red */}
            {med.alternatives.length > 0 && (
              <div className="border-t border-[#E6EDF1] pt-2.5 text-xs text-[#526476]">
                <span className="font-medium text-[#334659]">Closest catalog names: </span>
                {med.alternatives.map((alt, i) => (
                  <span key={alt.brand_name}>
                    {i > 0 && ', '}
                    <button
                      type="button"
                      onClick={() => onInspectCatalog(alt.brand_name)}
                      className="text-[#0B6E75] underline decoration-[#0B6E75]/30 hover:decoration-[#0B6E75] cursor-pointer"
                    >
                      {alt.brand_name}
                    </button>{' '}
                    <span className="font-mono tabular-nums">({alt.match_score.toFixed(0)}%)</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Quiet Metadata + Actions */}
          <div className="space-y-3 border-t border-[#E6EDF1] pt-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5B6E80]">
              <span>
                Stage:{' '}
                {med.match_stage === 'drugdb'
                  ? 'DrugDB India (primary)'
                  : med.match_stage === 'exact'
                    ? 'Exact brand'
                    : med.match_stage === 'ingredient'
                      ? 'Active ingredient'
                      : med.match_stage === 'fuzzy'
                        ? 'Fuzzy brand'
                        : med.match_stage === 'ai_fallback'
                          ? 'AI fallback'
                          : 'Unmatched'}
              </span>
              {med.normalized_name &&
                med.normalized_name !== med.brand_name_raw.toLowerCase().trim() && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">norm: “{med.normalized_name}”</span>
                  </>
                )}
              {med.manufacturer && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{med.manufacturer}</span>
                </>
              )}
              {med.duration && med.duration !== 'Not specified' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Duration: {med.duration}</span>
                </>
              )}
            </div>

            {/* Collapsible Match Trace Debug Panel */}
            <details className="no-print group rounded-xl border border-[#DCE5EA] bg-[#F8FAFC] text-[11px] text-[#334659]">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-semibold text-[#2A3D4F] hover:text-[#0B6E75]">
                <span>Match Details</span>
                <ChevronDown className="h-3.5 w-3.5 text-[#64748B] transition-transform group-open:rotate-180" />
              </summary>
              <div className="space-y-2 border-t border-[#E6EDF1] px-3 py-2.5">
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  <div>
                    <span className="font-medium text-[#64748B]">Raw OCR name: </span>
                    <span className="font-mono text-[#0F1F2E]">
                      {med.match_trace?.raw_ocr_name ?? med.brand_name_raw}
                    </span>
                  </div>
                  <div>
                    <span className="font-medium text-[#64748B]">Normalized query: </span>
                    <span className="font-mono text-[#0F1F2E]">
                      {med.match_trace?.normalized_query ?? med.normalized_name ?? '—'}
                    </span>
                  </div>
                </div>
                <div>
                  <span className="font-medium text-[#64748B]">Sources checked: </span>
                  <span className="font-mono text-[#0F1F2E]">
                    {(med.match_trace?.sources_checked ?? med.sources_checked ?? ['local_catalog'])
                      .map((s) => DATA_SOURCE_LABELS[s] ?? s)
                      .join(' → ')}
                  </span>
                </div>
                <div>
                  <span className="font-medium text-[#64748B]">Matched source: </span>
                  <span className="font-semibold text-[#0B6E75]">
                    {(() => {
                      const ms = med.match_trace?.matched_source ?? sourceKey;
                      return ms === 'unverified'
                        ? 'Unmatched'
                        : DATA_SOURCE_LABELS[ms as DataSourceKey] ?? ms;
                    })()}
                  </span>
                </div>
                <div>
                  <p className="font-medium text-[#64748B]">
                    {med.match_trace?.matched_source === 'drugdb'
                      ? 'Top 3 closest DrugDB candidates:'
                      : 'Top 3 closest local catalog candidates:'}
                  </p>
                  {(() => {
                    const topCands =
                      med.match_trace?.top_candidates && med.match_trace.top_candidates.length > 0
                        ? med.match_trace.top_candidates.slice(0, 3)
                        : med.alternatives.slice(0, 3).map((a) => ({
                            brand_name: a.brand_name,
                            generic_name: a.generic_name,
                            match_score: a.match_score,
                            matched_on: undefined,
                          }));
                    if (topCands.length === 0) {
                      return <p className="mt-0.5 text-[#64748B]">None found in prefix bucket.</p>;
                    }
                    return (
                      <ol className="mt-1 space-y-1">
                        {topCands.map((cand, ci) => (
                          <li
                            key={`${cand.brand_name}-${ci}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E6EDF1] bg-white px-2.5 py-1"
                          >
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => onInspectCatalog(cand.brand_name)}
                                className="font-medium text-[#0B6E75] underline decoration-[#0B6E75]/30 hover:decoration-[#0B6E75] cursor-pointer"
                              >
                                {cand.brand_name}
                              </button>
                              {cand.generic_name && (
                                <span className="ml-1.5 text-[10px] text-[#64748B]">
                                  {cand.generic_name}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-[10px] font-semibold text-[#0F1F2E] tabular-nums shrink-0">
                              {cand.match_score.toFixed(1)}%
                              {cand.matched_on ? ` · ${cand.matched_on}` : ''}
                            </span>
                          </li>
                        ))}
                      </ol>
                    );
                  })()}
                </div>
              </div>
            </details>

            <div className="no-print flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={isLoadingThis}
                onClick={onListen}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6DCE0] bg-[#F2F8F9] px-3 py-1.5 text-xs font-semibold text-[#0B6E75] transition-colors hover:bg-[#E4F0F2] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isLoadingThis ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isPlayingThis ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
                <span>{isLoadingThis ? '...' : isPlayingThis ? t.report.pause : t.report.listen}</span>
              </button>

              <button
                type="button"
                onClick={() => onInspectCatalog(med.matched_brand_name ?? med.brand_name_raw)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#526476] transition-colors hover:text-[#0B6E75] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{t.report.viewCatalog}</span>
              </button>

              {onCorrect && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftName(med.brand_name_raw);
                    setDraftStrength(med.strength ?? '');
                    setDraftDosageForm(med.dosage_form_raw ?? med.dosage_form ?? '');
                    setDraftDosage(med.dosage === 'Not specified' ? '' : med.dosage);
                    setDraftFreq(med.frequency === 'Not specified' ? '' : med.frequency);
                    setDraftDuration(med.duration === 'Not specified' ? '' : med.duration ?? '');
                    setEditError(null);
                    setEditing((prev) => !prev);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#526476] transition-colors hover:text-[#0B6E75] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>{editing ? 'Cancel' : 'Edit & Confirm'}</span>
                </button>
              )}
            </div>

            {editing && onCorrect && (
              <form
                onSubmit={(e) => void handleSaveEdit(e)}
                className="no-print space-y-2.5 rounded-xl border border-[#C6DCE0] bg-[#F4F9FA] p-3"
              >
                <p className="text-[11px] font-semibold text-[#0F1F2E]">
                  Edit medicine &amp; re-search catalogue (original OCR reading is kept for audit)
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Correct brand or generic name"
                    aria-label="Correct medicine name"
                    className="sm:col-span-2 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draftStrength}
                    onChange={(e) => setDraftStrength(e.target.value)}
                    placeholder="Strength (e.g. 650 mg)"
                    aria-label="Correct strength"
                    className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={draftDosage}
                    onChange={(e) => setDraftDosage(e.target.value)}
                    placeholder="Dosage (e.g. 1 tab)"
                    aria-label="Correct dosage"
                    className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draftFreq}
                    onChange={(e) => setDraftFreq(e.target.value)}
                    placeholder="Frequency (e.g. BD)"
                    aria-label="Correct frequency"
                    className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draftDuration}
                    onChange={(e) => setDraftDuration(e.target.value)}
                    placeholder="Duration (e.g. 5 days)"
                    aria-label="Correct duration"
                    className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draftDosageForm}
                    onChange={(e) => setDraftDosageForm(e.target.value)}
                    placeholder="Dosage form (e.g. Tablet)"
                    aria-label="Correct dosage form"
                    className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                {editError && <p className="text-[11px] text-[#A62626]">{editError}</p>}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#526476] hover:bg-white cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isUpdating}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B6E75] px-3 py-1 text-xs font-semibold text-white hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                  >
                    {isUpdating && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{isUpdating ? 'Checking...' : 'Save & Confirm'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>

        {/* Right Column: Plain-Language Uses & Effects Panel */}
        <div className="border-t border-[#E6EDF1] bg-[#F8FBFC] p-5 lg:col-span-6 lg:border-l lg:border-t-0">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#2A3D4F]">
            <Info className="h-3.5 w-3.5 text-[#0B6E75]" />
            <span>Uses &amp; Effects</span>
          </div>

          {isRed ? (
            <div className="mt-3 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-4 text-xs leading-relaxed text-[#7F1D1D]">
              Verify medicine name with your pharmacist before reading usage info.
            </div>
          ) : !hasAnyPatientInfo ? (
            <p className="mt-3 text-xs leading-relaxed text-[#5B6E80]">
              Usage and side-effect summary is unavailable right now. Please ask your pharmacist about this medicine&apos;s effects.
            </p>
          ) : (
            <div className="mt-3.5 space-y-3.5">
              {hasAbout && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4F6273]">About this medicine</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-[#1F3142]">
                    {med.about_medicine}
                  </p>
                </div>
              )}

              {hasUses && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4F6273]">Commonly used for</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {med.used_for!.map((use) => (
                      <span
                        key={use}
                        className="rounded-md border border-[#C6DCE0] bg-white px-2.5 py-1 text-xs font-medium text-[#0F1F2E]"
                      >
                        {use}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {hasEffect && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4F6273]">Effect</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-[#1F3142]">
                    {med.how_it_works}
                  </p>
                </div>
              )}

              {hasSideEffects && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4F6273]">Possible side effects</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {med.common_side_effects!.map((eff) => (
                      <span
                        key={eff}
                        className="rounded-md bg-[#EAEFF3] px-2 py-0.5 text-[11px] font-medium text-[#3B4F62]"
                      >
                        {eff}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {hasSeekHelp && (
                <details className="group rounded-xl border border-[#ECD4A5] bg-[#FDF9EF] px-3 py-2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-[#8A4F05]">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>When to seek medical help</span>
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
                  </summary>
                  <p className="mt-2 text-xs leading-relaxed text-[#5C431C]">
                    {med.when_to_seek_help}
                  </p>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function AnalysisReport({
  analysis: initialAnalysis,
  imagePreview,
  showImageInPanel = true,
  language,
  onLanguageChange,
  onInspectCatalog,
  onEditInManual,
  onUpdateAnalysis,
  onSetReminders,
  onReset,
}: AnalysisReportProps) {
  const t = getUiStrings(language);
  const [filter, setFilter] = useState<FilterTab>('ALL');
  const [copied, setCopied] = useState(false);
  const [updatingIndex, setUpdatingIndex] = useState<number | null>(null);
  const [evalOpen, setEvalOpen] = useState(false);
  const [audioRequest, setAudioRequest] = useState<ActiveAudioRequest | null>(null);
  const [playbackState, setPlaybackState] = useState<{
    scope: AudioScope;
    medicineIndex?: number;
    playing: boolean;
    loading: boolean;
  }>({ scope: 'full', playing: false, loading: false });

  // Cache translated variants per (analysis_id + language)
  const [translationCache, setTranslationCache] = useState<Record<string, PrescriptionAnalysisResponse>>({});
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  const cacheKey = `${initialAnalysis.analysis_id}|${language}`;
  const analysis =
    (initialAnalysis.active_language === language ? initialAnalysis : null) ??
    translationCache[cacheKey] ??
    initialAnalysis;

  const handleReportLanguageChange = async (nextLang: SupportedLanguageCode) => {
    onLanguageChange(nextLang);
    setTranslateError(null);

    const nextKey = `${initialAnalysis.analysis_id}|${nextLang}`;
    if (
      initialAnalysis.active_language === nextLang ||
      translationCache[nextKey]
    ) {
      return;
    }

    setTranslating(true);
    try {
      const resp = await authFetch('/api/v1/prescriptions/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_language: nextLang,
          analysis: initialAnalysis,
        }),
      });
      const payload = await resp.json();
      if (!resp.ok) {
        throw new Error(payload?.error || 'Translation unavailable right now.');
      }
      setTranslationCache((prev) => ({
        ...prev,
        [nextKey]: payload as PrescriptionAnalysisResponse,
      }));
    } catch (err) {
      setTranslateError(err instanceof Error ? err.message : 'Unable to translate report.');
    } finally {
      setTranslating(false);
    }
  };

  const handleCorrectMedicine = async (
    targetIndex: number,
    nextName: string,
    nextStrength: string,
    nextDosage: string,
    nextFrequency: string,
    nextDuration: string,
    nextDosageForm: string,
  ) => {
    if (!onUpdateAnalysis) return;
    setUpdatingIndex(targetIndex);
    try {
      const updatedList = initialAnalysis.medicines.map((m, idx) => ({
        brand_name_raw: idx === targetIndex ? nextName : m.brand_name_raw,
        strength: idx === targetIndex ? nextStrength || undefined : m.strength,
        dosage_form_raw: idx === targetIndex ? nextDosageForm || undefined : m.dosage_form_raw,
        dosage: idx === targetIndex ? nextDosage : m.dosage,
        frequency: idx === targetIndex ? nextFrequency : m.frequency,
        duration: idx === targetIndex ? nextDuration : (m.duration ?? 'Not specified'),
        // Never overwrite original OCR confidence with a fabricated 1.0 value
        ocr_confidence: m.ocr_confidence,
      }));
      const resp = await authFetch('/api/v1/medicines/check-manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          document_type: initialAnalysis.document_type,
          doctor_notes: initialAnalysis.doctor_notes,
          medicines: updatedList,
        }),
      });
      const payload = await resp.json();
      if (!resp.ok) {
        throw new Error(payload?.error || 'Could not re-check prescription.');
      }
      const nextPayload = payload as PrescriptionAnalysisResponse;
      const merged: PrescriptionAnalysisResponse = {
        ...nextPayload,
        analysis_id: initialAnalysis.analysis_id,
        source_mode: initialAnalysis.source_mode,
        source_filename: initialAnalysis.source_filename,
        detected_language: initialAnalysis.detected_language,
        doctor_notes_original: initialAnalysis.doctor_notes_original,
        preprocessing: initialAnalysis.preprocessing,
        medicines: nextPayload.medicines.map((m, idx) => {
          const prev = initialAnalysis.medicines[idx];
          const isTarget = idx === targetIndex;
          const preservedSnapshot: OriginalOcrSnapshot | undefined =
            prev?.original_ocr_snapshot ??
            (isTarget && prev
              ? {
                  brand_name: prev.brand_name_raw,
                  strength: prev.strength,
                  dosage: prev.dosage,
                  frequency: prev.frequency,
                  duration: prev.duration,
                  dosage_form: prev.dosage_form_raw ?? prev.dosage_form,
                }
              : undefined);
          return {
            ...m,
            matched_region_index: prev?.matched_region_index ?? null,
            strength: isTarget ? nextStrength || prev?.strength : prev?.strength,
            dosage_form_raw: isTarget ? nextDosageForm || prev?.dosage_form_raw : prev?.dosage_form_raw,
            brand_name_original: prev?.brand_name_original,
            // Preserve the original OCR confidence & source separately from user verification
            ocr_confidence: prev ? prev.ocr_confidence : m.ocr_confidence,
            ocr_confidence_source: prev?.ocr_confidence_source ?? m.ocr_confidence_source,
            original_ocr_snapshot: preservedSnapshot,
            user_corrected: isTarget ? true : prev?.user_corrected ?? false,
            audit_corrected_at: isTarget ? new Date().toISOString() : prev?.audit_corrected_at,
            user_confirmed: isTarget ? true : prev?.user_confirmed ?? false,
            user_status: isTarget
              ? 'Verified by user'
              : prev?.user_confirmed
                ? 'Verified by user'
                : m.user_status,
          };
        }),
      };
      setTranslationCache({});
      onUpdateAnalysis(merged);
    } finally {
      setUpdatingIndex(null);
    }
  };

  const handleConfirmMedicine = (targetIndex: number) => {
    if (!onUpdateAnalysis) return;
    const merged: PrescriptionAnalysisResponse = {
      ...initialAnalysis,
      medicines: initialAnalysis.medicines.map((m, idx) =>
        idx === targetIndex
          ? {
              ...m,
              user_confirmed: true,
              user_status: 'Verified by user',
            }
          : m,
      ),
    };
    setTranslationCache({});
    onUpdateAnalysis(merged);
  };

  const handleSelectAlternative = async (targetIndex: number, brandName: string) => {
    const prev = initialAnalysis.medicines[targetIndex];
    if (!prev) return;
    await handleCorrectMedicine(
      targetIndex,
      brandName,
      prev.strength ?? '',
      prev.dosage,
      prev.frequency,
      prev.duration ?? 'Not specified',
      prev.dosage_form_raw ?? prev.dosage_form ?? '',
    );
  };

  const filteredMeds = useMemo(() => {
    const withIndex = analysis.medicines.map((med, originalIndex) => ({ med, originalIndex }));
    if (filter === 'ALL') return withIndex;
    return withIndex.filter((item) => item.med.confidence_level === filter);
  }, [analysis.medicines, filter]);

  const handleCopySummary = async () => {
    const lines = [
      `MedGuard AI Verification Report (${analysis.document_type})`,
      `Date: ${new Date(analysis.created_at).toLocaleString()}`,
      '',
      'Medicines:',
      ...analysis.medicines.map(
        (m, i) =>
          `${i + 1}. ${m.matched_brand_name ?? m.brand_name_raw} [${m.confidence_level} ${m.match_score.toFixed(0)}%] — ${m.dosage} · ${m.frequency}`,
      ),
    ];
    if (analysis.safety_warnings.length > 0) {
      lines.push('', 'Safety Warnings:');
      for (const w of analysis.safety_warnings) {
        lines.push(`- [${w.severity}] ${w.title}: ${w.description}`);
      }
    }
    if (analysis.doctor_notes) {
      lines.push('', `Doctor notes: ${analysis.doctor_notes}`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const totalCount = Math.max(1, analysis.summary.total);
  const greenPct = (analysis.summary.green_count / totalCount) * 100;
  const yellowPct = (analysis.summary.yellow_count / totalCount) * 100;
  const redPct = (analysis.summary.red_count / totalCount) * 100;

  const allUserConfirmed =
    analysis.medicines.length > 0 && analysis.medicines.every((m) => Boolean(m.user_confirmed));
  const ocrConfidenceValues = analysis.medicines.map((m) =>
    typeof m.ocr_confidence === 'number' && Number.isFinite(m.ocr_confidence)
      ? m.ocr_confidence
      : null,
  );
  const allOcrAboveFiftyPercent =
    ocrConfidenceValues.length > 0 &&
    ocrConfidenceValues.every((v) => v !== null && v > 0.5);
  const showHandwritingWorkspace =
    (analysis.source_mode === 'image_ocr' || Boolean(imagePreview)) && !allOcrAboveFiftyPercent;
  const hasHighWarn = analysis.summary.high_warning_count > 0;
  const hasAnyWarn = analysis.safety_warnings.length > 0;
  const needsConfirm =
    analysis.summary.yellow_count > 0 || analysis.summary.red_count > 0 || !allUserConfirmed;
  const isReliablyChecked = (m: VerifiedMedicine) =>
    m.confidence_level !== 'RED' &&
    m.verification_source !== 'ai_fallback' &&
    Boolean(m.matched_brand_name) &&
    m.active_ingredients.length > 0;
  const checkedMeds =
    analysis.safety_coverage?.checked_medicines ??
    analysis.medicines
      .filter(isReliablyChecked)
      .map((m) => m.matched_brand_name as string);
  const uncheckedMeds =
    analysis.safety_coverage?.unchecked_medicines ??
    analysis.medicines
      .filter((m) => !isReliablyChecked(m))
      .map((m) => m.brand_name_raw);

  return (
    <div className="space-y-6 animate-fade-up">
      {/* Report Header & Actions */}
      <div className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-xl font-bold tracking-tight text-[#0F1F2E] sm:text-2xl">
              {t.report.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4F6273]">
              <span>{analysis.document_type}</span>
              {analysis.detected_language && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t.report.detectedPrefix}: {analysis.detected_language}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {new Date(analysis.created_at).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {(analysis.processing_ms / 1000).toFixed(2)} s
              </span>
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
            {onSetReminders && (
              <button
                type="button"
                onClick={() => onSetReminders(analysis)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#0B6E75] bg-[#EBF4F5] px-3 py-1.5 text-xs font-semibold text-[#08585E] hover:bg-[#DCEEEF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Bell className="h-3.5 w-3.5" />
                <span>{t.report.setReminders}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onEditInManual(analysis.medicines, analysis.doctor_notes)}
              className="min-h-[36px] rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-medium text-[#0F1F2E] hover:bg-[#F3F6F8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t.report.editRecheck}
            </button>
            <button
              type="button"
              onClick={handleCopySummary}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-medium text-[#0F1F2E] hover:bg-[#F3F6F8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#0E6F4E]" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              <span>{copied ? t.report.copied : t.report.copy}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-medium text-[#0F1F2E] hover:bg-[#F3F6F8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>{t.report.print}</span>
            </button>
            {onReset && (
              <button
                type="button"
                onClick={onReset}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#4F6273] hover:bg-[#F2F6F8] hover:text-[#0F1F2E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t.report.newScan}</span>
              </button>
            )}
          </div>
        </div>

        {/* Data Sources Checked Indicator */}
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#4F6273]">
          <span className="font-semibold text-[#2A3D4F]">Data sources checked:</span>
          {(analysis.data_sources_checked && analysis.data_sources_checked.length > 0
            ? analysis.data_sources_checked
            : (['drugdb', 'local_catalog', 'ai_fallback'] as DataSourceKey[])
          ).map((src, idx) => (
            <span key={src} className="inline-flex items-center gap-1.5">
              {idx > 0 && (
                <span className="text-[#94A3B8]" aria-hidden="true">
                  →
                </span>
              )}
              <span className="font-medium text-[#0B6E75]">{DATA_SOURCE_LABELS[src]}</span>
            </span>
          ))}
        </div>

        {/* Plain-Language Verdict Strip */}
        <div
          className={`mt-4 flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
            hasHighWarn
              ? 'border-[#EBC4C4] bg-[#FDF3F3] text-[#8F1D1D]'
              : hasAnyWarn || needsConfirm
                ? 'border-[#ECD4A5] bg-[#FDF8EE] text-[#8A4F05]'
                : 'border-[#BFE3D5] bg-[#F2FAF6] text-[#0E6F4E]'
          }`}
        >
          {hasHighWarn ? (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          ) : hasAnyWarn || needsConfirm ? (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldCheck className="h-4 w-4 shrink-0" />
          )}
          <span>
            {hasHighWarn
              ? `Action needed: ${analysis.summary.high_warning_count} high-severity safety warning${analysis.summary.high_warning_count > 1 ? 's' : ''} detected. Consult your pharmacist or doctor.`
              : hasAnyWarn
                ? `Caution: ${analysis.safety_warnings.length} moderate safety warning${analysis.safety_warnings.length > 1 ? 's' : ''} to review with your pharmacist.`
                : uncheckedMeds.length > 0
                  ? `${uncheckedMeds.length} medicine${uncheckedMeds.length > 1 ? 's' : ''} could not be identified confidently and ${uncheckedMeds.length > 1 ? 'were' : 'was'} excluded from interaction checks.`
                  : !allUserConfirmed
                    ? 'No interactions flagged among matched entries — please confirm each medicine manually before relying on this report.'
                    : 'All medicines confirmed by you with no interactions flagged by our rule set. Absence of a detected interaction does not guarantee safety.'}
          </span>
        </div>

        {translating && (
          <div className="mt-3 flex items-center gap-2 text-xs text-[#0B6E75]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t.report.translating}</span>
          </div>
        )}
        {translateError && (
          <p className="mt-3 text-xs text-[#A62626]">{translateError}</p>
        )}

        {/* Summary Metrics Strip */}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-[#E4EBEF] pt-5 sm:grid-cols-5">
          <div className="rounded-xl bg-[#F6F9FB] px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-[#4F6273]">{t.report.extracted}</p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[#0F1F2E] tabular-nums">
              {analysis.summary.total}
            </p>
          </div>
          <div className="rounded-xl bg-[#F1FAF5] px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-[#0E6F4E]">{t.report.verified}</p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[#0E6F4E] tabular-nums">
              {analysis.summary.green_count}
            </p>
          </div>
          <div className="rounded-xl bg-[#FDF8EC] px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-[#9A5A06]">{t.report.confirm}</p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[#9A5A06] tabular-nums">
              {analysis.summary.yellow_count}
            </p>
          </div>
          <div className="rounded-xl bg-[#FDF3F3] px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-[#A62626]">{t.report.unverified}</p>
            <p className="mt-0.5 font-mono text-2xl font-bold text-[#A62626] tabular-nums">
              {analysis.summary.red_count}
            </p>
          </div>
          <div className="col-span-2 rounded-xl bg-[#F6F9FB] px-3.5 py-2.5 sm:col-span-1">
            <p className="text-[11px] font-medium text-[#4F6273]">{t.report.safetyFlags}</p>
            <p
              className={`mt-0.5 font-mono text-2xl font-bold tabular-nums ${
                analysis.summary.high_warning_count > 0
                  ? 'text-[#A62626]'
                  : analysis.summary.moderate_warning_count > 0
                    ? 'text-[#9A5A06]'
                    : 'text-[#0E6F4E]'
              }`}
            >
              {analysis.safety_warnings.length}
            </p>
          </div>
        </div>

        {/* Proportional Confidence Distribution Bar */}
        {analysis.summary.total > 0 && (
          <div className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-[#EAEFF3]" aria-hidden="true">
            {greenPct > 0 && (
              <div className="h-full bg-[#13855E]" style={{ width: `${greenPct}%` }} />
            )}
            {yellowPct > 0 && (
              <div className="h-full bg-[#D99116]" style={{ width: `${yellowPct}%` }} />
            )}
            {redPct > 0 && (
              <div className="h-full bg-[#C83737]" style={{ width: `${redPct}%` }} />
            )}
          </div>
        )}

        {/* Doctor Notes */}
        {analysis.doctor_notes && (
          <div className="mt-4 space-y-1 border-t border-[#E4EBEF] pt-3.5 text-sm text-[#334659]">
            <p>
              <span className="font-semibold text-[#0F1F2E]">{t.report.doctorNotes}: </span>
              {analysis.doctor_notes}
            </p>
            {analysis.doctor_notes_original && (
              <p className="text-xs text-[#64748B]">
                Original script: {analysis.doctor_notes_original}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Elder-Friendly Voice Guide */}
      <AudioGuideBar
        analysis={analysis}
        language={language}
        onLanguageChange={(next) => void handleReportLanguageChange(next)}
        externalRequest={audioRequest}
        onPlaybackChange={setPlaybackState}
      />

      {/* Prescription Verification Workspace (hidden automatically when OCR confidence exceeds 50% for all medicines) */}
      {showHandwritingWorkspace && (
        <PrescriptionVerificationPanel
          analysis={analysis}
          imagePreview={imagePreview}
          showFullImage={showImageInPanel}
          onConfirmMedicine={handleConfirmMedicine}
          onSelectAlternative={handleSelectAlternative}
          onCorrectMedicine={handleCorrectMedicine}
          updatingIndex={updatingIndex}
          onOpenEvaluation={() => setEvalOpen(true)}
        />
      )}

      {/* Safety Warnings */}
      <section aria-labelledby="safety-checks-heading" className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id="safety-checks-heading" className="font-display text-base font-semibold text-[#0F1F2E]">
            {t.report.safetySection}
          </h3>
          <span className="text-xs text-[#526476]">
            {analysis.safety_warnings.length === 0
              ? 'No conflicts detected'
              : `${analysis.safety_warnings.length} flagged`}
          </span>
        </div>

        {/* Safety Coverage Summary */}
        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[#DCE5EA] bg-[#F8FBFC] p-3.5 text-xs sm:grid-cols-2">
          <div>
            <p className="font-semibold text-[#0E6F4E]">
              Checked for duplicate ingredients &amp; interactions ({checkedMeds.length})
            </p>
            <p className="mt-1 text-[#334659]">
              {checkedMeds.length > 0 ? checkedMeds.join(', ') : 'None yet'}
            </p>
          </div>
          <div>
            <p className={`font-semibold ${uncheckedMeds.length > 0 ? 'text-[#991B1B]' : 'text-[#526476]'}`}>
              Could not be identified / not checked ({uncheckedMeds.length})
            </p>
            <p className="mt-1 text-[#334659]">
              {uncheckedMeds.length > 0
                ? `${uncheckedMeds.join(', ')} — verify manually with a pharmacist.`
                : 'None excluded'}
            </p>
          </div>
        </div>

        {analysis.safety_warnings.length > 0 ? (
          <div className="space-y-3">
            {analysis.safety_warnings.map((w) => (
              <WarningItem key={w.id} warning={w} />
            ))}
          </div>
        ) : (
          <div className="flex items-start gap-3 rounded-lg border border-[#BFE3D5] bg-[#F2FAF6] p-4">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#0E6F4E]" />
            <div className="text-sm text-[#1F4A3A]">
              <p className="font-semibold text-[#0E6F4E]">{t.report.noWarnings}</p>
              <p className="mt-0.5 text-xs text-[#2D4A3F]">
                {t.report.noWarningsHint} Absence of a detected interaction does not guarantee safety.
              </p>
            </div>
          </div>
        )}
        <p className="text-[11px] text-[#526476]">
          Note: Rules cover selected established clinical interactions, cautions, and research associations only. Absence of a detected interaction does not guarantee safety; never start, stop, or change medicines based on this tool.
        </p>
      </section>

      {/* Extracted Medicines + Interactive Filter */}
      <section aria-labelledby="medicines-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="medicines-heading" className="font-display text-base font-semibold text-[#0F1F2E]">
            {t.report.medicinesSection}
          </h3>

          {/* Interactive segmented filter control */}
          <div className="no-print flex items-center gap-1 rounded-lg bg-[#E9EEF2] p-1">
            {(
              [
                ['ALL', `All (${analysis.summary.total})`],
                ['GREEN', `Exact match (${analysis.summary.green_count})`],
                ['YELLOW', `Needs confirm (${analysis.summary.yellow_count})`],
                ['RED', `Not identified (${analysis.summary.red_count})`],
              ] as Array<[FilterTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  filter === key
                    ? 'bg-white text-[#0F1F2E] shadow-xs'
                    : 'text-[#526476] hover:text-[#0F1F2E]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredMeds.length === 0 ? (
          <div className="rounded-lg border border-[#E2E7EB] bg-white p-8 text-center text-sm text-[#526476]">
            {analysis.medicines.length === 0
              ? 'No medicine entries were detected in this image. Try uploading a sharper, well-lit photo of the prescription.'
              : 'No medicines match the selected confidence filter.'}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredMeds.map(({ med, originalIndex }) => {
              const medLabel = med.matched_brand_name ?? med.brand_name_raw;
              const isThisActive =
                playbackState.scope === 'medicine' && playbackState.medicineIndex === originalIndex;
              return (
                <MedicineCard
                  key={`${med.brand_name_raw}-${originalIndex}`}
                  med={med}
                  index={originalIndex}
                  t={t}
                  onInspectCatalog={onInspectCatalog}
                  isUpdating={updatingIndex === originalIndex}
                  onCorrect={
                    onUpdateAnalysis
                      ? (nextName, nextStrength, nextDosage, nextFreq, nextDuration, nextDosageForm) =>
                          handleCorrectMedicine(
                            originalIndex,
                            nextName,
                            nextStrength,
                            nextDosage,
                            nextFreq,
                            nextDuration,
                            nextDosageForm,
                          )
                      : undefined
                  }
                  isPlayingThis={isThisActive && playbackState.playing}
                  isLoadingThis={isThisActive && playbackState.loading}
                  onListen={() =>
                    setAudioRequest({
                      scope: 'medicine',
                      medicineIndex: originalIndex,
                      label: `Medicine ${originalIndex + 1}: ${medLabel}`,
                      triggerId: Date.now(),
                    })
                  }
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Medical Disclaimer */}
      <p className="border-t border-[#E2E7EB] pt-4 text-xs leading-relaxed text-[#526476]">
        {analysis.disclaimer}
      </p>

      {/* Recognition Evaluation Drawer (CER / WER / Medicine-Name & Dosage Accuracy) */}
      <EvaluationDrawer
        open={evalOpen}
        onClose={() => setEvalOpen(false)}
        analysis={analysis}
      />
    </div>
  );
}
