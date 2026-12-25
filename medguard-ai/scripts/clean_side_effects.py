"""
Script 5: clean_side_effects.py
Cleans side-effect records from SIDER, openFDA Drug Label, openFDA FAERS,
onSIDES, or manual CSV files.

SAFETY RULE:
  - Preserves evidence_type explicitly:
      * regulatory_label         -> FDA/DailyMed/SIDER package insert text
      * spontaneous_report_faers -> FAERS adverse event reports (NOT proof of causation)
      * research_association     -> Statistical mining (e.g., OFFSIDES)
      * sample_test_only         -> Synthetic fixture for pipeline testing
  - Never upgrades a spontaneous report or statistical association to confirmed causation.

Run from medguard-ai/:
    python scripts/clean_side_effects.py
"""

from __future__ import annotations

import hashlib
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    canonicalize_ingredient,
    clean_text,
    ensure_directories,
    get_logger,
    normalize_key,
)

logger = get_logger("clean_side_effects")

STAGING_PATH = PROCESSED_DIR / "staging" / "side_effects_raw.csv"
ING_PATH = PROCESSED_DIR / "ingredients_cleaned.csv"
OUTPUT_PATH = PROCESSED_DIR / "side_effects_cleaned.csv"

VALID_EVIDENCE_TYPES = {
    "regulatory_label",
    "clinical_curated",
    "spontaneous_report_faers",
    "research_association",
    "sample_test_only",
}

SE_COLUMNS = [
    "side_effect_id",
    "ingredient_id",
    "side_effect_name",
    "frequency",
    "evidence_type",
    "source_name",
    "source_record_id",
]


def load_ingredient_lookup() -> dict[str, str]:
    """Map canonical lowercase ingredient name (and synonyms) -> ingredient_id."""
    lookup: dict[str, str] = {}
    if not ING_PATH.exists() or ING_PATH.stat().st_size < 10:
        return lookup
    df = pd.read_csv(ING_PATH, dtype=str, keep_default_na=False)
    for _, row in df.iterrows():
        ing_id = clean_text(row.get("ingredient_id"))
        ing_name = canonicalize_ingredient(row.get("ingredient_name"))
        if ing_id and ing_name:
            lookup[ing_name] = ing_id
            syns = clean_text(row.get("synonyms")) or ""
            for syn in syns.split(";"):
                s_canon = canonicalize_ingredient(syn)
                if s_canon and s_canon not in lookup:
                    lookup[s_canon] = ing_id
    return lookup


def build_side_effect_id(ing_id: str | None, se_name: str, source_name: str, evidence_type: str) -> str:
    raw = f"{ing_id or 'UNLINKED'}|{normalize_key(se_name)}|{normalize_key(source_name)}|{evidence_type}"
    return f"SE_{hashlib.sha1(raw.encode('utf-8')).hexdigest()[:12].upper()}"


def main() -> None:
    ensure_directories()

    if not STAGING_PATH.exists() or STAGING_PATH.stat().st_size < 10:
        pd.DataFrame(columns=SE_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        logger.info("No side-effect staging rows found.")
        return

    df = pd.read_csv(STAGING_PATH, dtype=str, keep_default_na=False, low_memory=False)
    if df.empty:
        pd.DataFrame(columns=SE_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        return

    ing_lookup = load_ingredient_lookup()
    records: list[dict] = []

    for _, row in df.iterrows():
        se_name = clean_text(row.get("side_effect_name"))
        if not se_name:
            continue

        ing_raw = clean_text(row.get("ingredient_name"))
        ing_id = clean_text(row.get("ingredient_id"))
        if not ing_id and ing_raw:
            canon = canonicalize_ingredient(ing_raw)
            if canon:
                ing_id = ing_lookup.get(canon)

        source_name = clean_text(row.get("source_name")) or "unknown_source"
        evidence_type = (clean_text(row.get("evidence_type")) or "research_association").lower()
        if evidence_type not in VALID_EVIDENCE_TYPES:
            evidence_type = "research_association"

        # Auto-enforce FAERS non-causation labeling regardless of input CSV
        if "faers" in source_name.lower():
            evidence_type = "spontaneous_report_faers"

        records.append(
            {
                "side_effect_id": build_side_effect_id(ing_id, se_name, source_name, evidence_type),
                "ingredient_id": ing_id,
                "side_effect_name": se_name[:300],
                "frequency": clean_text(row.get("frequency")),
                "evidence_type": evidence_type,
                "source_name": source_name,
                "source_record_id": clean_text(row.get("source_record_id")),
            }
        )

    cleaned = pd.DataFrame(records, columns=SE_COLUMNS)
    cleaned = cleaned.drop_duplicates(subset=["side_effect_id"], keep="first").reset_index(drop=True)
    cleaned.to_csv(OUTPUT_PATH, index=False, encoding="utf-8")

    linked_count = int(cleaned["ingredient_id"].notna().sum())
    logger.info(
        "Saved %d side-effect rows -> %s (%d linked to ingredients, %d unlinked).",
        len(cleaned),
        OUTPUT_PATH.name,
        linked_count,
        len(cleaned) - linked_count,
    )


if __name__ == "__main__":
    main()
