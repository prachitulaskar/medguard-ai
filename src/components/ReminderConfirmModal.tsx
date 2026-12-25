import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  MedicineReminder,
  RawFoodRelation,
  ReminderProposal,
  SelectedFoodPreference,
} from '../types';
import type { CreateReminderInput, UpdateReminderScheduleInput } from '../services/reminderStore';
import {
  ALL_DAYS,
  DAY_LABELS,
  FOOD_RELATION_LABELS,
  getTodayYMD,
  isValidCalendarDateYMD,
  isValidTimeHHMM,
} from '../utils/reminderParser';

const FOOD_PREF_OPTIONS: Array<{ value: SelectedFoodPreference; label: string }> = [
  { value: 'unspecified', label: 'Keep unspecified' },
  { value: 'before_food', label: 'Before food' },
  { value: 'after_food', label: 'After food' },
  { value: 'with_food', label: 'With food' },
  { value: 'empty_stomach', label: 'Empty stomach' },
  { value: 'bedtime', label: 'At bedtime' },
  { value: 'none', label: 'No meal preference' },
];

export type ReminderModalMode =
  | { kind: 'proposal'; proposal: ReminderProposal; queueIndex?: number; queueTotal?: number }
  | { kind: 'edit'; reminder: MedicineReminder }
  | { kind: 'manual' };

interface ReminderConfirmModalProps {
  mode: ReminderModalMode;
  onClose: () => void;
  onCreate: (input: CreateReminderInput) => Promise<void>;
  onUpdate: (existing: MedicineReminder, updates: UpdateReminderScheduleInput) => Promise<void>;
  onSkipQueueItem?: () => void;
}

