import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  BellOff,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileText,
  History,
  Info,
  Pencil,
  Pill,
  Plus,
  RotateCcw,
  Shield,
  SkipForward,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import type {
  HistoryEntry,
  MedicineReminder,
  PrescriptionAnalysisResponse,
  ReminderLog,
  ReminderLogStatus,
  ReminderProposal,
  ReminderSettings,
  ScheduledDoseInstance,
} from '../types';
import type {
  CreateReminderInput,
  SaveReminderSettingsInput,
  UpdateReminderScheduleInput,
} from '../services/reminderStore';
import type { NotificationSupportStatus } from '../hooks/useReminderEngine';
import {
  DAY_LABELS,
  detectLocalTimezone,
  FOOD_RELATION_LABELS,
  formatTime12h,
  isValidTimeHHMM,
  proposeReminderFromMedicine,
  SAFE_MISSED_DOSE_MESSAGE,
} from '../utils/reminderParser';
import {
  buildHistoryCsv,
  buildScheduleIcs,
  checkRoutineOrderWarnings,
  computeSevenDayAdherence,
  downloadTextFile,
  getSupportedTimezones,
} from '../utils/reminderExports';
import { ReminderConfirmModal, type ReminderModalMode } from './ReminderConfirmModal';

type RemindersTab = 'today' | 'schedules' | 'history';

interface SettingsFormDraft {
  wakeTime: string;
  breakfastTime: string;
  lunchTime: string;
  dinnerTime: string;
  sleepTime: string;
  notificationsEnabled: boolean;
  showMedicineNamesInNotifications: boolean | null;
  soundEnabled: boolean;
  defaultSnoozeMinutes: string;
  missedGraceMinutes: string;
  timezone: string;
}

function buildEmptyDraft(): SettingsFormDraft {
  return {
    wakeTime: '',
    breakfastTime: '',
    lunchTime: '',
    dinnerTime: '',
    sleepTime: '',
    notificationsEnabled: false,
    showMedicineNamesInNotifications: null,
    soundEnabled: false,
    defaultSnoozeMinutes: '',
    missedGraceMinutes: '',
    timezone: detectLocalTimezone(),
  };
}

function buildDraftFromSettings(s: ReminderSettings): SettingsFormDraft {
  return {
    wakeTime: s.wakeTime,
    breakfastTime: s.breakfastTime,
    lunchTime: s.lunchTime,
    dinnerTime: s.dinnerTime,
    sleepTime: s.sleepTime,
    notificationsEnabled: s.notificationsEnabled,
    showMedicineNamesInNotifications: s.showMedicineNamesInNotifications,
    soundEnabled: s.soundEnabled,
    defaultSnoozeMinutes: String(s.defaultSnoozeMinutes),
    missedGraceMinutes: String(s.missedGraceMinutes),
    timezone: s.timezone,
  };
}

interface RemindersViewProps {
  settings: ReminderSettings | null;
  hasSavedSettings: boolean;
  reminders: MedicineReminder[];
  logs: ReminderLog[];
  todaySchedule: ScheduledDoseInstance[];
  historyEntries: HistoryEntry[];
  loading: boolean;
  error: string | null;
  permissionStatus: NotificationSupportStatus;
  swReady: boolean;
  swNotice: string | null;
  isInIframe: boolean;
  initialImportAnalysis?: PrescriptionAnalysisResponse | null;
  onClearInitialImport?: () => void;
  onSaveSettings: (input: SaveReminderSettingsInput) => Promise<ReminderSettings | null>;
  onCreateReminder: (input: CreateReminderInput) => Promise<MedicineReminder | null>;
  onUpdateReminder: (
    existing: MedicineReminder,
    updates: UpdateReminderScheduleInput,
  ) => Promise<MedicineReminder | null>;
  onDeleteReminder: (reminderId: string) => Promise<void>;
  onActOnDose: (params: {
    reminderId: string;
    medicineName: string;
    scheduledDate: string;
    scheduledTime: string;
    status: ReminderLogStatus;
    snoozeMinutes?: number;
    note?: string | null;
  }) => Promise<void>;
  onUndoLog: (logId: string) => Promise<void>;
  onRequestPermission: () => Promise<NotificationSupportStatus>;
  onSendTestNotification: (
    overrideShowNames?: boolean,
    overrideSound?: boolean,
  ) => { ok: boolean; message: string };
  onDismissError: () => void;
}

const LOG_STATUS_STYLES: Record<ReminderLogStatus, { label: string; className: string }> = {
  taken: { label: 'Taken', className: 'border-[#BFE3D5] bg-[#E8F6EE] text-[#0E6F4E]' },
  snoozed: { label: 'Snoozed', className: 'border-[#C6DCE0] bg-[#EBF4F5] text-[#08585E]' },
  missed: { label: 'Missed', className: 'border-[#EBC4C4] bg-[#FDF3F3] text-[#A62626]' },
  skipped: { label: 'Skipped', className: 'border-[#DCE4EA] bg-[#F2F6F8] text-[#4F6273]' },
};

