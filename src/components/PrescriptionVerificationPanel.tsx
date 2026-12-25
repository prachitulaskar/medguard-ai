import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  Layers,
  ShieldAlert,
  Pencil,
  Check,
  Loader2,
} from 'lucide-react';
import type {
  MedicineUserStatus,
  PrescriptionAnalysisResponse,
  UncertainFieldName,
  VerifiedMedicine,
} from '../types';

interface PrescriptionVerificationPanelProps {
  analysis: PrescriptionAnalysisResponse;
  imagePreview?: string | null;
  showFullImage?: boolean;
  onConfirmMedicine: (index: number) => void;
  onSelectAlternative: (index: number, brandName: string) => Promise<void>;
  onCorrectMedicine: (
    index: number,
    nextName: string,
    nextStrength: string,
    nextDosage: string,
    nextFrequency: string,
    nextDuration: string,
    nextDosageForm: string,
  ) => Promise<void>;
  updatingIndex: number | null;
  onOpenEvaluation: () => void;
}

const USER_STATUS_STYLES: Record<MedicineUserStatus, string> = {
  'Verified by user': 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]',
  'Needs confirmation': 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
  'Uncertain OCR': 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F]',
  'Catalogue match suggested': 'border-[#C6DCE0] bg-[#EBF4F5] text-[#08585E]',
  'Medicine not identified': 'border-[#E5B8B8] bg-[#FAE8E8] text-[#991B1B]',
  'Strength mismatch': 'border-[#E5B8B8] bg-[#FAE8E8] text-[#991B1B]',
  'Dosage information missing': 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]',
};

function formatOcrSource(source?: VerifiedMedicine['ocr_confidence_source']): string {
  if (source === 'trocr') return 'TrOCR';
  if (source === 'vision_estimate') return 'Vision est.';
  return 'unavailable';
}

const FIELD_LABELS: Record<UncertainFieldName, string> = {
  brand_name: 'medicine name',
  strength: 'strength',
  dosage: 'dosage',
  frequency: 'frequency',
  duration: 'duration',
};

