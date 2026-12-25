import type {
  DailyRoutine,
  MedicineReminder,
  RawFoodRelation,
  ReminderLog,
  ReminderLogStatus,
  ReminderProposal,
  ScheduledDoseInstance,
  VerifiedMedicine,
} from '../types';

export const SAFE_MISSED_DOSE_MESSAGE =
  'This dose appears missed. Do not take an extra or double dose to make up for it. Check your prescription label or contact your doctor or pharmacist for guidance.';

export const FOOD_RELATION_LABELS: Record<RawFoodRelation | 'none', string> = {
  before_food: 'Before food',
  after_food: 'After food',
  with_food: 'With food',
  empty_stomach: 'Empty stomach',
  bedtime: 'At bedtime',
  unspecified: 'Not specified on prescription',
  none: 'No meal preference',
};

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export const ALL_DAYS: number[] = [0, 1, 2, 3, 4, 5, 6];

export const REMINDER_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
export const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_YMD_REGEX = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * Validates both YYYY-MM-DD format and real Gregorian calendar validity (2000-2099),
 * rejecting impossible dates like 2027-02-31, 2027-04-31, or 2025-02-29.
 */
export function isValidCalendarDateYMD(value: string): boolean {
  if (!DATE_YMD_REGEX.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (year < 2000 || year > 2099) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function isValidTimeHHMM(value: string): boolean {
  return TIME_HHMM_REGEX.test(value);
}

export function getTodayYMD(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToYMD(ymd: string, daysToAdd: number): string {
  if (!isValidCalendarDateYMD(ymd)) return getTodayYMD();
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + daysToAdd);
  const result = getTodayYMD(dt);
  return isValidCalendarDateYMD(result) ? result : ymd;
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function minutesToTimeHHMM(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTime12h(hhmm: string): string {
  if (!isValidTimeHHMM(hhmm)) return hhmm;
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${period}`;
}

export function generateReminderId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `rem_${hex}`;
}

export function buildLogId(reminderId: string, scheduledDate: string, scheduledTime: string): string {
  const compactDate = scheduledDate.replace(/-/g, '');
  const compactTime = scheduledTime.replace(/:/g, '');
  return `${reminderId}_${compactDate}_${compactTime}`;
}

export function detectLocalTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.length >= 1 && tz.length <= 64 ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

function isMissingValue(value: string | undefined | null): boolean {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === 'not specified' ||
    normalized === 'n/a' ||
    normalized === 'na' ||
    normalized === 'unknown' ||
    normalized === 'unclear' ||
    normalized === '-'
  );
}

const AMBIGUOUS_ABBREVIATION_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\b(OD|O\.D\.?)\b/i, label: 'OD (can mean once daily or right eye)' },
  { regex: /\b(QD|Q\.D\.?)\b/i, label: 'QD (often misread abbreviation)' },
  { regex: /\b(QOD|Q\.O\.D\.?)\b/i, label: 'QOD (every-other-day abbreviation)' },
  { regex: /\b(U|IU|I\.U\.?)\b/i, label: 'U / IU (high-risk unit abbreviation)' },
  { regex: /\b(PRN|P\.R\.N\.?|SOS|S\.O\.S\.?)\b/i, label: 'PRN / SOS (as-needed instruction)' },
  { regex: /\b(BD|B\.D\.?|BID|B\.I\.D\.?)\b/i, label: 'BD / BID (medical shorthand — confirm exact times)' },
  { regex: /\b(TDS|T\.D\.S\.?|TID|T\.I\.D\.?)\b/i, label: 'TDS / TID (medical shorthand — confirm exact times)' },
  { regex: /\b(QID|Q\.I\.D\.?)\b/i, label: 'QID (medical shorthand — confirm exact times)' },
  { regex: /\b(AC|A\.C\.?|PC|P\.C\.?|HS|H\.S\.?|STAT)\b/i, label: 'AC / PC / HS / STAT (latin shorthand)' },
];

const SHORTHAND_DOT_PATTERN = /\b[012]\s*[-/]\s*[012]\s*[-/]\s*[012](?:\s*[-/]\s*[012])?\b/;

function parseExplicitClockTimes(text: string): string[] {
  const results = new Set<string>();
  const ampmRegex = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = ampmRegex.exec(text)) !== null) {
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    const period = match[3].toLowerCase();
    if (period === 'pm' && hour < 12) hour += 12;
    if (period === 'am' && hour === 12) hour = 0;
    results.add(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  }

  const h24Regex = /\b([01]\d|2[0-3]):([0-5]\d)\b/g;
  while ((match = h24Regex.exec(text)) !== null) {
    const candidate = `${match[1]}:${match[2]}`;
    if (isValidTimeHHMM(candidate)) results.add(candidate);
  }

  return Array.from(results).sort();
}

function detectExplicitFoodRelation(text: string): RawFoodRelation {
  const lower = text.toLowerCase();
  const matches: RawFoodRelation[] = [];
  if (/\bempty\s+stomach\b/.test(lower)) matches.push('empty_stomach');
  if (/\bbefore\s+(?:food|meals?|breakfast|lunch|dinner|eating)\b/.test(lower)) matches.push('before_food');
  if (/\bafter\s+(?:food|meals?|breakfast|lunch|dinner|eating)\b/.test(lower)) matches.push('after_food');
  if (/\bwith\s+(?:food|meals?)\b/.test(lower)) matches.push('with_food');
  if (/\b(?:at\s+)?bedtime\b|\bbefore\s+sleep(?:ing)?\b/.test(lower)) matches.push('bedtime');

  // If conflicting or absent, never guess — keep unspecified.
  if (matches.length !== 1) return 'unspecified';
  return matches[0];
}

function parseExplicitDurationDays(durationRaw: string): number | null {
  if (isMissingValue(durationRaw)) return null;
  const cleaned = durationRaw.trim().toLowerCase();
  const match = cleaned.match(/^(?:for\s+)?(\d{1,3})\s*(day|days|week|weeks|month|months)$/);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isInteger(count) || count <= 0) return null;
  const unit = match[2];
  if (unit.startsWith('day')) return count <= 365 ? count : null;
  if (unit.startsWith('week')) return count <= 52 ? count * 7 : null;
  if (unit.startsWith('month')) return count <= 12 ? count * 30 : null;
  return null;
}

function shiftRoutineTime(hhmm: string, deltaMinutes: number): string {
  return minutesToTimeHHMM(timeToMinutes(hhmm) + deltaMinutes);
}

/**
 * Conservatively builds a reminder proposal from an analyzed prescription medicine.
 * Never invents dosages, never assumes after-meal timing, and never auto-interprets
 * ambiguous abbreviations or unclear/low-confidence OCR entries.
 */
export function proposeReminderFromMedicine(
  med: VerifiedMedicine,
  sourceAnalysisId: string | null,
  routine: DailyRoutine,
  doctorNotes = '',
  todayYmd: string = getTodayYMD(),
): ReminderProposal {
  const medicineName = (med.matched_brand_name || med.brand_name_raw || '').trim() || 'Unnamed medicine';
  const rawDosage = (med.dosage || '').trim() || 'Not specified';
  const rawFrequency = (med.frequency || '').trim() || 'Not specified';
  const rawDuration = (med.duration || '').trim() || 'Not specified';
  const rawTimingNote = (med.safety_note || '').trim() || (doctorNotes.trim() ? doctorNotes.trim().slice(0, 200) : 'Not specified');

  const combinedText = `${rawFrequency} ${rawDosage}`.trim();
  const lowerFreq = rawFrequency.toLowerCase();
  const reasons: string[] = [];

  if (med.confidence_level !== 'GREEN') {
    reasons.push('Medicine match is not fully verified — confirm the exact medicine name and instructions with a healthcare professional.');
  }
  if (med.ocr_confidence !== null && med.ocr_confidence < 0.85) {
    reasons.push(`OCR confidence is ${Math.round(med.ocr_confidence * 100)}% (below 85%) — review against the original prescription.`);
  }
  if (med.review_required) {
    reasons.push(med.review_reasons?.trim() || 'Marked as requiring manual review on your prescription report.');
  }
  if (med.uncertain_fields && med.uncertain_fields.length > 0) {
    reasons.push(`Uncertain fields flagged by OCR: ${med.uncertain_fields.join(', ')}.`);
  }
  if (isMissingValue(med.dosage)) {
    reasons.push('Dosage was not clearly specified on the prescription.');
  }
  if (isMissingValue(med.frequency)) {
    reasons.push('Frequency / timing was not clearly specified on the prescription.');
  }

  for (const pattern of AMBIGUOUS_ABBREVIATION_PATTERNS) {
    if (pattern.regex.test(combinedText)) {
      reasons.push(`Contains ${pattern.label}. MedGuard AI does not auto-interpret this abbreviation.`);
    }
  }
  if (SHORTHAND_DOT_PATTERN.test(rawFrequency)) {
    reasons.push('Contains numeric shorthand (e.g., 1-0-1). Confirm exact daily schedule with a healthcare professional.');
  }

  const isAsNeeded = /\b(prn|sos|as needed|when needed|if needed)\b/i.test(combinedText);
  const rawFoodRelation = detectExplicitFoodRelation(rawFrequency);

  // Check conflicting meal instructions
  const mealMentions = [
    /\bbefore\s+(?:food|meals?|breakfast|lunch|dinner|eating)\b/i.test(rawFrequency),
    /\bafter\s+(?:food|meals?|breakfast|lunch|dinner|eating)\b/i.test(rawFrequency),
    /\bwith\s+(?:food|meals?)\b/i.test(rawFrequency),
    /\bempty\s+stomach\b/i.test(rawFrequency),
  ].filter(Boolean).length;
  if (mealMentions > 1) {
    reasons.push('Multiple conflicting meal instructions found — confirm exact meal timing.');
  }

  // Detect conflicting frequency phrases
  const freqMatches = [
    /\bonce\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq),
    /\btwice\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq),
    /\bthree\s+times\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq),
    /\bfour\s+times\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq),
  ].filter(Boolean).length;
  if (freqMatches > 1) {
    reasons.push('Conflicting frequency phrases detected — confirm with your doctor or pharmacist.');
  }

  let proposedTimes: string[] = [];
  const hasSafetyFlags = reasons.length > 0;

  if (!hasSafetyFlags && !isAsNeeded) {
    const explicitClockTimes = parseExplicitClockTimes(rawFrequency);
    if (explicitClockTimes.length > 0 && explicitClockTimes.length <= 8) {
      proposedTimes = explicitClockTimes;
    } else if (/\bbefore\s+breakfast\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.breakfastTime, -30)];
    } else if (/\bafter\s+breakfast\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.breakfastTime, 30)];
    } else if (/\bbefore\s+lunch\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.lunchTime, -30)];
    } else if (/\bafter\s+lunch\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.lunchTime, 30)];
    } else if (/\bbefore\s+dinner\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.dinnerTime, -30)];
    } else if (/\bafter\s+dinner\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.dinnerTime, 30)];
    } else if (/\bempty\s+stomach\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.breakfastTime, -30)];
    } else if (/\b(?:at\s+)?bedtime\b|\bbefore\s+sleep(?:ing)?\b/.test(lowerFreq)) {
      proposedTimes = [shiftRoutineTime(routine.sleepTime, -15)];
    } else if (/\bonce\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq)) {
      if (rawFoodRelation === 'before_food') {
        proposedTimes = [shiftRoutineTime(routine.breakfastTime, -30)];
      } else if (rawFoodRelation === 'after_food') {
        proposedTimes = [shiftRoutineTime(routine.breakfastTime, 30)];
      } else if (rawFoodRelation === 'with_food') {
        proposedTimes = [routine.breakfastTime];
      } else {
        proposedTimes = [routine.wakeTime];
      }
    } else if (/\btwice\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq)) {
      if (rawFoodRelation === 'before_food') {
        proposedTimes = [
          shiftRoutineTime(routine.breakfastTime, -30),
          shiftRoutineTime(routine.dinnerTime, -30),
        ];
      } else if (rawFoodRelation === 'after_food') {
        proposedTimes = [
          shiftRoutineTime(routine.breakfastTime, 30),
          shiftRoutineTime(routine.dinnerTime, 30),
        ];
      } else {
        proposedTimes = [routine.breakfastTime, routine.dinnerTime];
      }
    } else if (/\bthree\s+times\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq)) {
      if (rawFoodRelation === 'before_food') {
        proposedTimes = [
          shiftRoutineTime(routine.breakfastTime, -30),
          shiftRoutineTime(routine.lunchTime, -30),
          shiftRoutineTime(routine.dinnerTime, -30),
        ];
      } else if (rawFoodRelation === 'after_food') {
        proposedTimes = [
          shiftRoutineTime(routine.breakfastTime, 30),
          shiftRoutineTime(routine.lunchTime, 30),
          shiftRoutineTime(routine.dinnerTime, 30),
        ];
      } else {
        proposedTimes = [routine.breakfastTime, routine.lunchTime, routine.dinnerTime];
      }
    } else if (/\bfour\s+times\s+(?:a\s+)?(?:day|daily)\b/.test(lowerFreq)) {
      proposedTimes = [
        routine.wakeTime,
        routine.lunchTime,
        routine.dinnerTime,
        shiftRoutineTime(routine.sleepTime, -15),
      ];
    } else {
      reasons.push('Could not map the prescription timing phrase unambiguously. Please confirm exact times with your doctor or pharmacist.');
    }
  }

  // Deduplicate & sort proposed times
  proposedTimes = Array.from(new Set(proposedTimes.filter(isValidTimeHHMM))).sort();

  const durationDays = parseExplicitDurationDays(rawDuration);
  const startDate = isValidCalendarDateYMD(todayYmd) ? todayYmd : getTodayYMD();
  const endDate = durationDays ? addDaysToYMD(startDate, durationDays - 1) : null;

  const needsClinicianConfirm = hasSafetyFlags || (!isAsNeeded && proposedTimes.length === 0);

  return {
    sourceAnalysisId,
    medicineName: medicineName.slice(0, 200),
    rawDosage: rawDosage.slice(0, 120),
    rawFrequency: rawFrequency.slice(0, 160),
    rawDuration: rawDuration.slice(0, 120),
    rawTimingNote: rawTimingNote.slice(0, 400),
    rawFoodRelation,
    selectedFoodPreference: rawFoodRelation,
    proposedTimes: needsClinicianConfirm ? [] : proposedTimes,
    daysOfWeek: [...ALL_DAYS],
    startDate,
    endDate,
    isAsNeeded,
    needsClinicianConfirm,
    reasons,
  };
}

export function isValidLogTransition(
  currentStatus: ReminderLogStatus | null,
  nextStatus: ReminderLogStatus,
): boolean {
  if (!currentStatus) return true;
  if (currentStatus === 'taken' || currentStatus === 'skipped') return false;
  if (currentStatus === 'snoozed') {
    return ['taken', 'skipped', 'missed', 'snoozed'].includes(nextStatus);
  }
  if (currentStatus === 'missed') {
    return nextStatus === 'taken' || nextStatus === 'skipped';
  }
  return false;
}

export function buildTodaySchedule(
  reminders: MedicineReminder[],
  logs: ReminderLog[],
  now: Date = new Date(),
  missedGraceMinutes = 60,
): ScheduledDoseInstance[] {
  const todayYmd = getTodayYMD(now);
  const todayDow = now.getDay(); // 0=Sun..6=Sat
  const nowMs = now.getTime();
  const logsById = new Map<string, ReminderLog>();
  for (const log of logs) {
    logsById.set(log.logId, log);
  }

  const instances: ScheduledDoseInstance[] = [];

  for (const rem of reminders) {
    if (!rem.enabled || rem.status !== 'active' || rem.isAsNeeded) continue;
    if (rem.needsClinicianConfirm && !rem.patientReportedReviewConfirmed) continue;
    if (rem.startDate > todayYmd) continue;
    if (rem.endDate && rem.endDate < todayYmd) continue;
    if (!rem.daysOfWeek.includes(todayDow)) continue;

    for (const time of rem.times) {
      if (!isValidTimeHHMM(time)) continue;
      const [h, m] = time.split(':').map(Number);
      const scheduledDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
      const scheduledAtMs = scheduledDateObj.getTime();
      const logId = buildLogId(rem.reminderId, todayYmd, time);
      const log = logsById.get(logId) ?? null;

      let status: ScheduledDoseInstance['status'] = 'upcoming';
      if (log) {
        if (log.status === 'taken') status = 'taken';
        else if (log.status === 'skipped') status = 'skipped';
        else if (log.status === 'missed') status = 'missed';
        else if (log.status === 'snoozed') {
          const snoozeMs = log.snoozedUntil ? Date.parse(log.snoozedUntil) : NaN;
          if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) {
            status = 'snoozed';
          } else if (nowMs > scheduledAtMs + missedGraceMinutes * 60_000) {
            status = 'missed';
          } else {
            status = 'due';
          }
        }
      } else if (nowMs > scheduledAtMs + missedGraceMinutes * 60_000) {
        status = 'missed';
      } else if (nowMs >= scheduledAtMs) {
        status = 'due';
      }

      instances.push({
        logId,
        reminder: rem,
        scheduledDate: todayYmd,
        scheduledTime: time,
        scheduledAtMs,
        status,
        log,
      });
    }
  }

  return instances.sort((a, b) => a.scheduledAtMs - b.scheduledAtMs);
}