function getPermissionLabel(status: NotificationSupportStatus): { label: string; tone: string } {
  switch (status) {
    case 'granted':
      return { label: 'Notifications active', tone: 'border-[#BFE3D5] bg-[#E8F6EE] text-[#0E6F4E]' };
    case 'denied':
      return { label: 'Blocked in browser', tone: 'border-[#EBC4C4] bg-[#FDF3F3] text-[#A62626]' };
    case 'blocked_iframe':
      return { label: 'Preview frame limited', tone: 'border-[#EAD3A8] bg-[#FDF8EE] text-[#9A5A06]' };
    case 'unsupported':
      return { label: 'In-app only', tone: 'border-[#DCE4EA] bg-[#F2F6F8] text-[#4F6273]' };
    default:
      return { label: 'Notifications off', tone: 'border-[#DCE4EA] bg-[#F7FAFC] text-[#4F6273]' };
  }
}

export function RemindersView({
  settings,
  hasSavedSettings,
  reminders,
  logs,
  todaySchedule,
  historyEntries,
  loading,
  error,
  permissionStatus,
  swReady,
  swNotice,
  isInIframe,
  initialImportAnalysis,
  onClearInitialImport,
  onSaveSettings,
  onCreateReminder,
  onUpdateReminder,
  onDeleteReminder,
  onActOnDose,
  onUndoLog,
  onRequestPermission,
  onSendTestNotification,
  onDismissError,
}: RemindersViewProps) {
  const [subTab, setSubTab] = useState<RemindersTab>('today');
  const [settingsOpen, setSettingsOpen] = useState(!hasSavedSettings);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);
  const [settingsFormError, setSettingsFormError] = useState<string | null>(null);
  const [testAlertMsg, setTestAlertMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [draft, setDraft] = useState<SettingsFormDraft>(() =>
    settings ? buildDraftFromSettings(settings) : buildEmptyDraft(),
  );

  const timezoneOptions = useMemo(() => getSupportedTimezones(draft.timezone), [draft.timezone]);
  const routineWarnings = useMemo(() => checkRoutineOrderWarnings(draft), [draft]);
  const adherence7d = useMemo(() => computeSevenDayAdherence(logs), [logs]);

  // Prescription picker & modal queue state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingImportAnalysis, setPendingImportAnalysis] =
    useState<PrescriptionAnalysisResponse | null>(null);
  const [modalQueue, setModalQueue] = useState<ReminderProposal[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [modalMode, setModalMode] = useState<ReminderModalMode | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // History filters
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'ALL' | ReminderLogStatus>('ALL');
  const [historyMedFilter, setHistoryMedFilter] = useState('');

  useEffect(() => {
    if (settings) {
      setDraft(buildDraftFromSettings(settings));
    } else {
      setDraft(buildEmptyDraft());
      if (!loading) {
        setSettingsOpen(true);
      }
    }
  }, [settings, loading]);

  const startImportFromAnalysis = (
    analysis: PrescriptionAnalysisResponse,
    activeRoutine: ReminderSettings | null = settings,
  ) => {
    if (!analysis.medicines || analysis.medicines.length === 0) return;
    if (!activeRoutine) {
      setPickerOpen(false);
      setPendingImportAnalysis(analysis);
      setSettingsOpen(true);
      setSettingsFormError(
        'Please enter and save your daily routine and privacy preferences below first so MedGuard AI can propose reminder times using your own schedule.',
      );
      return;
    }
    const proposals = analysis.medicines.map((med) =>
      proposeReminderFromMedicine(med, analysis.analysis_id, activeRoutine, analysis.doctor_notes),
    );
    setPickerOpen(false);
    setPendingImportAnalysis(null);
    setModalQueue(proposals);
    setQueueIndex(0);
    setModalMode({
      kind: 'proposal',
      proposal: proposals[0],
      queueIndex: 0,
      queueTotal: proposals.length,
    });
  };

  useEffect(() => {
    if (initialImportAnalysis && initialImportAnalysis.medicines.length > 0 && !loading) {
      startImportFromAnalysis(initialImportAnalysis, settings);
      onClearInitialImport?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImportAnalysis, loading]);

  const advanceOrCloseQueue = () => {
    const nextIdx = queueIndex + 1;
    if (nextIdx < modalQueue.length) {
      setQueueIndex(nextIdx);
      setModalMode({
        kind: 'proposal',
        proposal: modalQueue[nextIdx],
        queueIndex: nextIdx,
        queueTotal: modalQueue.length,
      });
    } else {
      setModalQueue([]);
      setQueueIndex(0);
      setModalMode(null);
    }
  };

  const handleSaveSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsSavedMsg(null);
    setSettingsFormError(null);

    const missingTimes: string[] = [];
    if (!isValidTimeHHMM(draft.wakeTime)) missingTimes.push('Wake up');
    if (!isValidTimeHHMM(draft.breakfastTime)) missingTimes.push('Breakfast');
    if (!isValidTimeHHMM(draft.lunchTime)) missingTimes.push('Lunch');
    if (!isValidTimeHHMM(draft.dinnerTime)) missingTimes.push('Dinner');
    if (!isValidTimeHHMM(draft.sleepTime)) missingTimes.push('Sleep');
    if (missingTimes.length > 0) {
      setSettingsFormError(`Please enter your own time for: ${missingTimes.join(', ')}.`);
      return;
    }

    if (draft.showMedicineNamesInNotifications === null) {
      setSettingsFormError(
        'Please choose whether to hide or show medicine names on lock-screen notifications.',
      );
      return;
    }

    const snoozeMins = Number(draft.defaultSnoozeMinutes);
    if (!Number.isInteger(snoozeMins) || snoozeMins < 5 || snoozeMins > 60) {
      setSettingsFormError('Please enter a snooze duration between 5 and 60 minutes.');
      return;
    }

    const graceMins = Number(draft.missedGraceMinutes);
    if (!Number.isInteger(graceMins) || graceMins < 15 || graceMins > 240) {
      setSettingsFormError('Please enter a missed-dose grace window between 15 and 240 minutes.');
      return;
    }

    if (!draft.timezone.trim()) {
      setSettingsFormError('Please enter your timezone.');
      return;
    }

    setSavingSettings(true);
    try {
      const saved = await onSaveSettings({
        wakeTime: draft.wakeTime,
        breakfastTime: draft.breakfastTime,
        lunchTime: draft.lunchTime,
        dinnerTime: draft.dinnerTime,
        sleepTime: draft.sleepTime,
        notificationsEnabled: draft.notificationsEnabled,
        showMedicineNamesInNotifications: draft.showMedicineNamesInNotifications,
        soundEnabled: draft.soundEnabled,
        defaultSnoozeMinutes: snoozeMins,
        missedGraceMinutes: graceMins,
        timezone: draft.timezone.trim(),
      });
      setSettingsSavedMsg('Your daily routine and privacy preferences have been saved.');
      window.setTimeout(() => setSettingsSavedMsg(null), 4000);
      if (saved && pendingImportAnalysis) {
        startImportFromAnalysis(pendingImportAnalysis, saved);
      }
    } catch (err) {
      setSettingsFormError(
        err instanceof Error ? err.message : 'Could not save your settings. Please try again.',
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const todayCounts = useMemo(() => {
    const counts = { total: todaySchedule.length, taken: 0, due: 0, upcoming: 0, missed: 0, snoozed: 0, skipped: 0 };
    for (const d of todaySchedule) {
      counts[d.status] += 1;
    }
    return counts;
  }, [todaySchedule]);

  const groupedLogs = useMemo(() => {
    const filtered = logs.filter((l) => {
      if (historyStatusFilter !== 'ALL' && l.status !== historyStatusFilter) return false;
      if (
        historyMedFilter.trim() &&
        !l.medicineName.toLowerCase().includes(historyMedFilter.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    const groups = new Map<string, ReminderLog[]>();
    for (const log of filtered) {
      const key = log.scheduledDate || 'Unknown date';
      const arr = groups.get(key) ?? [];
      arr.push(log);
      groups.set(key, arr);
    }
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [logs, historyStatusFilter, historyMedFilter]);

  const permBadge = getPermissionLabel(permissionStatus);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#DCE4EA] bg-white p-5 sm:p-6 shadow-[0_1px_3px_rgba(15,31,46,0.04)]">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#0F1F2E]">
              Medicine Reminders
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${permBadge.tone}`}
            >
              {permissionStatus === 'granted' ? (
                <Bell className="h-3 w-3" />
              ) : (
                <BellOff className="h-3 w-3" />
              )}
              <span>{permBadge.label}</span>
            </span>
          </div>
          <p className="max-w-2xl text-sm text-[#4F6273]">
            Schedule check-ins based on your daily routine without ever changing a doctor’s
            prescription instructions. Medicine names stay hidden on lock-screen notifications by
            default.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {permissionStatus !== 'granted' && permissionStatus !== 'unsupported' && (
            <button
              type="button"
              onClick={() => void onRequestPermission()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F1F2E] hover:border-[#0B6E75] hover:bg-[#F7FAFC] cursor-pointer"
            >
              <Bell className="h-3.5 w-3.5 text-[#0B6E75]" />
              <span>Enable notifications</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#0B6E75] bg-white px-3.5 py-2 text-xs font-semibold text-[#0B6E75] hover:bg-[#EBF4F5] cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>Add from prescription</span>
          </button>
          <button
            type="button"
            onClick={() => setModalMode({ kind: 'manual' })}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white shadow-[0_2px_8px_rgba(11,110,117,0.25)] hover:bg-[#08585E] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add manually</span>
          </button>
        </div>
      </div>

      {/* Honest limitation & iframe notice */}
      <div className="rounded-xl border border-[#C6DCE0] bg-[#EBF4F5]/65 px-4 py-3 text-xs text-[#243444]">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
          <div className="space-y-1">
            <p>
              <strong>Important limitation:</strong> Reminders run free of charge inside your
              browser and cannot be guaranteed if your browser or device is completely closed. For
              critical, time-sensitive medications, keep a backup phone alarm.
              {swReady && ' Service Worker is ready for open-tab notifications.'}
            </p>
            {(swNotice || isInIframe) && (
              <p className="text-[#5C431C]">
                {swNotice ??
                  'You are viewing MedGuard AI inside an embedded preview frame. Desktop notification prompts may be limited here — in-app banners remain active.'}
              </p>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] px-4 py-3 text-xs text-[#7F1D1D]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#A62626]" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss error"
            className="rounded p-1 hover:bg-white/60 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Daily Routine & Privacy Settings */}
      <section className="overflow-hidden rounded-2xl border border-[#DCE4EA] bg-white shadow-[0_1px_2px_rgba(15,31,46,0.03)]">
        <button
          type="button"
          onClick={() => setSettingsOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-5 py-4 text-left transition-colors hover:bg-[#F7FAFC] cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#EBF4F5] text-[#0B6E75]">
              <Clock className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold text-[#0F1F2E]">
                My Daily Routine &amp; Privacy Settings
              </h2>
              <p className="text-xs text-[#5B6E80]">
                {settings ? (
                  <>
                    Wake {formatTime12h(settings.wakeTime)} · Breakfast{' '}
                    {formatTime12h(settings.breakfastTime)} · Lunch{' '}
                    {formatTime12h(settings.lunchTime)} · Dinner{' '}
                    {formatTime12h(settings.dinnerTime)} · Sleep{' '}
                    {formatTime12h(settings.sleepTime)} · Lock-screen names{' '}
                    <strong>{settings.showMedicineNamesInNotifications ? 'shown' : 'hidden'}</strong>
                  </>
                ) : (
                  <span className="font-medium text-[#9A5A06]">
                    Not set yet — please enter your own daily routine times and privacy choices
                  </span>
                )}
              </p>
            </div>
          </div>
          {settingsOpen ? (
            <ChevronUp className="h-4 w-4 text-[#5B6E80]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[#5B6E80]" />
          )}
        </button>

        {settingsOpen && (
          <form
            onSubmit={handleSaveSettingsSubmit}
            noValidate
            className="space-y-5 border-t border-[#E6ECEF] px-5 py-5"
          >
            {!hasSavedSettings && (
              <div className="rounded-xl border border-[#EAD3A8] bg-[#FDF8EE] px-4 py-3 text-xs text-[#5C431C]">
                <strong>Set up your own schedule:</strong> MedGuard AI never fills in guessed meal
                or sleep times for you. Enter your actual daily routine and choose your lock-screen
                privacy preference below before importing prescriptions.
              </div>
            )}

            <div>
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-[#4F6273]">
                Your daily routine timings *
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  { key: 'wakeTime', label: 'Wake up' },
                  { key: 'breakfastTime', label: 'Breakfast' },
                  { key: 'lunchTime', label: 'Lunch' },
                  { key: 'dinnerTime', label: 'Dinner' },
                  { key: 'sleepTime', label: 'Sleep' },
                ].map(({ key, label }) => (
                  <div key={key}>
                    <label className="mb-1 block text-xs font-medium text-[#334659]">
                      {label} *
                    </label>
                    <input
                      type="time"
                      required
                      value={draft[key as keyof SettingsFormDraft] as string}
                      onChange={(e) => {
                        setSettingsFormError(null);
                        setDraft((prev) => ({ ...prev, [key]: e.target.value }));
                      }}
                      className="w-full rounded-lg border border-[#CED8DF] bg-white px-2.5 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-[#E6ECEF] pt-4 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#334659]">
                  Default snooze (5–60 min) *
                </label>
                <input
                  type="number"
                  required
                  min={5}
                  max={60}
                  placeholder="e.g., 10"
                  value={draft.defaultSnoozeMinutes}
                  onChange={(e) => {
                    setSettingsFormError(null);
                    setDraft((prev) => ({ ...prev, defaultSnoozeMinutes: e.target.value }));
                  }}
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#334659]">
                  Mark missed after (15–240 min) *
                </label>
                <input
                  type="number"
                  required
                  min={15}
                  max={240}
                  placeholder="e.g., 60"
                  value={draft.missedGraceMinutes}
                  onChange={(e) => {
                    setSettingsFormError(null);
                    setDraft((prev) => ({ ...prev, missedGraceMinutes: e.target.value }));
                  }}
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#334659]">Timezone *</label>
                <select
                  required
                  value={draft.timezone}
                  onChange={(e) => {
                    setSettingsFormError(null);
                    setDraft((prev) => ({ ...prev, timezone: e.target.value }));
                  }}
                  className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-sm text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {routineWarnings.length > 0 && (
              <div className="rounded-xl border border-[#EAD3A8] bg-[#FDF8EE] px-4 py-3 text-xs text-[#5C431C]">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9A5A06]" />
                  <div>
                    <p className="font-semibold text-[#78450A]">Double-check your routine order</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {routineWarnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                    <p className="mt-1 text-[11px] text-[#78450A]">
                      You can still save if this matches your actual routine (for example, night shifts).
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-3 border-t border-[#E6ECEF] pt-4">
              <fieldset className="rounded-xl border border-[#C6DCE0] bg-[#EBF4F5]/40 p-3.5">
                <legend className="flex items-center gap-1.5 px-1 text-xs font-bold text-[#0F1F2E]">
                  <Shield className="h-3.5 w-3.5 text-[#0B6E75]" />
                  <span>Lock-screen notification privacy *</span>
                </legend>
                <p className="mb-2.5 text-[11px] text-[#5B6E80]">
                  Choose what appears on your device’s lock screen or desktop banner when a
                  reminder fires.
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs transition-colors ${
                      draft.showMedicineNamesInNotifications === false
                        ? 'border-[#0B6E75] bg-white text-[#0F1F2E]'
                        : 'border-[#DCE4EA] bg-white/70 text-[#4F6273]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="lockScreenPrivacy"
                      checked={draft.showMedicineNamesInNotifications === false}
                      onChange={() => {
                        setSettingsFormError(null);
                        setDraft((prev) => ({ ...prev, showMedicineNamesInNotifications: false }));
                      }}
                      className="mt-0.5 h-4 w-4 accent-[#0B6E75]"
                    />
                    <span>
                      <strong className="block text-[#0F1F2E]">Hide medicine names (recommended)</strong>
                      <span className="text-[11px] text-[#5B6E80]">
                        Shows “You have a scheduled medication check-in.”
                      </span>
                    </span>
                  </label>
                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs transition-colors ${
                      draft.showMedicineNamesInNotifications === true
                        ? 'border-[#0B6E75] bg-white text-[#0F1F2E]'
                        : 'border-[#DCE4EA] bg-white/70 text-[#4F6273]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="lockScreenPrivacy"
                      checked={draft.showMedicineNamesInNotifications === true}
                      onChange={() => {
                        setSettingsFormError(null);
                        setDraft((prev) => ({ ...prev, showMedicineNamesInNotifications: true }));
                      }}
                      className="mt-0.5 h-4 w-4 accent-[#0B6E75]"
                    />
                    <span>
                      <strong className="block text-[#0F1F2E]">Show medicine names</strong>
                      <span className="text-[11px] text-[#5B6E80]">
                        Displays the medicine name and dosage on notifications.
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#DCE4EA] bg-[#F7FAFC] p-3">
                <div>
                  <p className="text-xs font-semibold text-[#0F1F2E]">Enable browser notifications</p>
                  <p className="text-[11px] text-[#5B6E80]">
                    Show desktop alerts when a dose is due (in-app banner always remains on).
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={draft.notificationsEnabled}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, notificationsEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#0B6E75]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#DCE4EA] bg-[#F7FAFC] p-3">
                <div>
                  <p className="text-xs font-semibold text-[#0F1F2E]">Notification sound</p>
                  <p className="text-[11px] text-[#5B6E80]">
                    Play your browser’s default alert chime when a reminder fires.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={draft.soundEnabled}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, soundEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[#0B6E75]"
                />
              </label>
            </div>

            {settingsFormError && (
              <div
                role="alert"
                className="rounded-lg border border-[#EBC4C4] bg-[#FDF3F3] px-3.5 py-2.5 text-xs text-[#7F1D1D]"
              >
                {settingsFormError}
              </div>
            )}

            {testAlertMsg && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                  testAlertMsg.ok
                    ? 'border-[#BFE3D5] bg-[#F2FAF6] text-[#0E6F4E]'
                    : 'border-[#EAD3A8] bg-[#FDF8EE] text-[#5C431C]'
                }`}
              >
                {testAlertMsg.text}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3 text-xs text-[#0E6F4E]">
                <button
                  type="button"
                  onClick={() => {
                    const res = onSendTestNotification(
                      draft.showMedicineNamesInNotifications === true,
                      draft.soundEnabled,
                    );
                    setTestAlertMsg({ ok: res.ok, text: res.message });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3 py-2 text-xs font-semibold text-[#0F1F2E] hover:bg-[#F7FAFC] cursor-pointer"
                >
                  <Bell className="h-3.5 w-3.5 text-[#0B6E75]" />
                  <span>Send test notification</span>
                </button>
                {settingsSavedMsg && (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {settingsSavedMsg}
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={savingSettings}
                className="rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
              >
                {savingSettings
                  ? 'Saving...'
                  : hasSavedSettings
                    ? 'Save routine & settings'
                    : 'Save my routine & continue'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Section tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#DCE4EA] pb-2">
        {[
          { id: 'today', label: "Today's Schedule", count: todayCounts.total, icon: CalendarClock },
          { id: 'schedules', label: 'All Schedules', count: reminders.length, icon: Pill },
          { id: 'history', label: 'History', count: logs.length, icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as RemindersTab)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#EBF4F5] text-[#08585E]'
                  : 'text-[#4F6273] hover:bg-[#F2F6F8] hover:text-[#0F1F2E]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              <span className="rounded-md bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-[#334659]">
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Today's Schedule */}
      {subTab === 'today' && (
        <div className="space-y-4">
          {/* Summary counts */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Due now', value: todayCounts.due, tone: 'text-[#0B6E75]' },
              { label: 'Upcoming', value: todayCounts.upcoming, tone: 'text-[#334659]' },
              { label: 'Taken', value: todayCounts.taken, tone: 'text-[#0E6F4E]' },
              { label: 'Missed', value: todayCounts.missed, tone: 'text-[#A62626]' },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-[#DCE4EA] bg-white px-4 py-3"
              >
                <p className="text-xs font-medium text-[#5B6E80]">{item.label}</p>
                <p className={`mt-1 font-display text-2xl font-bold ${item.tone}`}>{item.value}</p>
              </div>
            ))}
          </div>

          {todayCounts.missed > 0 && (
            <div className="rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] px-4 py-3 text-xs text-[#7F1D1D]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
                <p>{SAFE_MISSED_DOSE_MESSAGE}</p>
              </div>
            </div>
          )}

          {loading ? (
            <div className="rounded-2xl border border-[#DCE4EA] bg-white p-8 text-center text-sm text-[#5B6E80]">
              Loading your schedule...
            </div>
          ) : todaySchedule.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#CED8DF] bg-white p-8 text-center">
              <CalendarClock className="mx-auto h-8 w-8 text-[#96BFC4]" />
              <h3 className="mt-3 font-display text-base font-bold text-[#0F1F2E]">
                No doses scheduled for today
              </h3>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#5B6E80]">
                Import medicines from a saved prescription or add a reminder manually to build your
                daily schedule.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="rounded-lg border border-[#0B6E75] bg-white px-3.5 py-2 text-xs font-semibold text-[#0B6E75] hover:bg-[#EBF4F5] cursor-pointer"
                >
                  Add from prescription
                </button>
                <button
                  type="button"
                  onClick={() => setModalMode({ kind: 'manual' })}
                  className="rounded-lg bg-[#0B6E75] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#08585E] cursor-pointer"
                >
                  Add manually
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {todaySchedule.map((dose) => {
                const isTerminal = dose.status === 'taken' || dose.status === 'skipped';
                const cardTone =
                  dose.status === 'due'
                    ? 'border-[#0B6E75] bg-[#EBF4F5]/45'
                    : dose.status === 'taken'
                      ? 'border-[#BFE3D5] bg-[#F2FAF6]'
                      : dose.status === 'missed'
                        ? 'border-[#EBC4C4] bg-[#FDF3F3]'
                        : 'border-[#DCE4EA] bg-white';
                return (
                  <div
                    key={dose.logId}
                    className={`rounded-2xl border p-4 transition-colors ${cardTone}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="rounded-xl bg-white px-3 py-2 text-center shadow-[0_1px_2px_rgba(15,31,46,0.06)]">
                          <p className="font-display text-sm font-bold text-[#0F1F2E]">
                            {formatTime12h(dose.scheduledTime)}
                          </p>
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-bold text-[#0F1F2E]">
                              {dose.reminder.medicineName}
                            </p>
                            <span className="rounded-md bg-white/80 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#334659]">
                              {dose.status}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-[#4F6273]">
                            {dose.reminder.rawDosage} ·{' '}
                            {FOOD_RELATION_LABELS[dose.reminder.selectedFoodPreference] ??
                              FOOD_RELATION_LABELS[dose.reminder.rawFoodRelation]}
                          </p>
                          {dose.status === 'missed' && (
                            <p className="mt-1.5 text-[11px] font-medium text-[#7F1D1D]">
                              Do not take an extra or double dose. Check with your doctor or
                              pharmacist.
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!isTerminal && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void onActOnDose({
                                  reminderId: dose.reminder.reminderId,
                                  medicineName: dose.reminder.medicineName,
                                  scheduledDate: dose.scheduledDate,
                                  scheduledTime: dose.scheduledTime,
                                  status: 'taken',
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-[#0E6F4E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0A593E] cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>Mark taken</span>
                            </button>
                            {dose.status !== 'missed' && (
                              <button
                                type="button"
                                onClick={() =>
                                  void onActOnDose({
                                    reminderId: dose.reminder.reminderId,
                                    medicineName: dose.reminder.medicineName,
                                    scheduledDate: dose.scheduledDate,
                                    scheduledTime: dose.scheduledTime,
                                    status: 'snoozed',
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[#C6DCE0] bg-white px-3 py-1.5 text-xs font-semibold text-[#08585E] hover:bg-[#EBF4F5] cursor-pointer"
                              >
                                <Timer className="h-3.5 w-3.5" />
                                <span>
                                  {settings ? `Snooze ${settings.defaultSnoozeMinutes}m` : 'Snooze'}
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void onActOnDose({
                                  reminderId: dose.reminder.reminderId,
                                  medicineName: dose.reminder.medicineName,
                                  scheduledDate: dose.scheduledDate,
                                  scheduledTime: dose.scheduledTime,
                                  status: 'skipped',
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#4F6273] hover:bg-[#F2F6F8] cursor-pointer"
                            >
                              <SkipForward className="h-3.5 w-3.5" />
                              <span>Skip</span>
                            </button>
                          </>
                        )}
                        {dose.log && (
                          <button
                            type="button"
                            onClick={() => void onUndoLog(dose.log!.logId)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#4F6273] hover:bg-[#F2F6F8] cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Undo</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: All Schedules */}
      {subTab === 'schedules' && (
        <div className="space-y-3">
          {reminders.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C6DCE0] bg-[#EBF4F5]/55 px-4 py-3 text-xs text-[#243444]">
              <p>
                Want reliable phone alarms when your browser is closed? Export active reminders to
                Google Calendar or Apple Calendar (<strong>$0</strong>, respects your lock-screen
                privacy setting).
              </p>
              <button
                type="button"
                onClick={() => {
                  const { content, eventCount } = buildScheduleIcs(reminders, settings);
                  if (eventCount === 0) {
                    setExportMsg('No active, confirmed timed reminders to export yet.');
                  } else {
                    downloadTextFile(
                      'medguard-reminders.ics',
                      content,
                      'text/calendar;charset=utf-8',
                    );
                    setExportMsg(
                      `Exported ${eventCount} recurring reminder ${eventCount === 1 ? 'event' : 'events'} (.ics).`,
                    );
                  }
                  window.setTimeout(() => setExportMsg(null), 5000);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#0B6E75] bg-white px-3 py-1.5 text-xs font-semibold text-[#08585E] hover:bg-[#DCEEEF] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export to Calendar (.ics)</span>
              </button>
            </div>
          )}

          {exportMsg && (
            <div className="rounded-lg border border-[#BFE3D5] bg-[#F2FAF6] px-3.5 py-2 text-xs font-medium text-[#0E6F4E]">
              {exportMsg}
            </div>
          )}

          {reminders.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#CED8DF] bg-white p-8 text-center text-sm text-[#5B6E80]">
              You have no saved medicine reminder schedules yet.
            </div>
          ) : (
            reminders.map((rem) => {
              const lockedByReview =
                rem.needsClinicianConfirm && !rem.patientReportedReviewConfirmed;
              return (
                <div
                  key={rem.reminderId}
                  className="rounded-2xl border border-[#DCE4EA] bg-white p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-[#0F1F2E]">{rem.medicineName}</h3>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${
                            rem.enabled
                              ? 'border-[#BFE3D5] bg-[#E8F6EE] text-[#0E6F4E]'
                              : 'border-[#DCE4EA] bg-[#F2F6F8] text-[#4F6273]'
                          }`}
                        >
                          {rem.enabled ? 'Active' : 'Paused'}
                        </span>
                        {lockedByReview && (
                          <span className="rounded-md border border-[#EAD3A8] bg-[#FDF8EE] px-2 py-0.5 text-[10px] font-bold text-[#9A5A06]">
                            Needs review before enabling
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#4F6273]">
                        <strong>Prescription:</strong> {rem.rawDosage} · {rem.rawFrequency} ·{' '}
                        {rem.rawDuration}
                      </p>
                      <p className="text-xs text-[#334659]">
                        <strong>Schedule:</strong>{' '}
                        {rem.isAsNeeded
                          ? 'As needed (PRN)'
                          : rem.times.length > 0
                            ? rem.times.map(formatTime12h).join(', ')
                            : 'No times set'}{' '}
                        · {rem.daysOfWeek.map((d) => DAY_LABELS[d]).join(', ')} ·{' '}
                        {FOOD_RELATION_LABELS[rem.selectedFoodPreference]}
                      </p>
                      <p className="text-[11px] text-[#5B6E80]">
                        {rem.startDate}
                        {rem.endDate ? ` to ${rem.endDate}` : ' onward'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!rem.enabled && lockedByReview}
                        onClick={() => {
                          if (!rem.enabled && rem.times.length === 0 && !rem.isAsNeeded) {
                            setModalMode({ kind: 'edit', reminder: rem });
                            return;
                          }
                          void onUpdateReminder(rem, { enabled: !rem.enabled });
                        }}
                        title={
                          lockedByReview
                            ? 'Open Edit and confirm healthcare professional review first'
                            : rem.enabled
                              ? 'Pause reminder'
                              : 'Enable reminder'
                        }
                        className="rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F1F2E] hover:bg-[#F7FAFC] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {rem.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setModalMode({ kind: 'edit', reminder: rem })}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F1F2E] hover:bg-[#F7FAFC] cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      {pendingDeleteId === rem.reminderId ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              void onDeleteReminder(rem.reminderId);
                              setPendingDeleteId(null);
                            }}
                            className="rounded-lg bg-[#A62626] px-2.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteId(null)}
                            className="rounded-lg px-2 py-1.5 text-xs text-[#4F6273] hover:bg-[#F2F6F8] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPendingDeleteId(rem.reminderId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#EBC4C4] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#A62626] hover:bg-[#FDF3F3] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Tab 3: History */}
      {subTab === 'history' && (
        <div className="space-y-4">
          {/* 7-day client-side adherence summary (zero extra Firestore reads) */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#DCE4EA] bg-white px-4 py-3">
              <p className="text-xs font-medium text-[#5B6E80]">7-day adherence</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#0B6E75]">
                {adherence7d.adherencePercent !== null ? `${adherence7d.adherencePercent}%` : '—'}
              </p>
            </div>
            <div className="rounded-xl border border-[#DCE4EA] bg-white px-4 py-3">
              <p className="text-xs font-medium text-[#5B6E80]">Taken (7d)</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#0E6F4E]">
                {adherence7d.taken}
              </p>
            </div>
            <div className="rounded-xl border border-[#DCE4EA] bg-white px-4 py-3">
              <p className="text-xs font-medium text-[#5B6E80]">Missed (7d)</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#A62626]">
                {adherence7d.missed}
              </p>
            </div>
            <div className="rounded-xl border border-[#DCE4EA] bg-white px-4 py-3">
              <p className="text-xs font-medium text-[#5B6E80]">Skipped (7d)</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#4F6273]">
                {adherence7d.skipped}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#DCE4EA] bg-white p-3.5">
            <input
              type="text"
              value={historyMedFilter}
              onChange={(e) => setHistoryMedFilter(e.target.value)}
              placeholder="Filter by medicine name..."
              className="min-w-[200px] flex-1 rounded-lg border border-[#CED8DF] bg-[#F7FAFC] px-3 py-1.5 text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:bg-white focus:outline-none"
            />
            <select
              value={historyStatusFilter}
              onChange={(e) =>
                setHistoryStatusFilter(e.target.value as 'ALL' | ReminderLogStatus)
              }
              className="rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-medium text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
            >
              <option value="ALL">All statuses</option>
              <option value="taken">Taken</option>
              <option value="snoozed">Snoozed</option>
              <option value="missed">Missed</option>
              <option value="skipped">Skipped</option>
            </select>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  downloadTextFile(
                    'medguard-reminder-history.csv',
                    buildHistoryCsv(logs),
                    'text/csv;charset=utf-8',
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F1F2E] hover:bg-[#F7FAFC] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-[#0B6E75]" />
                <span>Export CSV</span>
              </button>
            )}
          </div>

          {groupedLogs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#CED8DF] bg-white p-8 text-center text-sm text-[#5B6E80]">
              No reminder logs match the current filter.
            </div>
          ) : (
            groupedLogs.map(([date, dayLogs]) => (
              <div key={date} className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[#4F6273]">{date}</h3>
                <div className="divide-y divide-[#E6ECEF] overflow-hidden rounded-2xl border border-[#DCE4EA] bg-white">
                  {dayLogs.map((log) => {
                    const style = LOG_STATUS_STYLES[log.status];
                    return (
                      <div
                        key={log.logId}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#0F1F2E]">
                              {log.medicineName}
                            </span>
                            <span className="text-xs text-[#5B6E80]">
                              {formatTime12h(log.scheduledTime)}
                            </span>
                            <span
                              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${style.className}`}
                            >
                              {style.label}
                            </span>
                          </div>
                          {log.note && <p className="text-[11px] text-[#5B6E80]">{log.note}</p>}
                        </div>
                        <button
                          type="button"
                          onClick={() => void onUndoLog(log.logId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#CED8DF] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#4F6273] hover:bg-[#F2F6F8] cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Undo / Delete</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Saved Prescription Picker Modal */}
      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F1F2E]/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#DCE4EA] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#E6ECEF] px-5 py-4">
              <div>
                <h2 className="font-display text-base font-bold text-[#0F1F2E]">
                  Choose a saved prescription
                </h2>
                <p className="text-xs text-[#5B6E80]">
                  We’ll propose reminder times from your routine and flag anything unclear for review.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                aria-label="Close prescription picker"
                className="rounded-lg p-2 text-[#5B6E80] hover:bg-[#F2F6F8] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-5">
              {historyEntries.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#5B6E80]">
                  No saved prescriptions found yet. Analyze a prescription first or add a reminder
                  manually.
                </p>
              ) : (
                historyEntries.map((entry) => (
                  <button
                    key={entry.analysis.analysis_id}
                    type="button"
                    onClick={() => startImportFromAnalysis(entry.analysis)}
                    className="w-full rounded-xl border border-[#DCE4EA] bg-[#F7FAFC] p-3.5 text-left transition-colors hover:border-[#0B6E75] hover:bg-[#EBF4F5]/40 cursor-pointer"
                  >
                    <p className="text-sm font-bold text-[#0F1F2E]">
                      {entry.analysis.document_type} · {entry.analysis.medicines.length}{' '}
                      {entry.analysis.medicines.length === 1 ? 'medicine' : 'medicines'}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-[#5B6E80]">
                      {entry.analysis.medicines
                        .map((m) => m.matched_brand_name || m.brand_name_raw)
                        .join(', ')}
                    </p>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirm / Edit / Manual Reminder Modal */}
      {modalMode && (
        <ReminderConfirmModal
          mode={modalMode}
          onClose={() => {
            setModalQueue([]);
            setQueueIndex(0);
            setModalMode(null);
          }}
          onCreate={async (input) => {
            await onCreateReminder(input);
            if (modalMode.kind === 'proposal') {
              advanceOrCloseQueue();
            } else {
              setModalMode(null);
            }
          }}
          onUpdate={async (existing, updates) => {
            await onUpdateReminder(existing, updates);
            setModalMode(null);
          }}
          onSkipQueueItem={modalMode.kind === 'proposal' ? advanceOrCloseQueue : undefined}
        />
      )}
    </div>
  );
}
