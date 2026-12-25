# MedGuard AI — Comprehensive Data Cleaning Pipeline (Beginner Guide)

This script cleans, profiles, validates, audits, and loads all **255,517 raw medicine records** into SQLite **without ever modifying or deleting your original datasets** in `server/data/`.

## What Each Stage Does
1. **Backup First** — Writes all untouched raw rows to `medicines_original_backup.csv`.
2. **Text Cleaning** — Trims spaces, collapses repeated spaces, normalizes Unicode dashes, standardizes capitalization (keeping acronyms like `SR`, `XR`, `ER`, `DT`, `MD`, `IV`, `IU` uppercase), preserves original brand/generic strings, and applies conservative spelling fixes (e.g., `Amoxycillin` → `Amoxicillin`).
3. **Duplicate Detection** — Flags exact full-row duplicates, same-brand groups, shared compositions, and spelling/punctuation variants (using **RapidFuzz** when installed). **Never** auto-merges rows with different strengths, manufacturers, ingredients, dosage forms, or release types.
4. **Strength Normalization** — Converts `0.5 g`/`0.5 gm` → `500 mg`, `1000 mcg` → `1 mg`, keeps `5 ml` distinct from `5 mg`, and preserves combinations (`500 mg + 125 mg`).
5. **Dosage Form Cleaning** — Maps `Tab`→`Tablet`, `Cap`→`Capsule`, `Syp`→`Syrup`, `Inj`→`Injection`, `Susp`→`Suspension`, infers missing forms safely from name/pack size, and preserves modified-release suffixes (`SR`, `XR`, `ER`, `CR`, `DT`, `MD`) in `release_type`.
6. **Missing Values** — Keeps unavailable values as `NULL` (never invents names, ingredients, or manufacturers). Routes incomplete/discontinued/conflicting rows into review CSVs instead of deleting them.
7. **Validation** — Checks every core field honestly (`source_present_unverified_identity` unless matched against an authoritative registry such as ABDM or RxNorm).
8. **8 Output Files** under `medguard-ai/datasets/cleaned/`:
   - `medicines_original_backup.csv`
   - `medicines_cleaned.csv`
   - `medicines_duplicates.csv`
   - `medicines_missing_values.csv`
   - `medicines_review_required.csv`
   - `cleaning_log.csv`
   - `data_quality_report.csv`
   - `data_quality_report.json`
9. **SQLite Database** (`medguard-ai/database/medguard.db`) — Creates/updates `medicines_original_backup`, `medicines_cleaned`, `cleaning_audit_log`, and `data_quality_snapshots` using idempotent upserts so re-running never inserts duplicates.

---

## Windows + VS Code PowerShell Commands

```powershell
# 1. Go to the Python folder and activate your virtual environment
cd medguard-ai
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# 2. Install Pandas, NumPy, RapidFuzz, and SQLAlchemy (already in requirements.txt)
pip install pandas numpy rapidfuzz SQLAlchemy

# 3. Export the 165 curated seed records (run once from project root if needed)
cd ..
npx tsx -e "import { INITIAL_MEDICINE_CATALOG } from './server/data/indiaMedicines.ts'; import fs from 'fs'; fs.mkdirSync('medguard-ai/datasets/raw', { recursive: true }); fs.writeFileSync('medguard-ai/datasets/raw/seed_catalog.json', JSON.stringify(INITIAL_MEDICINE_CATALOG, null, 2));"

# 4. Run the complete 9-phase cleaning & SQLite pipeline
python medguard-ai/scripts/comprehensive_data_cleaning.py

# 5. Re-run anytime — safe and idempotent (no duplicate SQLite rows created!)
python medguard-ai/scripts/comprehensive_data_cleaning.py
```
> **Live App Safety:** Your existing Node/Express app, 250,889 indexed catalog, 25 interaction rules, and REST APIs continue working untouched.
