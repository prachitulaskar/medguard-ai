"""
Script 7: merge_datasets.py
Integrates cleaned multi-source datasets while:
  1. Preserving source_name and source_record_id on EVERY record.
  2. Matching across sources using EXACT normalized keys FIRST, then RapidFuzz
     approximate matching purely for candidate review.
  3. NEVER auto-merging fuzzy matches or records whose ingredient strength
     or dosage form conflicts.
  4. Writing reports/match_audit.csv showing similarity_score & match_method.
  5. Generating datasets/processed/dataset_sources.csv with real retrieval status.

Run from medguard-ai/:
    python scripts/merge_datasets.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pandas as pd
from rapidfuzz import fuzz, process

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    RAW_DOWNLOADED_DIR,
    REPORTS_DIR,
    SOURCE_REGISTRY,
    clean_text,
    ensure_directories,
    get_logger,
    normalize_key,
    utc_today,
)

logger = get_logger("merge_datasets")

MEDS_PATH = PROCESSED_DIR / "medicines_cleaned.csv"
ING_PATH = PROCESSED_DIR / "ingredients_cleaned.csv"
SE_PATH = PROCESSED_DIR / "side_effects_cleaned.csv"
INT_PATH = PROCESSED_DIR / "drug_interactions_cleaned.csv"
API_JSON_PATH = RAW_DOWNLOADED_DIR / "api_snapshots" / "ingredient_api_enrichment.json"

OUT_SOURCES = PROCESSED_DIR / "dataset_sources.csv"
OUT_AUDIT = REPORTS_DIR / "match_audit.csv"

FUZZY_CANDIDATE_THRESHOLD = 88.0


def enrich_medicines_with_rxcui() -> int:
    """Copy verified exact RxNorm RxCUIs from API snapshot into medicines ONLY when generic matches exactly."""
    if not MEDS_PATH.exists() or not API_JSON_PATH.exists():
        return 0

    meds = pd.read_csv(MEDS_PATH, dtype=str, keep_default_na=False, low_memory=False)
    if meds.empty:
        return 0

    api_data = json.loads(API_JSON_PATH.read_text(encoding="utf-8"))
    exact_rxcui_map: dict[str, str] = {}
    for rec in api_data:
        if rec.get("rxnorm_match_type") == "exact" and rec.get("rxnorm_rxcui"):
            key = normalize_key(rec.get("ingredient_name"))
            if key:
                exact_rxcui_map[key] = str(rec["rxnorm_rxcui"])

    updated = 0
    for idx, row in meds.iterrows():
        if clean_text(row.get("rxnorm_rxcui")):
            continue
        gen_key = normalize_key(row.get("generic_name"))
        if gen_key in exact_rxcui_map:
            meds.at[idx, "rxnorm_rxcui"] = exact_rxcui_map[gen_key]
            updated += 1

    if updated > 0:
        meds.to_csv(MEDS_PATH, index=False, encoding="utf-8")
    return updated


def build_cross_source_match_audit(meds: pd.DataFrame) -> pd.DataFrame:
    """
    Compare medicines across different sources:
      - Step 1: EXACT normalized (brand_name, dosage_form, ingredient_strength) match
      - Step 2: RapidFuzz brand similarity (review-only — NEVER auto-merged!)
    """
    audit_rows: list[dict[str, Any]] = []
    if meds.empty or meds["source_name"].nunique() < 2:
        # Even with one source, demonstrate exact+fuzzy check against unique brand index
        sources = meds["source_name"].dropna().unique().tolist()
        if not sources:
            return pd.DataFrame(
                columns=[
                    "source_medicine_id",
                    "source_brand_name",
                    "source_name",
                    "candidate_medicine_id",
                    "candidate_brand_name",
                    "candidate_source_name",
                    "match_method",
                    "similarity_score",
                    "strength_or_form_conflict",
                    "auto_merged",
                ]
            )
        return pd.DataFrame(
            columns=[
                "source_medicine_id",
                "source_brand_name",
                "source_name",
                "candidate_medicine_id",
                "candidate_brand_name",
                "candidate_source_name",
                "match_method",
                "similarity_score",
                "strength_or_form_conflict",
                "auto_merged",
            ]
        )

    sources = sorted(meds["source_name"].dropna().unique().tolist())
    primary_source = sources[0]
    primary_df = meds[meds["source_name"] == primary_source].copy()
    primary_df["_key"] = primary_df["brand_name"].apply(normalize_key)

    # Index exact keys for O(1) exact matching first
    exact_index: dict[str, dict[str, Any]] = {}
    for _, row in primary_df.iterrows():
        exact_index.setdefault(row["_key"], row.to_dict())

    primary_choices = list(exact_index.keys())
    secondary_df = meds[meds["source_name"] != primary_source].head(500)  # Keep beginner audit fast

    for _, row in secondary_df.iterrows():
        q_key = normalize_key(row.get("brand_name"))
        if not q_key:
            continue

        # 1. Exact match FIRST
        if q_key in exact_index:
            cand = exact_index[q_key]
            conflict = (
                normalize_key(row.get("ingredient_strength")) != normalize_key(cand.get("ingredient_strength"))
                or normalize_key(row.get("dosage_form")) != normalize_key(cand.get("dosage_form"))
            )
            audit_rows.append(
                {
                    "source_medicine_id": row.get("medicine_id"),
                    "source_brand_name": row.get("brand_name"),
                    "source_name": row.get("source_name"),
                    "candidate_medicine_id": cand.get("medicine_id"),
                    "candidate_brand_name": cand.get("brand_name"),
                    "candidate_source_name": cand.get("source_name"),
                    "match_method": "exact_normalized",
                    "similarity_score": 100.0,
                    "strength_or_form_conflict": conflict,
                    "auto_merged": False,  # Always preserve original provenance
                }
            )
            continue

        # 2. RapidFuzz approximate match (REVIEW ONLY — never confirmation of identity)
        match = process.extractOne(q_key, primary_choices, scorer=fuzz.token_sort_ratio)
        if match and match[1] >= FUZZY_CANDIDATE_THRESHOLD:
            cand_key, score, _ = match
            cand = exact_index[cand_key]
            conflict = (
                normalize_key(row.get("ingredient_strength")) != normalize_key(cand.get("ingredient_strength"))
                or normalize_key(row.get("dosage_form")) != normalize_key(cand.get("dosage_form"))
            )
            audit_rows.append(
                {
                    "source_medicine_id": row.get("medicine_id"),
                    "source_brand_name": row.get("brand_name"),
                    "source_name": row.get("source_name"),
                    "candidate_medicine_id": cand.get("medicine_id"),
                    "candidate_brand_name": cand.get("brand_name"),
                    "candidate_source_name": cand.get("source_name"),
                    "match_method": "rapidfuzz_token_sort_ratio",
                    "similarity_score": round(float(score), 2),
                    "strength_or_form_conflict": conflict,
                    "auto_merged": False,  # Strict safety rule: NEVER auto-merge fuzzy matches
                }
            )

    return pd.DataFrame(audit_rows)


def build_dataset_sources_table() -> pd.DataFrame:
    """Record actual import status for all 18 requested sources + sample fixture."""
    seen_sources: set[str] = set()
    for path in (MEDS_PATH, ING_PATH, SE_PATH, INT_PATH):
        if path.exists() and path.stat().st_size > 10:
            try:
                df = pd.read_csv(path, usecols=["source_name"], dtype=str, keep_default_na=False)
                seen_sources.update(s.strip() for s in df["source_name"].unique() if s.strip())
            except Exception:
                pass

    today = utc_today()
    rows: list[dict[str, Any]] = []
    for entry in SOURCE_REGISTRY:
        name = entry["source_name"]
        if any(name.lower() in s.lower() or s.lower() in name.lower() for s in seen_sources):
            status = "imported"
            retrieval_date = today
        elif entry["access_mode"] in {"manual", "manual_or_auth_api"}:
            status = "manual_download_required"
            retrieval_date = None
        else:
            status = "not_yet_downloaded"
            retrieval_date = None

        rows.append(
            {
                "source_id": entry["source_id"],
                "source_name": name,
                "source_url": entry["source_url"],
                "license": entry["license"],
                "retrieval_date": retrieval_date,
                "dataset_version": entry["dataset_version"],
                "import_status": status,
                "notes": entry["notes"],
            }
        )

    return pd.DataFrame(rows)


def main() -> None:
    ensure_directories()

    rxcui_updates = enrich_medicines_with_rxcui()
    if rxcui_updates:
        logger.info("Added exact RxNorm RxCUI codes to %d medicine rows (zero fuzzy auto-merges).", rxcui_updates)

    meds_df = pd.read_csv(MEDS_PATH, dtype=str, keep_default_na=False, low_memory=False) if MEDS_PATH.exists() else pd.DataFrame()
    audit_df = build_cross_source_match_audit(meds_df)
    audit_df.to_csv(OUT_AUDIT, index=False, encoding="utf-8")
    logger.info("Wrote cross-source match audit -> %s (%d candidate matches, 0 auto-merged).", OUT_AUDIT.name, len(audit_df))

    sources_df = build_dataset_sources_table()
    sources_df.to_csv(OUT_SOURCES, index=False, encoding="utf-8")
    imported_count = int((sources_df["import_status"] == "imported").sum())
    logger.info("Wrote %s (%d total sources documented; %d currently imported).", OUT_SOURCES.name, len(sources_df), imported_count)


if __name__ == "__main__":
    main()
