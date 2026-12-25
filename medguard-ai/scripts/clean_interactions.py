"""
Script 6: clean_interactions.py
Cleans drug-drug interaction datasets (e.g., DrugBank licensed exports,
TWOSIDES statistical associations, or manual research files).

SAFETY RULE:
  - Always preserves evidence_level to clearly separate confirmed/curated
    interactions from research associations (e.g., TWOSIDES/OFFSIDES).
  - Normalizes ingredient pair ordering alphabetically so (A, B) and (B, A)
    from the same source are not duplicated.
  - Never invents interaction descriptions or severities.

Run from medguard-ai/:
    python scripts/clean_interactions.py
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

logger = get_logger("clean_interactions")

STAGING_PATH = PROCESSED_DIR / "staging" / "interactions_raw.csv"
OUTPUT_PATH = PROCESSED_DIR / "drug_interactions_cleaned.csv"

VALID_SEVERITIES = {"minor", "moderate", "major", "high", "contraindicated"}
VALID_EVIDENCE_LEVELS = {
    "confirmed_label",
    "clinical_curated",
    "research_association",
    "sample_test_only",
}

INT_COLUMNS = [
    "interaction_id",
    "ingredient_1",
    "ingredient_2",
    "interaction_description",
    "severity",
    "evidence_level",
    "source_name",
    "source_record_id",
]


def build_interaction_id(ing1: str, ing2: str, source_name: str, record_id: str | None) -> str:
    raw = f"{ing1}|{ing2}|{normalize_key(source_name)}|{record_id or ''}"
    return f"INT_{hashlib.sha1(raw.encode('utf-8')).hexdigest()[:12].upper()}"


def main() -> None:
    ensure_directories()

    if not STAGING_PATH.exists() or STAGING_PATH.stat().st_size < 10:
        pd.DataFrame(columns=INT_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        logger.info("No drug interaction staging rows found.")
        return

    df = pd.read_csv(STAGING_PATH, dtype=str, keep_default_na=False, low_memory=False)
    if df.empty:
        pd.DataFrame(columns=INT_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        return

    records: list[dict] = []
    for _, row in df.iterrows():
        i1 = canonicalize_ingredient(row.get("ingredient_1"))
        i2 = canonicalize_ingredient(row.get("ingredient_2"))
        desc = clean_text(row.get("interaction_description"))
        if not i1 or not i2 or not desc:
            continue

        # Sort pair alphabetically so (warfarin, ibuprofen) == (ibuprofen, warfarin)
        ing_a, ing_b = sorted([i1, i2])

        severity = (clean_text(row.get("severity")) or "").lower() or None
        if severity and severity not in VALID_SEVERITIES:
            severity = None

        source_name = clean_text(row.get("source_name")) or "unknown_source"
        evidence_level = (clean_text(row.get("evidence_level")) or "research_association").lower()
        if evidence_level not in VALID_EVIDENCE_LEVELS:
            evidence_level = "research_association"

        # Enforce statistical-association safety tag for TWOSIDES/OFFSIDES
        low_src = source_name.lower()
        if "twosides" in low_src or "offsides" in low_src:
            evidence_level = "research_association"

        record_id = clean_text(row.get("source_record_id"))

        records.append(
            {
                "interaction_id": build_interaction_id(ing_a, ing_b, source_name, record_id),
                "ingredient_1": ing_a.title(),
                "ingredient_2": ing_b.title(),
                "interaction_description": desc,
                "severity": severity,
                "evidence_level": evidence_level,
                "source_name": source_name,
                "source_record_id": record_id,
            }
        )

    cleaned = pd.DataFrame(records, columns=INT_COLUMNS)
    cleaned = cleaned.drop_duplicates(subset=["interaction_id"], keep="first").reset_index(drop=True)
    cleaned.to_csv(OUTPUT_PATH, index=False, encoding="utf-8")

    research_count = int((cleaned["evidence_level"] == "research_association").sum())
    logger.info(
        "Saved %d interaction rows -> %s (%d marked research_association, %d other levels).",
        len(cleaned),
        OUTPUT_PATH.name,
        research_count,
        len(cleaned) - research_count,
    )


if __name__ == "__main__":
    main()
