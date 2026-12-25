# MedGuard AI

A full-stack prescription verification, drug safety, and privacy-first **Medicine Reminder System** designed to run on **$0 free-tier infrastructure**.

Upload handwritten or printed prescriptions in multiple Indian and global languages, match Indian medicine brands, check for duplicate ingredients and drug interactions, listen to calm voice guidance, and turn verified instructions into safe medication reminders backed by Firebase Authentication and Cloud Firestore.

> **Medical Disclaimer:** MedGuard AI is an informational tool and does **not** replace a licensed doctor or pharmacist. Always confirm medicine names, dosages, timings, and missed-dose actions with a qualified healthcare professional.

---

## Features

### Prescription Verification & Safety
- **Multilingual OCR & Analysis:** Reads handwritten or printed prescription photos (JPG, PNG, WEBP up to 10 MB) using Gemini vision on the server. Uploaded images are processed in RAM and optionally cached **only on your own device** via `IndexedDB` (never stored in paid cloud buckets).
- **Medicine Matching & Verification Pipeline:** Normalizes names and checks **DrugDB India**, the **local Indian medicine catalog**, and AI reference fallback (clearly flagged for pharmacist confirmation).
- **Safety & Interaction Checks:** Flags duplicate active ingredients, same drug classes, and known drug-drug interactions with severity and source references.
- **Manual Check Mode:** Enter or edit medicines manually to re-run safety checks.
- **Translation & Voice Guidance:** Multilingual UI and voice guide playback (English, Hindi, Marathi, and additional report/voice languages) with adjustable speed.
- **Saved History:** User-isolated prescription reports persisted in Cloud Firestore.

### Privacy-First Medicine Reminder System ($0 Architecture)
- **User-Defined Daily Routine & Privacy Preferences:** Nothing is pre-filled or guessed. Users explicitly enter their own wake-up, breakfast, lunch, dinner, sleep times, timezone (validated dropdown), snooze/missed-dose windows, and lock-screen privacy choice before proposing meal-based schedules.
- **Safe Prescription Integration:** Conservatively proposes reminder times from plain-language instructions only. Never assumes medicines are taken after meals, never auto-interprets ambiguous abbreviations (`OD`, `QD`, `QOD`, `U`, `IU`, `BD`, `TDS`, `QID`, `PRN`, `SOS`), and flags low-confidence/unclear OCR results.
- **Immutable Prescription Record vs. Schedule Preferences:** Original prescription wording (`medicineName`, `rawDosage`, `rawFrequency`, `rawDuration`, `rawFoodRelation`, `rawTimingNote`) is locked in Firestore security rules separately from editable patient schedule preferences.
- **Clinician-Review Safety Gate:** Uncertain reminders stay disabled until the patient checks an honest self-attestation box confirming they reviewed the instructions with a doctor or pharmacist.
- **Dose Tracking & Duplicate Prevention:** Supports **Mark as Taken**, **Snooze**, **Skip**, **Missed** tracking (with safe missed-dose copy — never recommends doubling a dose), and **Undo**. Uses deterministic log IDs (`{reminderId}_{YYYYMMDD}_{HHMM}`) inside Firestore transactions so multiple tabs or double-clicks cannot duplicate or overwrite completed logs.
- **Lock-Screen Privacy by Default:** Notifications hide medicine names unless the user manually opts in.
- **Phase 1 Static Service Worker (`/reminder-sw.js`):** Same-origin notifications and click relay to an open authenticated tab without storing credentials or writing directly to Firestore.
- **Free Closed-Browser Backup (`.ics` Export):** Export active, confirmed reminders to Google Calendar or Apple Calendar for reliable native phone alarms at $0 (respects lock-screen privacy).
- **7-Day Adherence & Doctor Export:** Client-side 7-day adherence summary (zero extra Firestore reads) and formula-safe **CSV** history export.
- **Test Notification & Tab Sync:** Preview lock-screen privacy with a test notification + gentle Web Audio chime, plus throttled cross-tab refresh on focus and full timer/listener cleanup on sign-out.

### Authentication & Security
- **Firebase Authentication:** Google Sign-In, Email/Password signup & login, Email Verification, and Forgot/Reset Password flows.
- **Verified Server API:** Express routes verify Firebase ID tokens via `firebase-admin` (`Authorization: Bearer <token>`) with zero IAM service-account keys required.
- **Hardened Cloud Firestore Rules:** Owner-only isolation under `/users/{uid}`, verified-email gating, strict schema whitelists, element-by-element array validation (integer-typed `daysOfWeek` and unique `times`), real Gregorian calendar date validation (`2000–2099`), deterministic log ID checks, terminal state locking for `taken`/`skipped`, and immutable prescription fields.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React
- **Backend:** Express 4 (`tsx server.ts`), Multer (in-memory upload), Zod, `@google/genai`, `firebase-admin` (ID token verification)
- **Database & Auth:** Firebase Authentication & Cloud Firestore (Free Tier — no Blaze billing, no Cloud Functions, no Cloud Scheduler, no Cloud Storage)
- **On-Device Storage:** Browser `IndexedDB` for optional local prescription photo previews

