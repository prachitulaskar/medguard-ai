import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * Static verification runner ensuring firestore.rules enforces all 12 Dirty Dozen
 * invariants before deployment. (Run with: node --experimental-strip-types firestore.rules.test.ts)
 */
const rulesPath = fs.existsSync('./firestore.rules')
  ? './firestore.rules'
  : './DRAFT_firestore.rules';
const rules = fs.readFileSync(rulesPath, 'utf8');

const assertions: Array<[string, RegExp]> = [
  ['Rules version 2', /rules_version\s*=\s*'2'/],
  ['Global default-deny catch-all', /match\s+\/\{document=\*\*\}\s*\{\s*allow read, write:\s*if false;/],
  ['Dirty #1: Owner-only user get', /allow get:\s*if isSignedIn\(\)\s*&&\s*isValidId\(userId\)\s*&&\s*isOwner\(userId\)/],
  ['Dirty #2: Deny user collection list', /match \/users\/\{userId\}[\s\S]*allow list:\s*if false;/],
  ['Dirty #3: Verified email required for writes', /request\.auth\.token\.email_verified\s*==\s*true/],
  ['Dirty #4: UID bound to path & auth', /data\.uid\s*==\s*userId\s*&&\s*data\.uid\s*==\s*request\.auth\.uid/],
  ['Dirty #5: Strict hasOnly key allowlist on user profile', /data\.keys\(\)\.hasOnly\(\[/],
  ['Dirty #6: Email bound to auth token', /request\.auth\.token\.email/],
  ['Dirty #7: Temporal integrity request.time on updatedAt', /incoming\(\)\.updatedAt\s*==\s*request\.time/],
  ['Dirty #8: Immutable createdAt check', /incoming\(\)\.createdAt\s*==\s*existing\(\)\.createdAt/],
  ['Dirty #9: ID poisoning regex guard', /matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/],
  ['Dirty #10: Parent Master Gate exists() on analysis write', /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/],
  ['Dirty #11: isValidUserProfile wraps allow update', /allow update:\s*if isVerifiedOwner\(userId\)\s*&&\s*isValidId\(userId\)\s*&&\s*isValidUserProfile\(incoming\(\), userId\)/],
  ['Dirty #12a: Query enforcer on analyses list', /allow list:\s*if isSignedIn\(\)\s*&&\s*resource\.data\.userId\s*==\s*request\.auth\.uid\s*&&\s*isOwner\(userId\)/],
  ['Dirty #12b: Bounded medicineNames list', /data\.medicineNames\.size\(\)\s*<=\s*40/],
  ['Reminder #1: Reminder ID length cap <= 100 for safe logId', /function isValidReminderId\(id\)\s*\{\s*return isValidId\(id\)\s*&&\s*id\.size\(\)\s*<=\s*100;/],
  ['Reminder #2: Real Gregorian calendar leap-year validation', /val\.matches\('\^20\(\[02468\]\[048\]\|\[13579\]\[26\]\)-02-29\$'\)/],
  ['Reminder #3: Every-element times[0..7] validation + uniqueness', /isValidTimeHHMM\(times\[7\]\)[\s\S]*times\.toSet\(\)\.size\(\)\s*==\s*times\.size\(\)/],
  ['Reminder #4: Every-element integer daysOfWeek[0..6] validation', /isValidDayInt\(days\[6\]\)[\s\S]*days\.toSet\(\)\.size\(\)\s*==\s*days\.size\(\)/],
  ['Reminder #5: Deterministic logId check', /function isDeterministicLogId\(logId, data\)/],
  ['Reminder #6: Strict reminder log status transitions', /function isValidLogStatusTransition\(prevStatus, nextStatus\)/],
  ['Reminder #7: Immutable raw prescription & rawFoodRelation fields', /incoming\(\)\.rawFoodRelation\s*==\s*existing\(\)\.rawFoodRelation[\s\S]*incoming\(\)\.needsClinicianConfirm\s*==\s*existing\(\)\.needsClinicianConfirm/],
  ['Reminder #8: Patient-reported review gate for flagged reminders', /data\.patientReportedReviewConfirmed\s*==\s*true\s*&&\s*data\.patientReportedReviewAt\s*is\s*timestamp/],
  ['Reminder #9: Parent analysis exists() check when linked', /parentAnalysisExists\(userId, incoming\(\)\.sourceAnalysisId\)/],
  ['Reminder #10: ReminderSettings list denied & locked to default', /settingId\s*==\s*'default'[\s\S]*allow list:\s*if false;/],
  ['Reminder #11: Reminders list enforces owner query', /match \/reminders\/\{reminderId\}[\s\S]*allow list:\s*if isSignedIn\(\)\s*&&\s*resource\.data\.userId\s*==\s*request\.auth\.uid\s*&&\s*isOwner\(userId\)/],
  ['Reminder #12: ReminderLogs list enforces owner query', /match \/reminderLogs\/\{logId\}[\s\S]*allow list:\s*if isSignedIn\(\)\s*&&\s*resource\.data\.userId\s*==\s*request\.auth\.uid\s*&&\s*isOwner\(userId\)/],
  ['Reminder #13: Future snoozedUntil required only for snoozed', /data\.status\s*==\s*'snoozed'\s*&&\s*data\.snoozedUntil\s*is\s*timestamp\s*&&\s*data\.snoozedUntil\s*>\s*request\.time/],
];

for (const [label, pattern] of assertions) {
  assert.match(rules, pattern, `Missing security invariant: ${label}`);
}

console.log(`FIRESTORE_RULES_STATIC_TESTS_PASSED (${assertions.length}/${assertions.length}) using ${rulesPath}`);