export function ReminderConfirmModal({
  mode,
  onClose,
  onCreate,
  onUpdate,
  onSkipQueueItem,
}: ReminderConfirmModalProps) {
  const isEdit = mode.kind === 'edit';
  const isManual = mode.kind === 'manual';
  const isProposal = mode.kind === 'proposal';

  // Read-only prescription metadata (editable only in manual mode)
  const [manualName, setManualName] = useState('');
  const [manualDosage, setManualDosage] = useState('');
  const [manualFrequency, setManualFrequency] = useState('');
  const [manualDuration, setManualDuration] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualFood, setManualFood] = useState<RawFoodRelation>('unspecified');

  // Patient-editable schedule preferences
  const [selectedFoodPreference, setSelectedFoodPreference] =
    useState<SelectedFoodPreference>('unspecified');
  const [times, setTimes] = useState<string[]>([]);
  const [newTime, setNewTime] = useState('08:00');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([...ALL_DAYS]);
  const [startDate, setStartDate] = useState<string>(getTodayYMD());
  const [endDate, setEndDate] = useState<string>('');
  const [isAsNeeded, setIsAsNeeded] = useState(false);
  const [patientReportedReviewConfirmed, setPatientReportedReviewConfirmed] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setFormError(null);
    setSaving(false);
    if (mode.kind === 'proposal') {
      const p = mode.proposal;
      setSelectedFoodPreference(p.selectedFoodPreference);
      setTimes(p.proposedTimes);
      setDaysOfWeek(p.daysOfWeek.length > 0 ? p.daysOfWeek : [...ALL_DAYS]);
      setStartDate(p.startDate);
      setEndDate(p.endDate ?? '');
      setIsAsNeeded(p.isAsNeeded);
      setPatientReportedReviewConfirmed(false);
      // Lock OFF by default when clinician confirmation is required or no times are proposed
      setEnabled(!p.needsClinicianConfirm && (p.isAsNeeded || p.proposedTimes.length > 0));
    } else if (mode.kind === 'edit') {
      const r = mode.reminder;
      setSelectedFoodPreference(r.selectedFoodPreference);
      setTimes(r.times);
      setDaysOfWeek(r.daysOfWeek);
      setStartDate(r.startDate);
      setEndDate(r.endDate ?? '');
      setIsAsNeeded(r.isAsNeeded);
      setPatientReportedReviewConfirmed(r.patientReportedReviewConfirmed);
      setEnabled(r.enabled);
    } else {
      setManualName('');
      setManualDosage('');
      setManualFrequency('');
      setManualDuration('');
      setManualNote('');
      setManualFood('unspecified');
      setSelectedFoodPreference('unspecified');
      setTimes(['08:00']);
      setDaysOfWeek([...ALL_DAYS]);
      setStartDate(getTodayYMD());
      setEndDate('');
      setIsAsNeeded(false);
      setPatientReportedReviewConfirmed(false);
      setEnabled(true);
    }
  }, [mode]);

  const needsClinicianConfirm =
    mode.kind === 'proposal'
      ? mode.proposal.needsClinicianConfirm
      : mode.kind === 'edit'
        ? mode.reminder.needsClinicianConfirm
        : false;

  const canEnableForReview = !needsClinicianConfirm || patientReportedReviewConfirmed;

  const handleAddTime = () => {
    if (!isValidTimeHHMM(newTime)) {
      setFormError('Enter a valid 24-hour time (HH:MM).');
      return;
    }
    if (times.includes(newTime)) {
      setFormError('That time is already in this reminder schedule.');
      return;
    }
    if (times.length >= 8) {
      setFormError('A reminder can have up to 8 daily times.');
      return;
    }
    setFormError(null);
    setTimes((prev) => [...prev, newTime].sort());
  };

  const handleRemoveTime = (time: string) => {
    setTimes((prev) => prev.filter((t) => t !== time));
  };

  const toggleDay = (day: number) => {
    setDaysOfWeek((prev) => {
      if (prev.includes(day)) {
        if (prev.length === 1) return prev; // Keep at least 1 day selected
        return prev.filter((d) => d !== day);
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (isManual && !manualName.trim()) {
      setFormError('Enter a medicine name.');
      return;
    }
    if (!isValidCalendarDateYMD(startDate)) {
      setFormError('Start date must be a valid calendar date (YYYY-MM-DD, 2000-2099).');
      return;
    }
    const cleanEndDate = endDate.trim() || null;
    if (cleanEndDate) {
      if (!isValidCalendarDateYMD(cleanEndDate)) {
        setFormError('End date must be a valid calendar date (YYYY-MM-DD, 2000-2099).');
        return;
      }
      if (cleanEndDate < startDate) {
        setFormError('End date cannot be earlier than the start date.');
        return;
      }
    }
    if (daysOfWeek.length === 0) {
      setFormError('Select at least one day of the week.');
      return;
    }
    if (enabled && !isAsNeeded && times.length === 0) {
      setFormError('Add at least one reminder time before enabling this schedule.');
      return;
    }
    if (enabled && needsClinicianConfirm && !patientReportedReviewConfirmed) {
      setFormError(
        'Confirm that you have reviewed these instructions with a doctor or pharmacist before enabling this reminder.',
      );
      return;
    }

    setSaving(true);
    try {
      if (mode.kind === 'edit') {
        await onUpdate(mode.reminder, {
          selectedFoodPreference,
          times,
          daysOfWeek,
          startDate,
          endDate: cleanEndDate,
          enabled: canEnableForReview && enabled,
          isAsNeeded,
          patientReportedReviewConfirmed: needsClinicianConfirm
            ? patientReportedReviewConfirmed
            : false,
          status: canEnableForReview && enabled ? 'active' : 'paused',
        });
      } else if (mode.kind === 'proposal') {
        const p = mode.proposal;
        await onCreate({
          sourceAnalysisId: p.sourceAnalysisId,
          medicineName: p.medicineName,
          rawDosage: p.rawDosage,
          rawFrequency: p.rawFrequency,
          rawDuration: p.rawDuration,
          rawTimingNote: p.rawTimingNote,
          rawFoodRelation: p.rawFoodRelation,
          selectedFoodPreference,
          times,
          daysOfWeek,
          startDate,
          endDate: cleanEndDate,
          enabled: canEnableForReview && enabled,
          isAsNeeded,
          needsClinicianConfirm: p.needsClinicianConfirm,
          patientReportedReviewConfirmed: p.needsClinicianConfirm
            ? patientReportedReviewConfirmed
            : false,
        });
      } else {
        await onCreate({
          sourceAnalysisId: null,
          medicineName: manualName.trim(),
          rawDosage: manualDosage.trim() || 'Not specified',
          rawFrequency: manualFrequency.trim() || 'Not specified',
          rawDuration: manualDuration.trim() || 'Not specified',
          rawTimingNote: manualNote.trim() || 'Added manually by patient',
          rawFoodRelation: manualFood,
          selectedFoodPreference,
          times,
          daysOfWeek,
          startDate,
          endDate: cleanEndDate,
          enabled,
          isAsNeeded,
          needsClinicianConfirm: false,
          patientReportedReviewConfirmed: false,
        });
      }
    } catch {
      setFormError('Could not save this reminder. Check the fields and try again.');
    } finally {
      setSaving(false);
    }
  };

  const title = isEdit
    ? 'Edit reminder schedule'
    : isProposal
      ? `Review & confirm reminder${mode.queueTotal && mode.queueTotal > 1 ? ` (${(mode.queueIndex ?? 0) + 1} of ${mode.queueTotal})` : ''}`
      : 'Add manual reminder';

  const rxRecord =
    mode.kind === 'proposal'
      ? mode.proposal
      : mode.kind === 'edit'
        ? mode.reminder
        : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reminder-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#DCE4EA] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E6ECEF] px-5 py-4">
          <div>
            <h2 id="reminder-modal-title" className="font-display text-lg font-bold text-[#0F1F2E]">
              {title}
            </h2>
            <p className="text-xs text-[#5B6E80]">
              {isEdit
                ? 'Original prescription instructions remain locked; only your personal schedule preferences change.'
                : 'MedGuard AI never invents dosages or modifies a doctor’s instructions.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close reminder dialog"
            className="rounded-lg p-2 text-[#5B6E80] transition-colors hover:bg-[#F2F6F8] hover:text-[#0F1F2E] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* Read-only prescription record OR manual medicine details */}
          {rxRecord ? (
            <div className="rounded-xl border border-[#DCE4EA] bg-[#F7FAFC] p-4">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#4F6273]">
                <Lock className="h-3.5 w-3.5 text-[#0B6E75]" />
                <span>From prescription (immutable record)</span>
              </div>
              <p className="text-base font-bold text-[#0F1F2E]">{rxRecord.medicineName}</p>
              <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="font-medium text-[#5B6E80]">Dosage</dt>
                  <dd className="text-[#0F1F2E]">{rxRecord.rawDosage}</dd>
                </div>
                <div>
                  <dt className="font-medium text-[#5B6E80]">Frequency / timing</dt>
                  <dd className="text-[#0F1F2E]">{rxRecord.rawFrequency}</dd>
                </div>
                <div>
                  <dt className="font-medium text-[#5B6E80]">Duration</dt>
                  <dd className="text-[#0F1F2E]">{rxRecord.rawDuration}</dd>
                </div>
                <div>
                  <dt className="font-medium text-[#5B6E80]">Meal instruction</dt>
                  <dd className="text-[#0F1F2E]">
                    {FOOD_RELATION_LABELS[rxRecord.rawFoodRelation] ?? rxRecord.rawFoodRelation}
                  </dd>
                </div>
              </dl>
              {rxRecord.rawTimingNote && rxRecord.rawTimingNote !== 'Not specified' && (
                <p className="mt-2 border-t border-[#E6ECEF] pt-2 text-[11px] text-[#4F6273]">
                  Note: {rxRecord.rawTimingNote}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-[#DCE4EA] bg-[#F7FAFC] p-4">
              <p className="text-xs font-semibold text-[#0F1F2E]">Medicine details (copied from your label)</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">
                    Medicine name *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="e.g., Metformin 500 mg"
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">Dosage</label>
                  <input
                    type="text"
                    maxLength={200}
                    value={manualDosage}
                    onChange={(e) => setManualDosage(e.target.value)}
                    placeholder="As written on label"
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">
                    Frequency (verbatim)
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={manualFrequency}
                    onChange={(e) => setManualFrequency(e.target.value)}
                    placeholder="e.g., Twice daily after food"
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">Duration</label>
                  <input
                    type="text"
                    maxLength={160}
                    value={manualDuration}
                    onChange={(e) => setManualDuration(e.target.value)}
                    placeholder="e.g., 7 days"
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">
                    Label meal instruction
                  </label>
                  <select
                    value={manualFood}
                    onChange={(e) => {
                      const next = e.target.value as RawFoodRelation;
                      setManualFood(next);
                      setSelectedFoodPreference(next);
                    }}
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  >
                    <option value="unspecified">Unspecified</option>
                    <option value="before_food">Before food</option>
                    <option value="after_food">After food</option>
                    <option value="with_food">With food</option>
                    <option value="empty_stomach">Empty stomach</option>
                    <option value="bedtime">At bedtime</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#334659]">Notes</label>
                  <input
                    type="text"
                    maxLength={400}
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Optional note from label"
                    className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Safety review warning for uncertain / ambiguous prescriptions */}
          {needsClinicianConfirm && (
            <div className="rounded-xl border border-[#EAD3A8] bg-[#FDF8EE] p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs font-bold text-[#78450A]">
                    Healthcare professional confirmation required before enabling
                  </p>
                  {mode.kind === 'proposal' && mode.proposal.reasons.length > 0 && (
                    <ul className="list-disc space-y-1 pl-4 text-xs text-[#5C431C]">
                      {mode.proposal.reasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                  )}
                  <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg border border-[#E6CE9D] bg-white/80 p-2.5 text-xs text-[#5C431C]">
                    <input
                      type="checkbox"
                      checked={patientReportedReviewConfirmed}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPatientReportedReviewConfirmed(checked);
                        if (!checked) setEnabled(false);
                      }}
                      className="mt-0.5 h-4 w-4 rounded border-[#9A5A06] accent-[#0B6E75]"
                    />
                    <span>
                      I have confirmed the medicine name, dosage, timing, and meal instructions
                      with a doctor or pharmacist.{' '}
                      <span className="text-[11px] text-[#78450A]">
                        (This is your self-attestation — MedGuard AI cannot independently verify it
                        with a clinician.)
                      </span>
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Patient-selected reminder preferences */}
          <div className="space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#4F6273]">
              Your reminder preferences
            </h3>

            {/* Reminder times */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-semibold text-[#0F1F2E]">
                  Daily reminder times ({times.length}/8)
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#4F6273]">
                  <input
                    type="checkbox"
                    checked={isAsNeeded}
                    onChange={(e) => setIsAsNeeded(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#0B6E75]"
                  />
                  <span>As needed (PRN / no fixed schedule)</span>
                </label>
              </div>
              {!isAsNeeded && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    {times.length === 0 ? (
                      <span className="text-xs text-[#78450A]">
                        No times added yet. Add a time below or save as paused.
                      </span>
                    ) : (
                      times.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6DCE0] bg-[#EBF4F5] px-2.5 py-1 text-xs font-semibold text-[#08585E]"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          <span>{t}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTime(t)}
                            aria-label={`Remove time ${t}`}
                            className="rounded p-0.5 text-[#08585E]/70 hover:text-[#A62626] cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="time"
                      value={newTime}
                      onChange={(e) => setNewTime(e.target.value)}
                      className="rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddTime}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#0B6E75] bg-white px-3 py-2 text-xs font-semibold text-[#0B6E75] hover:bg-[#EBF4F5] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add time</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Days of week */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#0F1F2E]">
                Days of week
              </label>
              <div className="flex flex-wrap gap-1.5">
                {DAY_LABELS.map((label, idx) => {
                  const active = daysOfWeek.includes(idx);
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => toggleDay(idx)}
                      className={`min-w-[44px] rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B6E75] bg-[#0B6E75] text-white'
                          : 'border-[#CED8DF] bg-white text-[#4F6273] hover:bg-[#F2F6F8]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Start / End date + food preference */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#0F1F2E]">
                  Start date *
                </label>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#0F1F2E]">
                  End date (optional)
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#0F1F2E]">
                  Meal note preference
                </label>
                <select
                  value={selectedFoodPreference}
                  onChange={(e) =>
                    setSelectedFoodPreference(e.target.value as SelectedFoodPreference)
                  }
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                >
                  {FOOD_PREF_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Enable reminder toggle */}
            <label
              className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 ${
                canEnableForReview
                  ? 'border-[#C6DCE0] bg-[#F2FAF6]/60 cursor-pointer'
                  : 'border-[#E6CE9D] bg-[#F7FAFC] opacity-75 cursor-not-allowed'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 ${
                    canEnableForReview ? 'text-[#0E6F4E]' : 'text-[#9A5A06]'
                  }`}
                />
                <div>
                  <p className="text-xs font-bold text-[#0F1F2E]">Enable this reminder</p>
                  <p className="text-[11px] text-[#5B6E80]">
                    {canEnableForReview
                      ? 'Scheduled doses will appear in Today’s Schedule and trigger reminders when MedGuard AI is open.'
                      : 'Locked off until you check the healthcare professional confirmation box above.'}
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={canEnableForReview && enabled}
                disabled={!canEnableForReview}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-[#0B6E75]"
              />
            </label>
          </div>

          {formError && (
            <div className="rounded-lg border border-[#EBC4C4] bg-[#FDF3F3] px-3.5 py-2.5 text-xs text-[#7F1D1D]">
              {formError}
            </div>
          )}

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6ECEF] pt-4">
            <div>
              {onSkipQueueItem && isProposal && (mode.queueTotal ?? 1) > 1 && (
                <button
                  type="button"
                  onClick={onSkipQueueItem}
                  className="rounded-lg px-3 py-2 text-xs font-semibold text-[#5B6E80] hover:bg-[#F2F6F8] hover:text-[#0F1F2E] cursor-pointer"
                >
                  Skip this medicine
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#CED8DF] bg-white px-4 py-2 text-xs font-semibold text-[#0F1F2E] hover:bg-[#F7FAFC] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white shadow-[0_2px_8px_rgba(11,110,117,0.25)] hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
              >
                <span>{saving ? 'Saving...' : isEdit ? 'Save changes' : 'Save reminder'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
