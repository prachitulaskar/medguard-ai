import type { DailyRoutine, MedicineReminder, ReminderLog, ReminderSettings } from '../types';
import { addDaysToYMD, getTodayYMD, isValidTimeHHMM, timeToMinutes } from './reminderParser';

const ICS_DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

export function getSupportedTimezones(currentTz?: string): string[] {
  let zones: string[] = [];
  try {
    if (typeof Intl !== 'undefined' && typeof (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf === 'function') {
      zones = (Intl as { supportedValuesOf: (key: string) => string[] }).supportedValuesOf('timeZone');
    }
  } catch {
    zones = [];
  }
  if (zones.length === 0) {
    zones = [
      'UTC',
      'Asia/Kolkata',
      'Asia/Dubai',
      'Asia/Singapore',
      'Europe/London',
      'Europe/Paris',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'Australia/Sydney',
    ];
  }
  if (currentTz && currentTz.trim() && !zones.includes(currentTz.trim())) {
    return [currentTz.trim(), ...zones];
  }
  return zones;
}

/**
 * Returns gentle, non-blocking warnings if routine timings look inverted.
 * Does not block saving so night-shift and non-standard schedules remain supported.
 */
export function checkRoutineOrderWarnings(routine: DailyRoutine): string[] {
  const { wakeTime, breakfastTime, lunchTime, dinnerTime, sleepTime } = routine;
  if (
    !isValidTimeHHMM(wakeTime) ||
    !isValidTimeHHMM(breakfastTime) ||
    !isValidTimeHHMM(lunchTime) ||
    !isValidTimeHHMM(dinnerTime) ||
    !isValidTimeHHMM(sleepTime)
  ) {
    return [];
  }

  const wake = timeToMinutes(wakeTime);
  const breakfast = timeToMinutes(breakfastTime);
  const lunch = timeToMinutes(lunchTime);
  const dinner = timeToMinutes(dinnerTime);
  const sleep = timeToMinutes(sleepTime);

  const warnings: string[] = [];
  if (breakfast < wake) {
    warnings.push('Breakfast is set earlier than Wake-up.');
  }
  if (lunch <= breakfast) {
    warnings.push('Lunch is set at or before Breakfast.');
  }
  if (dinner <= lunch) {
    warnings.push('Dinner is set at or before Lunch.');
  }
  if (sleep < dinner) {
    warnings.push('Sleep is set earlier than Dinner (fine if you sleep past midnight or work night shifts).');
  }
  return warnings;
}

export interface SevenDayAdherenceSummary {
  taken: number;
  missed: number;
  skipped: number;
  snoozed: number;
  totalCompletedOrMissed: number;
  adherencePercent: number | null;
}

/**
 * Computes a 7-day adherence summary strictly client-side from already-loaded logs
 * (zero additional Firestore reads).
 */
export function computeSevenDayAdherence(
  logs: ReminderLog[],
  now: Date = new Date(),
): SevenDayAdherenceSummary {
  const today = getTodayYMD(now);
  const cutoff = addDaysToYMD(today, -6);

  let taken = 0;
  let missed = 0;
  let skipped = 0;
  let snoozed = 0;

  for (const log of logs) {
    if (!log.scheduledDate || log.scheduledDate < cutoff || log.scheduledDate > today) continue;
    if (log.status === 'taken') taken += 1;
    else if (log.status === 'missed') missed += 1;
    else if (log.status === 'skipped') skipped += 1;
    else if (log.status === 'snoozed') snoozed += 1;
  }

  const totalCompletedOrMissed = taken + missed + skipped;
  const adherencePercent =
    totalCompletedOrMissed > 0 ? Math.round((taken / totalCompletedOrMissed) * 100) : null;

  return {
    taken,
    missed,
    skipped,
    snoozed,
    totalCompletedOrMissed,
    adherencePercent,
  };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function foldIcsLine(line: string): string {
  if (line.length <= 74) return line;
  const chunks: string[] = [];
  let i = 0;
  while (i < line.length) {
    chunks.push((i === 0 ? '' : ' ') + line.slice(i, i + (i === 0 ? 74 : 73)));
    i += i === 0 ? 74 : 73;
  }
  return chunks.join('\r\n');
}

/**
 * Generates an RFC 5545 .ics calendar file for active, confirmed, non-PRN reminders
 * so patients can get reliable native phone/calendar alarms at $0 even when the browser is closed.
 * Respects showMedicineNamesInNotifications privacy setting.
 */
export function buildScheduleIcs(
  reminders: MedicineReminder[],
  settings: ReminderSettings | null,
): { content: string; eventCount: number } {
  const showNames = settings?.showMedicineNamesInNotifications === true;
  const tz = settings?.timezone || 'UTC';
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MedGuard AI//Medicine Reminders//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText('MedGuard AI Reminders')}`,
    `X-WR-TIMEZONE:${escapeIcsText(tz)}`,
  ];

  let eventCount = 0;

  for (const rem of reminders) {
    if (!rem.enabled || rem.status !== 'active' || rem.isAsNeeded) continue;
    if (rem.needsClinicianConfirm && !rem.patientReportedReviewConfirmed) continue;
    if (!rem.times || rem.times.length === 0) continue;

    const startCompact = rem.startDate.replace(/-/g, '');
    const byDays = rem.daysOfWeek
      .filter((d) => d >= 0 && d <= 6)
      .map((d) => ICS_DAY_CODES[d])
      .join(',');
    const untilPart = rem.endDate ? `;UNTIL=${rem.endDate.replace(/-/g, '')}T235959` : '';
    const rrule = byDays ? `RRULE:FREQ=WEEKLY;BYDAY=${byDays}${untilPart}` : `RRULE:FREQ=DAILY${untilPart}`;

    const summary = showNames
      ? `Medication: ${rem.medicineName}`
      : 'Scheduled medication check-in';
    const description = showNames
      ? `Dosage: ${rem.rawDosage}. Prescription frequency: ${rem.rawFrequency}. Never double a missed dose.`
      : 'Open MedGuard AI to view your scheduled medication details. Never double a missed dose.';

    for (const hhmm of rem.times) {
      if (!isValidTimeHHMM(hhmm)) continue;
      const [h, m] = hhmm.split(':');
      const dtStart = `${startCompact}T${h}${m}00`;
      const endTotal = timeToMinutes(hhmm) + 10;
      const endH = String(Math.floor((endTotal % 1440) / 60)).padStart(2, '0');
      const endM = String(endTotal % 60).padStart(2, '0');
      const dtEnd = `${startCompact}T${endH}${endM}00`;
      const uid = `${rem.reminderId}-${startCompact}-${h}${m}@medguard-ai.local`;

      lines.push(
        'BEGIN:VEVENT',
        foldIcsLine(`UID:${uid}`),
        `DTSTAMP:${dtStamp}`,
        `DTSTART:${dtStart}`,
        `DTEND:${dtEnd}`,
        foldIcsLine(rrule),
        foldIcsLine(`SUMMARY:${escapeIcsText(summary)}`),
        foldIcsLine(`DESCRIPTION:${escapeIcsText(description)}`),
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        foldIcsLine(`DESCRIPTION:${escapeIcsText(summary)}`),
        'TRIGGER:PT0M',
        'END:VALARM',
        'END:VEVENT',
      );
      eventCount += 1;
    }
  }

  lines.push('END:VCALENDAR');
  return { content: `${lines.join('\r\n')}\r\n`, eventCount };
}

function escapeCsvCell(raw: string): string {
  // Guard against spreadsheet formula injection (=, +, -, @)
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildHistoryCsv(logs: ReminderLog[]): string {
  const header = ['Date', 'Scheduled Time', 'Medicine', 'Status', 'Acted At', 'Note']
    .map(escapeCsvCell)
    .join(',');
  const sorted = [...logs].sort((a, b) => {
    const da = `${a.scheduledDate} ${a.scheduledTime}`;
    const db = `${b.scheduledDate} ${b.scheduledTime}`;
    return db.localeCompare(da);
  });
  const rows = sorted.map((log) =>
    [
      log.scheduledDate,
      log.scheduledTime,
      log.medicineName,
      log.status,
      log.actedAt,
      log.note ?? '',
    ]
      .map((val) => escapeCsvCell(String(val)))
      .join(','),
  );
  return `${[header, ...rows].join('\r\n')}\r\n`;
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Plays a gentle two-note chime via the Web Audio API (zero external files, $0).
 * Silently no-ops if audio is blocked by browser autoplay policy.
 */
export function playGentleChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes = [
      { freq: 523.25, start: 0, dur: 0.18 }, // C5
      { freq: 659.25, start: 0.2, dur: 0.26 }, // E5
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.12, now + note.start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {
        // Ignore close errors
      });
    }, 800);
  } catch {
    // Autoplay policy or unsupported Web Audio API
  }
}
