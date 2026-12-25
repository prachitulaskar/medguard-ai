"""
Script 10: generate_report.py
Generates transparent dataset quality and integration reports directly from
actual processed CSVs and database/medguard.db (never fabricates metrics):
  - reports/dataset_quality_report.csv
  - reports/dataset_quality_report.json

Run from medguard-ai/:
    python scripts/generate_report.py
"""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path
from typing import Any

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    DEFAULT_DB_PATH,
    PROCESSED_DIR,
    REPORTS_DIR,
    SAMPLE_SOURCE_NAME,
    ensure_directories,
    get_logger,
    utc_timestamp,
)

logger = get_logger("generate_report")

OUT_CSV = REPORTS_DIR / "dataset_quality_report.csv"
OUT_JSON = REPORTS_DIR / "dataset_quality_report.json"


def read_csv_safe(path: Path) -> pd.DataFrame:
    if not path.exists() or path.stat().st_size < 5:
        return pd.DataFrame()
    return pd.read_csv(path, dtype=str, keep_default_na=False, low_memory=False)


def completeness_pct(series: pd.Series) -> float:
    if len(series) == 0:
        return 0.0
    non_empty = (series.astype(str).str.strip() != "").sum()
    return round(float(non_empty) / len(series) * 100.0, 2)


def read_sqlite_counts(db_path: Path) -> dict[str, int]:
    if not db_path.exists():
        return {}
    counts: dict[str, int] = {}
    with sqlite3.connect(db_path) as conn:
        for table in (
            "dataset_sources",
            "medicines",
            "ingredients",
            "medicine_ingredients",
            "side_effects",
            "drug_interactions",
        ):
            try:
                cur = conn.execute(f"SELECT COUNT(*) FROM {table}")
                counts[table] = int(cur.fetchone()[0])
            except sqlite3.OperationalError:
                counts[table] = 0
    return counts


def main() -> None:
    ensure_directories()

    meds = read_csv_safe(PROCESSED_DIR / "medicines_cleaned.csv")
    ings = read_csv_safe(PROCESSED_DIR / "ingredients_cleaned.csv")
    links = read_csv_safe(PROCESSED_DIR / "medicine_ingredients.csv")
    se = read_csv_safe(PROCESSED_DIR / "side_effects_cleaned.csv")
    inter = read_csv_safe(PROCESSED_DIR / "drug_interactions_cleaned.csv")
    sources = read_csv_safe(PROCESSED_DIR / "dataset_sources.csv")

    validation_path = REPORTS_DIR / "validation_summary.json"
    validation = json.loads(validation_path.read_text(encoding="utf-8")) if validation_path.exists() else {}

    sqlite_counts = read_sqlite_counts(DEFAULT_DB_PATH)

    metrics: list[dict[str, Any]] = [
        {"section": "row_counts", "metric": "medicines_cleaned_rows", "value": len(meds), "notes": "Distinct by brand + form + strength + source"},
        {"section": "row_counts", "metric": "ingredients_cleaned_rows", "value": len(ings), "notes": "Canonical active pharmaceutical ingredients"},
        {"section": "row_counts", "metric": "medicine_ingredients_rows", "value": len(links), "notes": "Normalized junction table"},
        {"section": "row_counts", "metric": "side_effects_cleaned_rows", "value": len(se), "notes": "Includes evidence_type separation"},
        {"section": "row_counts", "metric": "drug_interactions_cleaned_rows", "value": len(inter), "notes": "Includes evidence_level separation"},
        {"section": "row_counts", "metric": "dataset_sources_documented", "value": len(sources), "notes": "All 18 requested sources + sample fixture"},
    ]

    if not meds.empty:
        for col in ("brand_name", "generic_name", "active_ingredients", "ingredient_strength", "dosage_form", "manufacturer", "price", "rxnorm_rxcui", "atc_code"):
            metrics.append(
                {
                    "section": "medicines_completeness_pct",
                    "metric": f"{col}_filled_pct",
                    "value": completeness_pct(meds[col]),
                    "notes": "Percentage of non-empty values (missing kept as NULL)",
                }
            )
        sample_rows = int((meds["source_name"] == SAMPLE_SOURCE_NAME).sum())
        disc_rows = int(meds["discontinued_status"].str.lower().isin(["true", "1", "yes"]).sum())
        metrics.append({"section": "safety_flags", "metric": "sample_medicine_rows", "value": sample_rows, "notes": "NOT clinical evidence; disable via .env before final deployment"})
        metrics.append({"section": "safety_flags", "metric": "discontinued_medicine_rows", "value": disc_rows, "notes": "Kept flagged rather than silently deleted"})

    meds_by_source = meds["source_name"].value_counts().to_dict() if not meds.empty else {}
    se_by_evidence = se["evidence_type"].value_counts().to_dict() if not se.empty else {}
    int_by_evidence = inter["evidence_level"].value_counts().to_dict() if not inter.empty else {}
    sources_by_status = sources["import_status"].value_counts().to_dict() if not sources.empty else {}

    report_json: dict[str, Any] = {
        "generated_at": utc_timestamp(),
        "database_path": str(DEFAULT_DB_PATH),
        "sqlite_table_counts": sqlite_counts,
        "validation_status": validation.get("status", "not_run"),
        "medicines_by_source": meds_by_source,
        "side_effects_by_evidence_type": se_by_evidence,
        "interactions_by_evidence_level": int_by_evidence,
        "sources_by_import_status": sources_by_status,
        "metrics": metrics,
        "safety_disclaimer": (
            "MedGuard AI dataset pipeline reports are for academic software engineering and "
            "pharmacological reference structuring only. Spontaneous FAERS reports and TWOSIDES/OFFSIDES "
            "statistical associations do NOT prove causation. This system does not generate medical advice."
        ),
    }

    pd.DataFrame(metrics).to_csv(OUT_CSV, index=False, encoding="utf-8")
    OUT_JSON.write_text(json.dumps(report_json, indent=2), encoding="utf-8")

    logger.info("Generated %s and %s", OUT_CSV.name, OUT_JSON.name)
    logger.info("Validation status: %s | SQLite counts: %s", report_json["validation_status"], sqlite_counts)


if __name__ == "__main__":
    main()