---

## Project Structure

```text
├── public/
│   └── reminder-sw.js              # Phase 1 static Service Worker (privacy-safe relay)
├── server.ts                       # Express API server + Vite middleware
├── server/                         # Backend OCR, matching, drug DB, & auth helpers
├── src/
│   ├── App.tsx                     # Auth gates, dashboard navigation, due-dose banner
│   ├── types.ts                    # Shared TypeScript interfaces
│   ├── i18n/                       # Multilingual strings (EN, HI, MR)
│   ├── hooks/
│   │   └── useReminderEngine.ts    # 30s in-memory ticker, notifications, SW listener, cleanup
│   ├── services/
│   │   ├── apiFetch.ts             # Bearer ID token fetch wrapper with 401 refresh retry
│   │   ├── firebase.ts             # Firebase client SDK initialization
│   │   ├── firebaseStore.ts        # User profiles & prescription analyses CRUD
│   │   ├── reminderStore.ts        # Reminder settings, schedules, & transactional logs CRUD
│   │   └── localPrescriptionImages.ts # User-scoped IndexedDB image cache
│   ├── utils/
│   │   ├── reminderParser.ts       # Conservative prescription-to-schedule parser
│   │   └── reminderExports.ts      # .ics export, CSV export, adherence, timezones, chime
│   └── components/
│       ├── UploadWorkspace.tsx
│       ├── AnalysisReport.tsx
│       ├── ManualCheckView.tsx
│       ├── CatalogView.tsx
│       ├── HistoryView.tsx
│       ├── RemindersView.tsx
│       ├── ReminderConfirmModal.tsx
│       └── ...                     # Auth, onboarding, account, audio & verification UI
├── firestore.rules                 # Cloud Firestore security rules
├── firestore.rules.test.ts         # Static security-rule assertion tests (28 checks)
├── firestore.emulator.test.ts      # Full Firebase Emulator test suite (19 scenarios)
├── firebase-blueprint.json         # Firestore schema & path documentation
└── .env.example                    # Environment variable template (no secrets)
```

---

## Getting Started

### 1. Prerequisites
- **Node.js** 20+ (tested on Node 22)
- A free **Firebase** project with Authentication (Email/Password & Google) and Cloud Firestore enabled
- A **Gemini API key**

### 2. Install dependencies
```bash
npm install
```

### 3. Configure environment variables
Copy `.env.example` to `.env` and fill in your values (never commit `.env` or live keys):

```bash
cp .env.example .env
```

Required / optional variables:
- `GEMINI_API_KEY` — required for prescription OCR, translation, and AI analysis
- `APP_URL` — hosted URL of the app
- `DRUGDB_API_KEY` — optional (DrugDB India works within public rate limits without a key)
- `ANAKIN_API_KEY` — optional server-side Tata 1mg product lookup
- `TROCR_SERVICE_URL` — optional local Python OpenCV + TrOCR microservice
- `SMTP_*` — optional legacy email configuration

### 4. Run locally
```bash
npm run dev
```
The server runs on `http://localhost:3000`.

### 5. Build & type-check
```bash
npm run lint
npm run build
```

---

## Security Rules Validation

Lint and run the static rule checks:
```bash
npx eslint firestore.rules
node --experimental-strip-types firestore.rules.test.ts
```

For full runtime verification against the real Firestore engine (requires **Java JRE** and `@firebase/rules-unit-testing` installed locally):
```bash
npx firebase emulators:exec --only firestore "node --experimental-strip-types firestore.emulator.test.ts"
```

---

## Known Limitations ($0 Architecture)

- **Closed-browser alerts:** Without paid backend push infrastructure (Cloud Functions / Cloud Scheduler / Blaze), browser reminders cannot be guaranteed when your browser or device is completely closed. Use the built-in **Export to Calendar (.ics)** button for native phone alarms at $0.
- **Embedded preview iframes:** Some iframe preview contexts block desktop notification prompts and Service Worker registration; in-app banners remain active, and notifications work normally when opened in a direct browser tab over HTTPS.
- **Patient self-attestation:** Checking the clinician-review confirmation box is a patient self-attestation — MedGuard AI cannot independently verify a discussion with a doctor or pharmacist.
- **On-device images:** Prescription photos cached in `IndexedDB` stay only in that browser profile and do not sync across devices.
- **Firebase Authorized Domains:** Add your production/preview domain in the Firebase Console under **Authentication → Settings → Authorized domains** so Google Sign-In works properly.

---

## License

Built as a personal portfolio and educational project. Please review and harden `firestore.rules` and security settings before deploying for broad public use.