export function PrescriptionVerificationPanel({
  analysis,
  imagePreview,
  showFullImage = true,
  onConfirmMedicine,
  onSelectAlternative,
  onCorrectMedicine,
  updatingIndex,
  onOpenEvaluation,
}: PrescriptionVerificationPanelProps) {
  const [viewMode, setViewMode] = useState<'original' | 'preprocessed' | 'overlay'>('original');
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftStrength, setDraftStrength] = useState('');
  const [draftDosageForm, setDraftDosageForm] = useState('');
  const [draftDosage, setDraftDosage] = useState('');
  const [draftFreq, setDraftFreq] = useState('');
  const [draftDuration, setDraftDuration] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  const prep = analysis.preprocessing;
  const hasPreprocessedImg = Boolean(prep?.preprocessed_preview_data_url);
  const hasOverlayImg = Boolean(prep?.overlay_preview_data_url);
  const croppedLines = prep?.lines ?? [];
  const prepWarnings = prep?.warnings ?? [];

  const confirmedCount = analysis.medicines.filter((m) => m.user_confirmed).length;
  const totalCount = analysis.medicines.length;
  const unconfirmedCount = Math.max(0, totalCount - confirmedCount);

  const startEdit = (idx: number, med: VerifiedMedicine) => {
    setEditingIdx(idx);
    setDraftName(med.brand_name_raw);
    setDraftStrength(med.strength ?? '');
    setDraftDosageForm(med.dosage_form_raw ?? med.dosage_form ?? '');
    setDraftDosage(med.dosage === 'Not specified' ? '' : med.dosage);
    setDraftFreq(med.frequency === 'Not specified' ? '' : med.frequency);
    setDraftDuration(med.duration === 'Not specified' ? '' : med.duration ?? '');
    setEditError(null);
  };

  const submitEdit = async (e: React.FormEvent, idx: number) => {
    e.preventDefault();
    if (!draftName.trim()) {
      setEditError('Medicine name cannot be blank.');
      return;
    }
    setEditError(null);
    try {
      await onCorrectMedicine(
        idx,
        draftName.trim(),
        draftStrength.trim(),
        draftDosage.trim() || 'Not specified',
        draftFreq.trim() || 'Not specified',
        draftDuration.trim() || 'Not specified',
        draftDosageForm.trim(),
      );
      setEditingIdx(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to re-check medicine.');
    }
  };

  const activeImageSrc =
    viewMode === 'overlay' && hasOverlayImg
      ? prep!.overlay_preview_data_url!
      : viewMode === 'preprocessed' && hasPreprocessedImg
        ? prep!.preprocessed_preview_data_url!
        : imagePreview ?? null;

  const doesTrocrMatchName = (trocrText: string, medName: string): boolean => {
    const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const t = clean(trocrText);
    const firstWord = clean((medName || '').split(/\s+/)[0] || '');
    return firstWord.length >= 3 && t.includes(firstWord);
  };

  return (
    <section
      aria-labelledby="rx-verification-heading"
      className="surface-card overflow-hidden rounded-2xl border border-[#DCE5EA]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E4EBEF] bg-[#F7FAFC] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E4F2F4] text-[#0B6E75]">
            <Eye className="h-4 w-4" />
          </div>
          <div>
            <h3
              id="rx-verification-heading"
              className="font-display text-sm font-bold text-[#0F1F2E]"
            >
              Handwriting Verification Workspace
            </h3>
            <p className="text-xs text-[#526476]">
              Pipeline:{' '}
              <span className="font-medium text-[#0B6E75]">
                {prep?.pipeline_used === 'opencv_trocr'
                  ? `OpenCV + TrOCR (${prep.trocr_device || 'cpu'}) → Gemini Vision`
                  : prep?.pipeline_used === 'opencv_only'
                    ? 'OpenCV Preprocessing → Gemini Vision'
                    : 'Gemini Vision (start Python OCR service for OpenCV + TrOCR)'}
              </span>
              {prep?.skew_angle_deg ? ` · Deskew ${prep.skew_angle_deg}°` : ''}
              {croppedLines.length > 0 ? ` · ${croppedLines.length} lines cropped` : ''}
              {analysis.ocr_model_used ? ` · Model: ${analysis.ocr_model_used}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold ${
              unconfirmedCount === 0 && totalCount > 0
                ? 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]'
                : 'border-[#E6CE9D] bg-[#FBF2DF] text-[#854D0E]'
            }`}
          >
            {confirmedCount}/{totalCount} user-confirmed
          </span>
          <button
            type="button"
            onClick={onOpenEvaluation}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#C6DCE0] bg-white px-3 py-1 text-xs font-semibold text-[#0B6E75] transition-colors hover:bg-[#F2F8F9] cursor-pointer"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>CER / WER Eval</span>
          </button>
        </div>
      </div>

      {/* Explicit Safety Banner: OCR Confidence != Medical Proof */}
      <div className="flex items-start gap-2.5 border-b border-[#ECD4A5] bg-[#FDF8EE] px-5 py-2.5 text-xs text-[#6B4206]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
        <p className="leading-relaxed">
          <strong>Verify before relying on this scan:</strong> OCR confidence is only a technical
          estimate—not proof of medical correctness. Unverified fields never appear as confirmed.
          Always confirm medicines, strengths, and doses with a licensed pharmacist or doctor.
        </p>
      </div>

      {/* Body Grid: Optional Full Image (when not already in Analyze left sidebar) | Line-by-Line Verification */}
      {!showFullImage && (prepWarnings.length > 0 || prep?.trocr_error) && (
        <div className="space-y-1 border-b border-[#E4EBEF] bg-[#F7FAFC] px-5 py-2.5 text-[11px] text-[#475569]">
          {prepWarnings.map((w, i) => (
            <p key={i}>• {w}</p>
          ))}
          {prep?.trocr_error && (
            <p className="text-[#78450A]">TrOCR note: {prep.trocr_error}</p>
          )}
        </div>
      )}

      <div className={showFullImage ? 'grid grid-cols-1 gap-0 lg:grid-cols-12' : 'block'}>
        {showFullImage && (
          <div className="border-b border-[#E4EBEF] bg-[#FBFDFE] p-4 lg:col-span-5 lg:border-b-0 lg:border-r">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2A3D4F]">
                <ImageIcon className="h-3.5 w-3.5 text-[#0B6E75]" />
                <span>Prescription image</span>
              </span>
              {(hasPreprocessedImg || hasOverlayImg) && (
                <div className="flex items-center gap-1 rounded-md bg-[#E9EEF2] p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('original')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                      viewMode === 'original'
                        ? 'bg-white text-[#0F1F2E] shadow-xs'
                        : 'text-[#526476]'
                    }`}
                  >
                    Original
                  </button>
                  {hasPreprocessedImg && (
                    <button
                      type="button"
                      onClick={() => setViewMode('preprocessed')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                        viewMode === 'preprocessed'
                          ? 'bg-white text-[#0F1F2E] shadow-xs'
                          : 'text-[#526476]'
                      }`}
                    >
                      OpenCV
                    </button>
                  )}
                  {hasOverlayImg && (
                    <button
                      type="button"
                      onClick={() => setViewMode('overlay')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                        viewMode === 'overlay'
                          ? 'bg-white text-[#0F1F2E] shadow-xs'
                          : 'text-[#526476]'
                      }`}
                    >
                      Line Boxes
                    </button>
                  )}
                </div>
              )}
            </div>

            {activeImageSrc ? (
              <div className="overflow-hidden rounded-xl border border-[#DCE5EA] bg-white">
                <img
                  src={activeImageSrc}
                  alt={
                    viewMode === 'overlay'
                      ? 'Detected handwritten line bounding boxes'
                      : viewMode === 'preprocessed'
                        ? 'OpenCV preprocessed prescription'
                        : 'Original uploaded prescription'
                  }
                  className="max-h-[420px] w-full object-contain"
                />
              </div>
            ) : (
              <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-dashed border-[#CED8DF] bg-white p-4 text-center text-xs text-[#64748B]">
                <ImageIcon className="mb-2 h-6 w-6 text-[#94A3B8]" />
                <p>Original image preview is not stored for this history entry.</p>
              </div>
            )}

            {prepWarnings.length > 0 && (
              <div className="mt-2.5 space-y-1 rounded-lg border border-[#DCE5EA] bg-[#F7FAFC] px-2.5 py-2 text-[11px] text-[#475569]">
                {prepWarnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            {prep?.trocr_error && (
              <p className="mt-2.5 rounded-lg border border-[#ECD4A5] bg-[#FDF9EF] px-2.5 py-2 text-[11px] text-[#78450A]">
                TrOCR note: {prep.trocr_error}
              </p>
            )}
          </div>
        )}

        {/* Line-by-Line Cropped Handwriting & Extracted Verification */}
        <div className={`divide-y divide-[#E9EEF2] ${showFullImage ? 'lg:col-span-7' : 'w-full'}`}>
          {analysis.medicines.map((med, idx) => {
            const matchedLine =
              typeof med.matched_region_index === 'number'
                ? croppedLines.find((l) => l.line_id === med.matched_region_index)
                : croppedLines[idx];

            const uncertain = med.uncertain_fields ?? [];
            const checks = med.verification_checks;
            const hasOcrConf =
              typeof med.ocr_confidence === 'number' && Number.isFinite(med.ocr_confidence);
            const nameUncertain =
              uncertain.includes('brand_name') ||
              (hasOcrConf && (med.ocr_confidence as number) < 0.7) ||
              med.confidence_level === 'RED';
            const strengthUncertain =
              uncertain.includes('strength') ||
              checks?.strength_match === 'mismatch' ||
              checks?.release_suffix_match === 'mismatch';
            const doseUncertain =
              uncertain.includes('dosage') ||
              med.dosage === 'Not specified' ||
              checks?.dosage_form_match === 'mismatch';
            const isConfirmed = Boolean(med.user_confirmed);
            const isEditing = editingIdx === idx;
            const isFuzzySuggestion = med.match_stage === 'fuzzy';
            const trocrDisagrees = Boolean(
              matchedLine?.trocr_text &&
                !doesTrocrMatchName(matchedLine.trocr_text, med.brand_name_raw),
            );
            const userStatus: MedicineUserStatus =
              isConfirmed
                ? 'Verified by user'
                : med.user_status ??
                  (med.confidence_level === 'RED'
                    ? 'Medicine not identified'
                    : strengthUncertain &&
                        (checks?.strength_match === 'mismatch' ||
                          checks?.release_suffix_match === 'mismatch')
                      ? 'Strength mismatch'
                      : nameUncertain || trocrDisagrees
                        ? 'Uncertain OCR'
                        : med.dosage === 'Not specified'
                          ? 'Dosage information missing'
                          : med.match_stage === 'exact'
                            ? 'Needs confirmation'
                            : 'Catalogue match suggested');
            const cropNeedsHighlight =
              !isConfirmed &&
              (nameUncertain ||
                trocrDisagrees ||
                userStatus === 'Uncertain OCR' ||
                userStatus === 'Needs confirmation' ||
                userStatus === 'Medicine not identified' ||
                userStatus === 'Strength mismatch');

            return (
              <div
                key={`verify-${med.brand_name_raw}-${idx}`}
                className={`p-4 transition-colors ${
                  isConfirmed
                    ? 'bg-[#F6FBF8]'
                    : med.confidence_level === 'RED'
                      ? 'bg-[#FDF4F4]'
                      : nameUncertain || strengthUncertain || doseUncertain || trocrDisagrees
                        ? 'bg-[#FFFBF2]'
                        : 'bg-white'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#526476] tabular-nums">
                        #{idx + 1}
                      </span>
                      <span
                        className={`rounded border px-2 py-0.5 text-sm font-bold ${
                          nameUncertain && !isConfirmed
                            ? 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F]'
                            : 'border-transparent bg-transparent px-0 text-[#0F1F2E]'
                        }`}
                      >
                        {med.brand_name_raw}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${USER_STATUS_STYLES[userStatus]}`}
                      >
                        {userStatus === 'Verified by user' && <CheckCircle2 className="h-3 w-3" />}
                        {userStatus}
                      </span>
                      {med.variant_suffix_warning && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#E6CE9D] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#78350F]">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          {med.variant_suffix_warning}
                        </span>
                      )}
                    </div>

                    {/* Separate OCR confidence vs. Catalogue match confidence */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#4F6273]">
                      <span>
                        OCR confidence:{' '}
                        {hasOcrConf ? (
                          <strong className="font-mono text-[#0F1F2E] tabular-nums">
                            {((med.ocr_confidence as number) * 100).toFixed(0)}%{' '}
                            <span className="font-sans font-normal text-[#64748B]">
                              ({formatOcrSource(med.ocr_confidence_source)})
                            </span>
                          </strong>
                        ) : (
                          <strong className="font-medium text-[#64748B]">
                            Confidence unavailable
                          </strong>
                        )}
                      </span>
                      <span aria-hidden="true" className="text-[#CBD5E1]">
                        |
                      </span>
                      <span>
                        Catalogue match:{' '}
                        {med.matched_brand_name ? (
                          <strong className="font-mono text-[#0B6E75] tabular-nums">
                            {med.match_score.toFixed(0)}%{' '}
                            <span className="font-sans font-normal text-[#526476]">
                              → {med.matched_brand_name} ({med.match_stage})
                            </span>
                          </strong>
                        ) : (
                          <strong className="font-medium text-[#A62626]">
                            No confident match
                          </strong>
                        )}
                      </span>
                    </div>

                    {/* Explicit RED identity message */}
                    {med.confidence_level === 'RED' && (
                      <p className="rounded-lg border border-[#EBC4C4] bg-[#FDF3F3] px-2.5 py-1.5 text-xs font-semibold text-[#991B1B]">
                        Medicine could not be identified confidently
                      </p>
                    )}

                    {/* Original OCR vs Corrected audit trail */}
                    {med.user_corrected && med.original_ocr_snapshot && (
                      <div className="rounded-lg border border-[#C6DCE0] bg-[#F2F8F9] px-2.5 py-1.5 text-[11px] text-[#2A3D4F]">
                        <span className="font-semibold text-[#0B6E75]">Audit trail · </span>
                        Original OCR: “{med.original_ocr_snapshot.brand_name}”
                        {med.original_ocr_snapshot.strength
                          ? ` · ${med.original_ocr_snapshot.strength}`
                          : ''}
                        {med.original_ocr_snapshot.dosage_form
                          ? ` · ${med.original_ocr_snapshot.dosage_form}`
                          : ''}
                        {` · ${med.original_ocr_snapshot.dosage} · ${med.original_ocr_snapshot.frequency}`}
                        {med.original_ocr_snapshot.duration
                          ? ` · ${med.original_ocr_snapshot.duration}`
                          : ''}
                        {med.audit_corrected_at && (
                          <span className="text-[#526476]">
                            {' '}
                            (edited {new Date(med.audit_corrected_at).toLocaleTimeString()})
                          </span>
                        )}
                      </div>
                    )}

                    {/* Cropped handwriting image beside extracted text */}
                    {matchedLine && (
                      <div
                        className={`space-y-1.5 rounded-xl border p-2.5 ${
                          cropNeedsHighlight
                            ? med.confidence_level === 'RED'
                              ? 'border-2 border-[#D9534F] bg-[#FFF5F5]'
                              : 'border-2 border-[#D99116] bg-[#FFFBEB]'
                            : 'border-[#DCE5EA] bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#526476]">
                          <span className="font-semibold text-[#2A3D4F]">
                            Cropped line #{matchedLine.line_id}
                            {cropNeedsHighlight && (
                              <span className="ml-1.5 font-normal text-[#9A5A06]">
                                — review ink carefully
                              </span>
                            )}
                          </span>
                          {matchedLine.trocr_text && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[#0B6E75]">
                                TrOCR: “{matchedLine.trocr_text}” (est.{' '}
                                {(matchedLine.trocr_confidence * 100).toFixed(0)}%)
                              </span>
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                  doesTrocrMatchName(matchedLine.trocr_text, med.brand_name_raw)
                                    ? 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]'
                                    : 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F]'
                                }`}
                              >
                                {doesTrocrMatchName(matchedLine.trocr_text, med.brand_name_raw)
                                  ? 'Agrees with name'
                                  : 'OCR disagrees — Needs confirmation'}
                              </span>
                              {matchedLine.truncated && (
                                <span className="rounded border border-[#F2C6C6] bg-[#FDF3F3] px-1.5 py-0.5 text-[10px] font-semibold text-[#A62626]">
                                  Truncated
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <img
                          src={matchedLine.original_crop_data_url}
                          alt={`Cropped handwritten line ${matchedLine.line_id}`}
                          className="max-h-16 w-auto rounded border border-[#E9EEF2] object-contain bg-white"
                        />
                      </div>
                    )}

                    {/* Strength / Dosage Form / Dosage / Frequency / Duration */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {med.strength && (
                        <span
                          className={`rounded border px-2 py-0.5 ${
                            strengthUncertain
                              ? 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F] font-semibold'
                              : 'border-transparent bg-[#F1F5F9] text-[#334155]'
                          }`}
                        >
                          Strength: <strong className="font-mono">{med.strength}</strong>
                        </span>
                      )}
                      {(med.dosage_form_raw || med.dosage_form) && (
                        <span
                          className={`rounded border px-2 py-0.5 ${
                            checks?.dosage_form_match === 'mismatch'
                              ? 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F] font-semibold'
                              : 'border-transparent bg-[#F1F5F9] text-[#334155]'
                          }`}
                        >
                          Form: <strong>{med.dosage_form_raw || med.dosage_form}</strong>
                        </span>
                      )}
                      <span
                        className={`rounded border px-2 py-0.5 ${
                          doseUncertain
                            ? 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F] font-semibold'
                            : 'border-transparent bg-[#F1F5F9] text-[#334155]'
                        }`}
                      >
                        Dosage: <strong className="font-mono">{med.dosage}</strong>
                      </span>
                      <span
                        className={`rounded border px-2 py-0.5 ${
                          uncertain.includes('frequency') || med.frequency === 'Not specified'
                            ? 'border-[#E6CE9D] bg-[#FEF3C7] text-[#78350F] font-semibold'
                            : 'border-transparent bg-[#F1F5F9] text-[#334155]'
                        }`}
                      >
                        Frequency: <strong>{med.frequency}</strong>
                      </span>
                      <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#334155]">
                        Duration: <strong>{med.duration || 'Not specified'}</strong>
                      </span>
                    </div>

                    {/* Explicit Strength / Form / Release Suffix verification badges */}
                    {checks && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {(
                          [
                            ['Strength', checks.strength_match],
                            ['Form', checks.dosage_form_match],
                            ['Release suffix', checks.release_suffix_match],
                          ] as const
                        )
                          .filter(([, status]) => status !== 'unknown')
                          .map(([label, status]) => (
                            <span
                              key={label}
                              className={`rounded border px-2 py-0.5 font-medium ${
                                status === 'match'
                                  ? 'border-[#B8DEC9] bg-[#E8F6EE] text-[#0E6F4E]'
                                  : 'border-[#F2C6C6] bg-[#FDF3F3] text-[#A62626]'
                              }`}
                            >
                              {label}: {status === 'match' ? 'Match' : 'Mismatch — verify'}
                            </span>
                          ))}
                      </div>
                    )}

                    {/* Uncertain fields highlight */}
                    {uncertain.length > 0 && (
                      <p className="flex items-center gap-1.5 text-[11px] font-medium text-[#9A5A06]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Unclear field(s) — verify carefully:{' '}
                          {uncertain.map((f) => FIELD_LABELS[f]).join(', ')}
                        </span>
                      </p>
                    )}

                    {/* Fuzzy / Multiple alternatives (never auto-selected as confirmed) */}
                    {(isFuzzySuggestion || med.alternatives.length > 0) &&
                      med.alternatives.length > 0 && (
                        <div className="rounded-lg border border-[#E6CE9D] bg-[#FDF9EF] px-2.5 py-2 text-[11px] text-[#5C431C]">
                          <span className="font-semibold">
                            Similar catalog suggestions (click to compare, not auto-confirmed):{' '}
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {med.alternatives.map((alt) => (
                              <button
                                key={alt.brand_name}
                                type="button"
                                disabled={updatingIndex === idx}
                                onClick={() => void onSelectAlternative(idx, alt.brand_name)}
                                className="rounded border border-[#D9BF8C] bg-white px-2 py-0.5 text-[11px] font-medium text-[#78450A] hover:bg-[#FEF3C7] disabled:opacity-50 cursor-pointer"
                              >
                                {alt.brand_name}{' '}
                                <span className="font-mono">({alt.match_score.toFixed(0)}%)</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>

                  {/* Confirm / Correct buttons */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!isConfirmed && (
                      <button
                        type="button"
                        onClick={() => onConfirmMedicine(idx)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#0E6F4E] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0B5A3F] cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Confirm</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingIdx(null) : startEdit(idx, med))}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1 text-[11px] font-medium text-[#334659] hover:bg-[#F3F6F8] cursor-pointer"
                    >
                      <Pencil className="h-3 w-3" />
                      <span>{isEditing ? 'Close' : 'Correct'}</span>
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <form
                    onSubmit={(e) => void submitEdit(e, idx)}
                    className="mt-3 space-y-2 rounded-xl border border-[#C6DCE0] bg-[#F4F9FA] p-3"
                  >
                    <p className="text-[11px] font-semibold text-[#0F1F2E]">
                      Edit &amp; re-search catalogue (original OCR reading is preserved for audit)
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <input
                        type="text"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="Medicine name"
                        aria-label="Medicine name"
                        className="sm:col-span-2 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={draftStrength}
                        onChange={(e) => setDraftStrength(e.target.value)}
                        placeholder="Strength (e.g. 650 mg)"
                        aria-label="Strength"
                        className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                      <input
                        type="text"
                        value={draftDosage}
                        onChange={(e) => setDraftDosage(e.target.value)}
                        placeholder="Dosage (e.g. 1 tab)"
                        aria-label="Dosage"
                        className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={draftFreq}
                        onChange={(e) => setDraftFreq(e.target.value)}
                        placeholder="Frequency (e.g. BD)"
                        aria-label="Frequency"
                        className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={draftDuration}
                        onChange={(e) => setDraftDuration(e.target.value)}
                        placeholder="Duration (e.g. 5 days)"
                        aria-label="Duration"
                        className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={draftDosageForm}
                        onChange={(e) => setDraftDosageForm(e.target.value)}
                        placeholder="Form (e.g. Tablet)"
                        aria-label="Dosage form"
                        className="rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                      />
                    </div>
                    {editError && <p className="text-[11px] text-[#A62626]">{editError}</p>}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingIdx(null)}
                        className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#526476] hover:bg-white cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={updatingIndex === idx}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B6E75] px-3 py-1 text-xs font-semibold text-white hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
                      >
                        {updatingIndex === idx && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>Save &amp; Confirm</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
