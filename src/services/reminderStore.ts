import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  DailyRoutine,
  MedicineReminder,
  RawFoodRelation,
  ReminderLog,
  ReminderLogStatus,
  ReminderSettings,
  ReminderStatus,
  SelectedFoodPreference,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  buildLogId,
  detectLocalTimezone,
  generateReminderId,
  isValidCalendarDateYMD,
  isValidLogTransition,
  isValidTimeHHMM,
} from '../utils/reminderParser';

function timestampToIso(value: unknown, fallback: string = new Date().toISOString()): string {
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string' && value.length > 0) return value;
  return fallback;
}

function clampString(val: string, max: number): string {
  return val.trim().slice(0, max);
}

function clampInt(val: number, min: number, max: number, fallback: number): number {
  const n = Math.trunc(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeTimes(times: string[]): string[] {
  return Array.from(new Set(times.map((t) => t.trim()).filter(isValidTimeHHMM))).sort().slice(0, 8);
}

function normalizeDays(days: number[]): number[] {
  const valid = days
    .map((d) => Math.trunc(d))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const unique = Array.from(new Set(valid)).sort((a, b) => a - b);
  return unique.length > 0 ? unique.slice(0, 7) : [0, 1, 2, 3, 4, 5, 6];
}

function mapSettingsDoc(uid: string, data: Record<string, unknown>): ReminderSettings {
  const nowIso = new Date().toISOString();
  return {
    userId: uid,
    wakeTime: typeof data.wakeTime === 'string' && isValidTimeHHMM(data.wakeTime) ? data.wakeTime : '',
    breakfastTime: typeof data.breakfastTime === 'string' && isValidTimeHHMM(data.breakfastTime) ? data.breakfastTime : '',
    lunchTime: typeof data.lunchTime === 'string' && isValidTimeHHMM(data.lunchTime) ? data.lunchTime : '',
    dinnerTime: typeof data.dinnerTime === 'string' && isValidTimeHHMM(data.dinnerTime) ? data.dinnerTime : '',
    sleepTime: typeof data.sleepTime === 'string' && isValidTimeHHMM(data.sleepTime) ? data.sleepTime : '',
    notificationsEnabled: Boolean(data.notificationsEnabled),
    // Privacy default: ALWAYS false unless user explicitly saved true
    showMedicineNamesInNotifications: data.showMedicineNamesInNotifications === true,
    soundEnabled: data.soundEnabled === true,
    defaultSnoozeMinutes: clampInt(Number(data.defaultSnoozeMinutes ?? 10), 5, 60, 10),
    missedGraceMinutes: clampInt(Number(data.missedGraceMinutes ?? 60), 15, 240, 60),
    timezone: typeof data.timezone === 'string' && data.timezone.length > 0 ? data.timezone : detectLocalTimezone(),
    createdAt: timestampToIso(data.createdAt, nowIso),
    updatedAt: timestampToIso(data.updatedAt, nowIso),
  };
}

function mapReminderDoc(reminderId: string, uid: string, data: Record<string, unknown>): MedicineReminder {
  const nowIso = new Date().toISOString();
  return {
    reminderId: typeof data.reminderId === 'string' ? data.reminderId : reminderId,
    userId: uid,
    sourceAnalysisId: typeof data.sourceAnalysisId === 'string' ? data.sourceAnalysisId : null,
    medicineName: typeof data.medicineName === 'string' ? data.medicineName : 'Medicine',
    rawDosage: typeof data.rawDosage === 'string' ? data.rawDosage : 'Not specified',
    rawFrequency: typeof data.rawFrequency === 'string' ? data.rawFrequency : 'Not specified',
    rawDuration: typeof data.rawDuration === 'string' ? data.rawDuration : 'Not specified',
    rawTimingNote: typeof data.rawTimingNote === 'string' ? data.rawTimingNote : 'Not specified',
    rawFoodRelation: (data.rawFoodRelation as RawFoodRelation) || 'unspecified',
    selectedFoodPreference: (data.selectedFoodPreference as SelectedFoodPreference) || 'unspecified',
    times: Array.isArray(data.times) ? normalizeTimes(data.times.filter((t): t is string => typeof t === 'string')) : [],
    daysOfWeek: Array.isArray(data.daysOfWeek) ? normalizeDays(data.daysOfWeek.filter((d): d is number => typeof d === 'number')) : [0, 1, 2, 3, 4, 5, 6],
    startDate: typeof data.startDate === 'string' ? data.startDate : nowIso.slice(0, 10),
    endDate: typeof data.endDate === 'string' ? data.endDate : null,
    enabled: data.enabled === true,
    isAsNeeded: data.isAsNeeded === true,
    needsClinicianConfirm: data.needsClinicianConfirm === true,
    patientReportedReviewConfirmed: data.patientReportedReviewConfirmed === true,
    patientReportedReviewAt: data.patientReportedReviewAt ? timestampToIso(data.patientReportedReviewAt, nowIso) : null,
    patientConfirmedAt: timestampToIso(data.patientConfirmedAt, nowIso),
    status: data.status === 'paused' || data.status === 'completed' ? data.status : 'active',
    createdAt: timestampToIso(data.createdAt, nowIso),
    updatedAt: timestampToIso(data.updatedAt, nowIso),
  };
}

function mapLogDoc(logId: string, uid: string, data: Record<string, unknown>): ReminderLog {
  const nowIso = new Date().toISOString();
  const status: ReminderLogStatus =
    data.status === 'taken' || data.status === 'snoozed' || data.status === 'missed' || data.status === 'skipped'
      ? data.status
      : 'missed';
  return {
    logId: typeof data.logId === 'string' ? data.logId : logId,
    userId: uid,
    reminderId: typeof data.reminderId === 'string' ? data.reminderId : '',
    medicineName: typeof data.medicineName === 'string' ? data.medicineName : 'Medicine',
    scheduledDate: typeof data.scheduledDate === 'string' ? data.scheduledDate : '',
    scheduledTime: typeof data.scheduledTime === 'string' ? data.scheduledTime : '',
    status,
    actedAt: timestampToIso(data.actedAt, nowIso),
    snoozedUntil: data.snoozedUntil ? timestampToIso(data.snoozedUntil, nowIso) : null,
    note: typeof data.note === 'string' ? data.note : null,
    createdAt: timestampToIso(data.createdAt, nowIso),
    updatedAt: timestampToIso(data.updatedAt, nowIso),
  };
}

export async function fetchReminderSettings(uid: string): Promise<ReminderSettings | null> {
  const path = `users/${uid}/reminderSettings/default`;
  try {
    const ref = doc(db, 'users', uid, 'reminderSettings', 'default');
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return null;
    }
    return mapSettingsDoc(uid, snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export interface SaveReminderSettingsInput extends DailyRoutine {
  notificationsEnabled: boolean;
  showMedicineNamesInNotifications: boolean;
  soundEnabled: boolean;
  defaultSnoozeMinutes: number;
  missedGraceMinutes: number;
  timezone?: string;
}

export async function saveReminderSettings(
  fbUser: FirebaseUser,
  input: SaveReminderSettingsInput,
): Promise<ReminderSettings> {
  const uid = fbUser.uid;
  const path = `users/${uid}/reminderSettings/default`;
  const ref = doc(db, 'users', uid, 'reminderSettings', 'default');

  if (
    !isValidTimeHHMM(input.wakeTime) ||
    !isValidTimeHHMM(input.breakfastTime) ||
    !isValidTimeHHMM(input.lunchTime) ||
    !isValidTimeHHMM(input.dinnerTime) ||
    !isValidTimeHHMM(input.sleepTime)
  ) {
    throw new Error('Please enter valid times for wake-up, breakfast, lunch, dinner, and sleep.');
  }
  const snoozeMins = Math.trunc(input.defaultSnoozeMinutes);
  if (!Number.isFinite(snoozeMins) || snoozeMins < 5 || snoozeMins > 60) {
    throw new Error('Default snooze duration must be between 5 and 60 minutes.');
  }
  const graceMins = Math.trunc(input.missedGraceMinutes);
  if (!Number.isFinite(graceMins) || graceMins < 15 || graceMins > 240) {
    throw new Error('Missed reminder window must be between 15 and 240 minutes.');
  }

  const fields = {
    wakeTime: input.wakeTime,
    breakfastTime: input.breakfastTime,
    lunchTime: input.lunchTime,
    dinnerTime: input.dinnerTime,
    sleepTime: input.sleepTime,
    notificationsEnabled: Boolean(input.notificationsEnabled),
    showMedicineNamesInNotifications: Boolean(input.showMedicineNamesInNotifications),
    soundEnabled: Boolean(input.soundEnabled),
    defaultSnoozeMinutes: snoozeMins,
    missedGraceMinutes: graceMins,
    timezone: clampString(input.timezone || detectLocalTimezone(), 64) || 'UTC',
  };

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ...fields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        userId: uid,
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    const fresh = await getDoc(ref);
    if (!fresh.exists()) {
      throw new Error('Could not reload saved reminder settings.');
    }
    return mapSettingsDoc(uid, fresh.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchReminders(uid: string): Promise<MedicineReminder[]> {
  const path = `users/${uid}/reminders`;
  try {
    const col = collection(db, 'users', uid, 'reminders');
    const q = query(col, where('userId', '==', uid), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapReminderDoc(d.id, uid, d.data()));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface CreateReminderInput {
  sourceAnalysisId: string | null;
  medicineName: string;
  rawDosage: string;
  rawFrequency: string;
  rawDuration: string;
  rawTimingNote: string;
  rawFoodRelation: RawFoodRelation;
  selectedFoodPreference: SelectedFoodPreference;
  times: string[];
  daysOfWeek: number[];
  startDate: string;
  endDate: string | null;
  enabled: boolean;
  isAsNeeded: boolean;
  needsClinicianConfirm: boolean;
  patientReportedReviewConfirmed: boolean;
}

export async function createReminder(
  fbUser: FirebaseUser,
  input: CreateReminderInput,
): Promise<MedicineReminder> {
  const uid = fbUser.uid;
  const reminderId = generateReminderId();
  const path = `users/${uid}/reminders/${reminderId}`;

  const safeTimes = normalizeTimes(input.times);
  const safeDays = normalizeDays(input.daysOfWeek);
  const safeStartDate = isValidCalendarDateYMD(input.startDate)
    ? input.startDate
    : new Date().toISOString().slice(0, 10);
  const safeEndDate =
    input.endDate && isValidCalendarDateYMD(input.endDate) && input.endDate >= safeStartDate
      ? input.endDate
      : null;

  const canEnableForReview = !input.needsClinicianConfirm || input.patientReportedReviewConfirmed;
  const canEnableForTimes = input.isAsNeeded || safeTimes.length > 0;
  const safeEnabled = input.enabled && canEnableForReview && canEnableForTimes;
  const safeReviewConfirmed = input.needsClinicianConfirm ? input.patientReportedReviewConfirmed : false;

  const ref = doc(db, 'users', uid, 'reminders', reminderId);
  try {
    await setDoc(ref, {
      reminderId,
      userId: uid,
      sourceAnalysisId: input.sourceAnalysisId || null,
      medicineName: clampString(input.medicineName, 160) || 'Medicine',
      rawDosage: clampString(input.rawDosage, 200),
      rawFrequency: clampString(input.rawFrequency, 300),
      rawDuration: clampString(input.rawDuration, 160),
      rawTimingNote: clampString(input.rawTimingNote, 500),
      rawFoodRelation: input.rawFoodRelation,
      selectedFoodPreference: input.selectedFoodPreference,
      times: safeTimes,
      daysOfWeek: safeDays,
      startDate: safeStartDate,
      endDate: safeEndDate,
      enabled: safeEnabled,
      isAsNeeded: Boolean(input.isAsNeeded),
      needsClinicianConfirm: Boolean(input.needsClinicianConfirm),
      patientReportedReviewConfirmed: safeReviewConfirmed,
      patientReportedReviewAt: safeReviewConfirmed ? serverTimestamp() : null,
      patientConfirmedAt: serverTimestamp(),
      status: safeEnabled ? 'active' : 'paused',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const fresh = await getDoc(ref);
    if (!fresh.exists()) {
      throw new Error('Failed to load newly created reminder.');
    }
    return mapReminderDoc(reminderId, uid, fresh.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export interface UpdateReminderScheduleInput {
  selectedFoodPreference?: SelectedFoodPreference;
  times?: string[];
  daysOfWeek?: number[];
  startDate?: string;
  endDate?: string | null;
  enabled?: boolean;
  isAsNeeded?: boolean;
  patientReportedReviewConfirmed?: boolean;
  status?: ReminderStatus;
}

/**
 * Updates ONLY editable patient preferences. Never modifies immutable prescription
 * wording (medicineName, rawDosage, rawFrequency, rawDuration, rawTimingNote,
 * rawFoodRelation, sourceAnalysisId, or needsClinicianConfirm).
 */
export async function updateReminderSchedule(
  fbUser: FirebaseUser,
  existing: MedicineReminder,
  updates: UpdateReminderScheduleInput,
): Promise<MedicineReminder> {
  const uid = fbUser.uid;
  const path = `users/${uid}/reminders/${existing.reminderId}`;
  const ref = doc(db, 'users', uid, 'reminders', existing.reminderId);

  const nextTimes = updates.times !== undefined ? normalizeTimes(updates.times) : existing.times;
  const nextDays = updates.daysOfWeek !== undefined ? normalizeDays(updates.daysOfWeek) : existing.daysOfWeek;
  const nextStartDate =
    updates.startDate !== undefined && isValidCalendarDateYMD(updates.startDate)
      ? updates.startDate
      : existing.startDate;
  const nextEndDateRaw = updates.endDate !== undefined ? updates.endDate : existing.endDate;
  const nextEndDate =
    nextEndDateRaw && isValidCalendarDateYMD(nextEndDateRaw) && nextEndDateRaw >= nextStartDate
      ? nextEndDateRaw
      : null;
  const nextIsAsNeeded = updates.isAsNeeded !== undefined ? Boolean(updates.isAsNeeded) : existing.isAsNeeded;
  const nextReviewConfirmed = existing.needsClinicianConfirm
    ? updates.patientReportedReviewConfirmed !== undefined
      ? Boolean(updates.patientReportedReviewConfirmed)
      : existing.patientReportedReviewConfirmed
    : false;

  const requestedEnabled = updates.enabled !== undefined ? Boolean(updates.enabled) : existing.enabled;
  const canEnable =
    (!existing.needsClinicianConfirm || nextReviewConfirmed) &&
    (nextIsAsNeeded || nextTimes.length > 0);
  const nextEnabled = requestedEnabled && canEnable;

  const nextStatus: ReminderStatus =
    updates.status ?? (nextEnabled ? 'active' : existing.status === 'completed' ? 'completed' : 'paused');

  const payload: Record<string, unknown> = {
    selectedFoodPreference: updates.selectedFoodPreference ?? existing.selectedFoodPreference,
    times: nextTimes,
    daysOfWeek: nextDays,
    startDate: nextStartDate,
    endDate: nextEndDate,
    enabled: nextEnabled,
    isAsNeeded: nextIsAsNeeded,
    patientReportedReviewConfirmed: nextReviewConfirmed,
    patientConfirmedAt: serverTimestamp(),
    status: nextStatus,
    updatedAt: serverTimestamp(),
  };

  if (nextReviewConfirmed && !existing.patientReportedReviewConfirmed) {
    payload.patientReportedReviewAt = serverTimestamp();
  } else if (!nextReviewConfirmed) {
    payload.patientReportedReviewAt = null;
  }

  try {
    await updateDoc(ref, payload);
    const fresh = await getDoc(ref);
    if (!fresh.exists()) {
      throw new Error('Reminder no longer exists.');
    }
    return mapReminderDoc(existing.reminderId, uid, fresh.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteReminder(uid: string, reminderId: string): Promise<void> {
  const path = `users/${uid}/reminders/${reminderId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'reminders', reminderId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchReminderLogs(uid: string): Promise<ReminderLog[]> {
  const path = `users/${uid}/reminderLogs`;
  try {
    const col = collection(db, 'users', uid, 'reminderLogs');
    const q = query(col, where('userId', '==', uid), orderBy('createdAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapLogDoc(d.id, uid, d.data()));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface RecordDoseActionParams {
  reminderId: string;
  medicineName: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:MM
  status: ReminderLogStatus;
  snoozeMinutes?: number;
  note?: string | null;
}

export interface RecordDoseActionResult {
  log: ReminderLog;
  skippedDueToTerminalState: boolean;
}

/**
 * Atomically creates or updates a deterministic reminder log ({reminderId}_{YYYYMMDD}_{HHMM})
 * using a Firestore transaction so concurrent tabs and double-clicks cannot duplicate or
 * overwrite a completed ('taken' / 'skipped') dose log.
 */
export async function recordDoseAction(
  fbUser: FirebaseUser,
  params: RecordDoseActionParams,
): Promise<RecordDoseActionResult> {
  const uid = fbUser.uid;
  const logId = buildLogId(params.reminderId, params.scheduledDate, params.scheduledTime);
  const path = `users/${uid}/reminderLogs/${logId}`;
  const ref = doc(db, 'users', uid, 'reminderLogs', logId);

  const safeNote = params.note ? clampString(params.note, 300) : null;
  const safeSnoozeMins = clampInt(params.snoozeMinutes ?? 10, 5, 60, 10);
  // Add a small buffer (+30s) so snoozedUntil is always strictly > server request.time
  const snoozedUntilTs =
    params.status === 'snoozed'
      ? Timestamp.fromMillis(Date.now() + safeSnoozeMins * 60_000 + 30_000)
      : null;

  try {
    let skipped = false;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        tx.set(ref, {
          logId,
          userId: uid,
          reminderId: params.reminderId,
          medicineName: clampString(params.medicineName, 160) || 'Medicine',
          scheduledDate: params.scheduledDate,
          scheduledTime: params.scheduledTime,
          status: params.status,
          actedAt: serverTimestamp(),
          snoozedUntil: snoozedUntilTs,
          note: safeNote,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return;
      }

      const currentStatus = snap.data().status as ReminderLogStatus;
      if (!isValidLogTransition(currentStatus, params.status)) {
        skipped = true;
        return;
      }

      tx.update(ref, {
        status: params.status,
        actedAt: serverTimestamp(),
        snoozedUntil: snoozedUntilTs,
        note: safeNote,
        updatedAt: serverTimestamp(),
      });
    });

    const fresh = await getDoc(ref);
    if (!fresh.exists()) {
      throw new Error('Failed to load reminder log after transaction.');
    }
    return {
      log: mapLogDoc(logId, uid, fresh.data()),
      skippedDueToTerminalState: skipped,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteReminderLog(uid: string, logId: string): Promise<void> {
  const path = `users/${uid}/reminderLogs/${logId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'reminderLogs', logId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
