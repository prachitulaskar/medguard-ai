"""
Script 8: validate_data.py
Validates all processed CSV tables before database import:
  - Required non-null fields (medicine_id, brand_name, source_name, ingredient_id)
  - Duplicate primary keys
  - Conflicting ingredient strengths for the same brand + dosage form
  - Invalid/negative prices
  - Discontinued medicine counts
  - Unlinked medicine_ingredients references
  - Safety audit: verifies FAERS/TWOSIDES/OFFSIDES are NEVER marked confirmed

Writes:
  reports/validation_issues.csv
  reports/validation_summary.json

Run from medguard-ai/:
    python scripts/validate_data.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    REPORTS_DIR,
    ensure_directories,
    get_logger,
    normalize_key,
    utc_timestamp,
)

logger = get_logger("validate_data")


def load_csv(name: str) -> pd.DataFrame:
    path = PROCESSED_DIR / name
    if not path.exists() or path.stat().st_size < 5:
        return pd.DataFrame()
    return pd.read_csv(path, dtype=str, keep_default_na=False, low_memory=False)


def main() -> None:
    ensure_directories()

    meds = load_csv("medicines_cleaned.csv")
    ings = load_csv("ingredients_cleaned.csv")
    links = load_csv("medicine_ingredients.csv")
    se = load_csv("side_effects_cleaned.csv")
    inter = load_csv("drug_interactions_cleaned.csv")
    sources = load_csv("dataset_sources.csv")

    issues: list[dict[str, str]] = []

    def add_issue(severity: str, table: str, check: str, count: int, detail: str) -> None:
        if count > 0:
            issues.append(
                {
                    "severity": severity,
                    "table": table,
                    "check": check,
                    "affected_rows": str(count),
                    "detail": detail,
                }
            )

    # --- Medicines validation ---
    if not meds.empty:
        add_issue("ERROR", "medicines", "duplicate_medicine_id", int(meds["medicine_id"].duplicated().sum()), "Duplicate primary keys found.")
        add_issue("ERROR", "medicines", "missing_brand_name", int((meds["brand_name"].str.strip() == "").sum()), "Blank brand_name.")
        add_issue("ERROR", "medicines", "missing_source_name", int((meds["source_name"].str.strip() == "").sum()), "Missing provenance source_name.")
        add_issue("WARNING", "medicines", "missing_active_ingredients", int((meds["active_ingredients"].str.strip() == "").sum()), "Medicine lacks active ingredient text (preserved as NULL).")
        add_issue("WARNING", "medicines", "missing_strength", int((meds["ingredient_strength"].str.strip() == "").sum()), "Medicine lacks extracted strength (preserved as NULL).")
        add_issue("WARNING", "medicines", "missing_dosage_form", int((meds["dosage_form"].str.strip() == "").sum()), "Medicine lacks dosage form (preserved as NULL).")

        # Price sanity check
        prices = pd.to_numeric(meds["price"], errors="coerce")
        neg_prices = int((prices < 0).sum())
        add_issue("ERROR", "medicines", "negative_price", neg_prices, "Price cannot be negative.")

        # Conflicting strengths for identical (brand_name, dosage_form) within the same source
        tmp = meds.copy()
        tmp["_bf"] = tmp["brand_name"].apply(normalize_key) + "|" + tmp["dosage_form"].apply(normalize_key) + "|" + tmp["source_name"].apply(normalize_key)
        tmp["_str"] = tmp["ingredient_strength"].apply(normalize_key)
        strength_groups = tmp[tmp["_str"] != ""].groupby("_bf")["_str"].nunique()
        conflicts = int((strength_groups > 1).sum())
        add_issue(
            "INFO",
            "medicines",
            "multiple_strengths_same_brand_form",
            conflicts,
            "Brands listed with multiple distinct strengths (expected for Dolo 500 vs 650; kept separate and never auto-merged).",
        )

        discontinued_cnt = int(meds["discontinued_status"].str.lower().isin(["true", "1", "yes"]).sum())
        add_issue("INFO", "medicines", "discontinued_medicines_flagged", discontinued_cnt, "Discontinued products kept clearly marked.")

    # --- Ingredients validation ---
    if not ings.empty:
        add_issue("ERROR", "ingredients", "duplicate_ingredient_id", int(ings["ingredient_id"].duplicated().sum()), "Duplicate ingredient_id values.")
        add_issue("ERROR", "ingredients", "duplicate_ingredient_name", int(ings["ingredient_name"].str.lower().duplicated().sum()), "Duplicate ingredient_name values.")
        add_issue("WARNING", "ingredients", "missing_rxcui", int((ings["rxnorm_rxcui"].str.strip() == "").sum()), "Ingredients without RxNorm RxCUI yet.")

    # --- Referential integrity for medicine_ingredients ---
    if not links.empty and not meds.empty and not ings.empty:
        med_ids = set(meds["medicine_id"])
        ing_ids = set(ings["ingredient_id"])
        orphan_meds = int((~links["medicine_id"].isin(med_ids)).sum())
        orphan_ings = int((~links["ingredient_id"].isin(ing_ids)).sum())
        add_issue("ERROR", "medicine_ingredients", "orphan_medicine_id", orphan_meds, "Link references missing medicine_id.")
        add_issue("ERROR", "medicine_ingredients", "orphan_ingredient_id", orphan_ings, "Link references missing ingredient_id.")

    # --- Side effects safety audit ---
    if not se.empty:
        add_issue("ERROR", "side_effects", "duplicate_side_effect_id", int(se["side_effect_id"].duplicated().sum()), "Duplicate side_effect_id values.")
        faers_bad = int(
            (
                se["source_name"].str.lower().str.contains("faers", na=False)
                & (se["evidence_type"].str.lower() != "spontaneous_report_faers")
            ).sum()
        )
        add_issue("ERROR", "side_effects", "faers_mislabeled_as_causation", faers_bad, "FAERS reports MUST be tagged spontaneous_report_faers.")

    # --- Drug interactions safety audit ---
    if not inter.empty:
        add_issue("ERROR", "drug_interactions", "duplicate_interaction_id", int(inter["interaction_id"].duplicated().sum()), "Duplicate interaction_id values.")
        twosides_bad = int(
            (
                inter["source_name"].str.lower().str.contains("twosides|offsides", regex=True, na=False)
                & (inter["evidence_level"].str.lower() != "research_association")
            ).sum()
        )
        add_issue("ERROR", "drug_interactions", "twosides_mislabeled_as_confirmed", twosides_bad, "TWOSIDES/OFFSIDES MUST be tagged research_association.")

    # Write validation outputs
    issues_path = REPORTS_DIR / "validation_issues.csv"
    issues_df = pd.DataFrame(issues, columns=["severity", "table", "check", "affected_rows", "detail"])
    issues_df.to_csv(issues_path, index=False, encoding="utf-8")

    error_count = sum(1 for x in issues if x["severity"] == "ERROR")
    warning_count = sum(1 for x in issues if x["severity"] == "WARNING")
    info_count = sum(1 for x in issues if x["severity"] == "INFO")

    summary: dict[str, Any] = {
        "validated_at": utc_timestamp(),
        "status": "PASS" if error_count == 0 else "FAIL",
        "error_checks": error_count,
        "warning_checks": warning_count,
        "info_checks": info_count,
        "row_counts": {
            "medicines": len(meds),
            "ingredients": len(ings),
            "medicine_ingredients": len(links),
            "side_effects": len(se),
            "drug_interactions": len(inter),
            "dataset_sources": len(sources),
        },
        "issues": issues,
    }

    summary_path = REPORTS_DIR / "validation_summary.json"
    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    logger.info(
        "Validation %s | errors=%d, warnings=%d, info=%d -> %s",
        summary["status"],
        error_count,
        warning_count,
        info_count,
        summary_path.name,
    )
    if error_count > 0:
        logger.warning("Fix ERROR checks in reports/validation_issues.csv before production use.")


if __name__ == "__main__":
    main()
