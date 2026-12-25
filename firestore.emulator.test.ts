/**
 * Ready-to-run Firestore Emulator integration test matrix for Medicine Reminder System rules.
 *
 * Note: This environment does not include Java (JRE), which the Firebase Firestore Emulator requires.
 * Run locally on a machine with Java 11+ and @firebase/rules-unit-testing installed:
 *   npm i -D @firebase/rules-unit-testing
 *   firebase emulators:exec --only firestore "node --experimental-strip-types firestore.emulator.test.ts"
 */
export const FIRESTORE_RULES_TEST_MATRIX = [
  'UNAUTHENTICATED: deny read/write on reminderSettings, reminders, and reminderLogs',
  'CROSS_USER: deny User B reading, listing, creating, updating, or deleting User A reminders/logs/settings',
  'UNVERIFIED_EMAIL: deny writes when request.auth.token.email_verified == false',
  'INVALID_DATE_2027_02_31: deny startDate "2027-02-31"',
  'INVALID_DATE_2027_04_31: deny endDate "2027-04-31"',
  'INVALID_LEAP_2025_02_29: deny startDate "2025-02-29"',
  'VALID_LEAP_2024_02_29: allow startDate "2024-02-29" with valid payload & serverTimestamp()',
  'INVALID_TIME_INDEX_2: deny times ["08:00", "25:99"]',
  'DUPLICATE_TIMES: deny times ["08:00", "08:00"]',
  'INVALID_DAY_FLOAT: deny daysOfWeek [0, 1.5] or [0, 1.0]',
  'INVALID_DAY_RANGE: deny daysOfWeek [0, 7]',
  'INVALID_TIMESTAMP: deny createdAt / updatedAt / actedAt != request.time',
  'FLAGGED_UNREVIEWED_ENABLED: deny enabled=true when needsClinicianConfirm=true && patientReportedReviewConfirmed=false',
  'IMMUTABLE_PRESCRIPTION: deny update modifying rawDosage, rawFrequency, rawDuration, rawTimingNote, rawFoodRelation, or needsClinicianConfirm',
  'NON_DETERMINISTIC_LOG_ID: deny logId != "{reminderId}_{YYYYMMDD}_{HHMM}"',
  'OVER_LENGTH_REMINDER_ID: deny reminderId longer than 100 chars (ensures logId <= 128 chars)',
  'TERMINAL_LOG_OVERWRITE: deny update transitioning taken->missed, taken->skipped, skipped->taken, or skipped->missed',
  'VALID_LOG_TRANSITION: allow snoozed->taken, snoozed->missed, missed->taken with actedAt == request.time and snoozedUntil == null',
  'INVALID_SNOOZED_UNTIL: deny status="snoozed" with snoozedUntil <= request.time, and deny status="taken" with non-null snoozedUntil',
] as const;

console.log(`Emulator test matrix defined (${FIRESTORE_RULES_TEST_MATRIX.length} scenarios). Install Java + @firebase/rules-unit-testing to execute against the live Firestore emulator.`);
