# MedGuard AI — Medicine Dataset Integration Pipeline

Beginner-friendly, reproducible Python ETL pipeline for building a normalized **SQLite** medicine reference database (`database/medguard.db`) for **MedGuard AI** (B.E. CSE AI & ML final-year project).

> **Safety Notice:** This pipeline is strictly for data engineering and sourced reference structuring. It does **not** generate medical advice, does **not** recommend starting/stopping/changing medicines, and clearly separates regulatory labels from spontaneous FAERS reports and TWOSIDES/OFFSIDES statistical associations (which **never** prove causation). Sample CSVs in `datasets/raw/sample/` are labeled `SAMPLE_DATA_NOT_CLINICAL_EVIDENCE`.

---

## 1. Folder Structure

```text
medguard-ai/
├── datasets/
│   ├── raw/
│   │   ├── downloaded/      # Auto-downloaded public files & API snapshots
│   │   ├── manual/          # Drop manually downloaded CSV/TSV/JSON/Excel files here
│   │   └── sample/          # Clearly marked offline sample test fixtures
│   └── processed/           # Cleaned CSVs ready for SQLite import
│       └── staging/         # Intermediate combined tables
├── scripts/
│   ├── _common.py           # Shared paths, logger, source registry, 6-table schema
│   ├── download_datasets.py
│   ├── load_local_datasets.py
│   ├── clean_medicines.py
│   ├── clean_ingredients.py
│   ├── clean_side_effects.py
│   ├── clean_interactions.py
│   ├── merge_datasets.py
│   ├── validate_data.py
│   ├── import_database.py
│   └── generate_report.py
├── database/
│   └── medguard.db          # Generated SQLite database (6 normalized tables)
├── reports/                 # Quality reports, validation logs, RapidFuzz match audit
├── requirements.txt
├── .env.example
└── README.md
```

---

## 2. Verified Data Source Audit (All 18 Sources)

Accessibility below was verified live via HTTP checks without bypassing logins or paywalls.

| # | Source | Access Check | Mode | License / Key Notes |
|---|---|---|---|---|
| 1 | Indian Medicine Dataset (`junioralive`) | HTTP 200 (raw CSV) | Auto | MIT License |
| 2 | A-Z Medicines Dataset of India (Kaggle) | Login required | Manual | CC BY-SA 4.0 (Kaggle account) |
| 3 | ABDM Drug Registry (India) | HTTP 403 | Manual / Auth API | Needs official ABDM Sandbox credentials |
| 4 | Medicine Compositions India (`medicinenutri`) | HTTP 200 (CSV/JSON) | Auto | Verify publisher terms on site before redistribution |
| 5 | Hugging Face `MattBastar/Medicine_Details` | HTTP 200 (API) | Manual export | No formal open-source license tag in HF metadata |
| 6 | RxNorm REST API (NLM) | HTTP 200 | Auto API | Public domain / NLM terms; no key needed |
| 7 | PubChem PUG REST (NCBI) | HTTP 200 | Auto API | Public domain; limit ≤ 5 req/sec |
| 8 | DrugCentral | HTTP 200 (downloads) | Manual / Bulk | CC BY-SA 4.0; large archives |
| 9 | ChEMBL API (EMBL-EBI) | HTTP 200 | Auto API | CC BY-SA 3.0; no key needed |
| 10 | WHO ATC/DDD Classification | Paid bulk license | Manual | Official Excel/XML/API via `orders.atcddd.fhi.no` |
| 11 | SIDER 4.1 (`meddra_all_se.tsv.gz`) | HTTP 200 | Auto | Academic/research use |
| 12 | openFDA Drug Label API | HTTP 200 | Auto API | CC0 1.0; optional free key (`OPENFDA_API_KEY`) |
| 13 | openFDA FAERS API | HTTP 200 | Auto API | CC0 1.0; spontaneous reports (**NOT causation**) |
| 14 | DailyMed REST API (NLM) | HTTP 200 | Auto API | Public domain / NLM terms |
| 15 | onSIDES (Tatonetti Lab) | HTTP 200 (GitHub) | Manual / Bulk | Academic attribution; check repo license |
| 16 | DrugBank | Registration required | Manual | Academic (CC BY-NC subsets) or paid commercial |
| 17 | TWOSIDES / OFFSIDES | HTTP 200 (portal) | Manual / Bulk | Statistical associations (**NOT causation**) |
| 18 | KEGG Drug | REST HTTP 200; bulk restricted | Manual | Commercial/bulk FTP requires paid license |

---

## 3. Windows + VS Code Setup (PowerShell)

Open the `medguard-ai` folder in VS Code, open a **PowerShell** terminal, and run:

```powershell
# 1. Check Python version (Python 3.10, 3.11, or 3.12 recommended)
python --version

# 2. Create virtual environment
python -m venv .venv

# 3. Activate virtual environment
.\.venv\Scripts\Activate.ps1

# 4. Upgrade pip & install dependencies
python -m pip install --upgrade pip
pip install -r requirements.txt

# 5. Create your local .env file from template
Copy-Item .env.example .env
```

If PowerShell blocks script activation, run this once:
```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

---

## 4. Run the Pipeline Step by Step (PowerShell)

### Option A — Quick Offline Test (Uses Sample Data Only)
```powershell
python scripts/load_local_datasets.py
python scripts/clean_medicines.py
python scripts/clean_ingredients.py
python scripts/clean_side_effects.py
python scripts/clean_interactions.py
python scripts/merge_datasets.py
python scripts/validate_data.py
python scripts/import_database.py
python scripts/generate_report.py
```

### Option B — Full Run with Public Downloads & Live APIs
```powershell
# Downloads Indian Medicine Dataset, MedicineNutri CSV, SIDER TSV.GZ + queries RxNorm/PubChem/ChEMBL/DailyMed/openFDA
python scripts/download_datasets.py --api-limit 20

# Then run the cleaning -> validation -> SQLite import -> report steps
python scripts/load_local_datasets.py
python scripts/clean_medicines.py
python scripts/clean_ingredients.py
python scripts/clean_side_effects.py
python scripts/clean_interactions.py
python scripts/merge_datasets.py
python scripts/validate_data.py
python scripts/import_database.py
python scripts/generate_report.py
```

When you are ready to build a **production/demo DB without sample fixtures**, edit `.env`:
```env
MEDGUARD_INCLUDE_SAMPLE_DATA=false
```
Delete old `database/medguard.db` (if you want sample rows removed) and rerun from `load_local_datasets.py`.

---

## 5. Adding Manually Downloaded CSV / JSON / Excel Files

1. Place files inside `datasets/raw/manual/`.
2. Keep the original filenames (e.g., `A_Z_medicines_dataset_of_India.csv`, `drugbank_interactions.csv`, `onsides_reactions.csv`) so `load_local_datasets.py` automatically detects the table type and `source_name`.
3. Re-run `load_local_datasets.py` through `generate_report.py`. Reruns are **idempotent** (safe to run repeatedly without duplicate rows).

---

## 6. Inspecting the SQLite Database (`database/medguard.db`)

Quick check from PowerShell:
```powershell
python -c "import sqlite3; c=sqlite3.connect('database/medguard.db'); print([r[0] for r in c.execute('SELECT name FROM sqlite_master WHERE type=\"table\"')]); print('medicines:', c.execute('SELECT COUNT(*) FROM medicines').fetchone()[0])"
```

You can also install the **SQLite Viewer** extension in VS Code and click `database/medguard.db` to browse all 6 tables visually.

---

## 7. Connecting to FastAPI Later

```python
from sqlalchemy import create_engine, text
from fastapi import FastAPI

app = FastAPI()
engine = create_engine("sqlite:///database/medguard.db")

@app.get("/api/medicines/search")
def search_medicines(q: str):
    with engine.connect() as conn:
        rows = conn.execute(
            text("SELECT medicine_id, brand_name, generic_name, ingredient_strength, dosage_form, source_name FROM medicines WHERE brand_name LIKE :q LIMIT 20"),
            {"q": f"%{q}%"},
        ).mappings().all()
    return list(rows)
```

---

## 8. Generated Output Files

- `datasets/processed/medicines_cleaned.csv`
- `datasets/processed/ingredients_cleaned.csv`
- `datasets/processed/medicine_ingredients.csv`
- `datasets/processed/side_effects_cleaned.csv`
- `datasets/processed/drug_interactions_cleaned.csv`
- `datasets/processed/dataset_sources.csv`
- `database/medguard.db`
- `reports/dataset_quality_report.csv`
- `reports/dataset_quality_report.json`
- `reports/validation_issues.csv` & `reports/validation_summary.json`
- `reports/match_audit.csv` (exact + RapidFuzz review candidates; `auto_merged` is always `False`)

---

## 9. Common Troubleshooting

| Error | Fix |
|---|---|
| `ModuleNotFoundError: No module named 'pandas'` | Make sure your virtual environment is active (`.\.venv\Scripts\Activate.ps1`) and run `pip install -r requirements.txt`. |
| `HTTP 403` on ABDM | Expected without official ABDM Sandbox credentials. Register on `sandbox.abdm.gov.in` or use manual CSV export. |
| `HTTP 429` on openFDA | Set a free `OPENFDA_API_KEY` in `.env` (`https://open.fda.gov/apis/authentication/`). |
| `UnicodeDecodeError` in custom CSV | Re-save the CSV as **UTF-8** in Excel or VS Code. |
| PowerShell `running scripts is disabled` | Run `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`. |
| Slow run on 250k+ rows | Normal on first pass (about 30–90 seconds). Reruns stay safe because IDs are deterministic hashes. |
