"""
Script 3: clean_medicines.py
Cleans medicine brand names, extracts active ingredients, strengths, dosage forms,
prices, and discontinued flags, and removes TRUE duplicates while preserving
legitimate different strengths and dosage forms.

Safe to rerun — writes deterministic SHA-based medicine_id values.

Run from medguard-ai/:
    python scripts/clean_medicines.py
"""

from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    clean_text,
    ensure_directories,
    get_logger,
    infer_dosage_form,
    normalize_key,
    parse_bool_nullable,
    parse_composition_part,
    parse_price,
    utc_today,
)

logger = get_logger("clean_medicines")

STAGING_PATH = PROCESSED_DIR / "staging" / "medicines_raw.csv"
OUTPUT_PATH = PROCESSED_DIR / "medicines_cleaned.csv"

MEDICINE_COLUMNS = [
    "medicine_id",
    "brand_name",
    "generic_name",
    "active_ingredients",
    "ingredient_strength",
    "dosage_form",
    "manufacturer",
    "pack_size",
    "price",
    "prescription_status",
    "therapeutic_category",
    "rxnorm_rxcui",
    "atc_code",
    "discontinued_status",
    "source_name",
    "source_record_id",
    "last_updated",
]


def split_active_parts(raw_active: str | None) -> list[str]:
    """Split combined ingredient strings like 'Amoxycillin (500mg) + Clavulanic Acid (125mg)'."""
    if not raw_active:
        return []
    parts = re.split(r"\s*[+;|]\s*", raw_active)
    return [p.strip() for p in parts if p.strip()]


def build_medicine_id(brand_key: str, form: str, strength: str, source_key: str) -> str:
    """Create a stable, repeatable ID so reruns update instead of duplicating."""
    digest = hashlib.sha1(f"{brand_key}|{form}|{strength}|{source_key}".encode("utf-8")).hexdigest()[:12]
    return f"MED_{digest.upper()}"


def extract_strength_summary(active_ingredients: str | None, existing_strength: str | None) -> str | None:
    """Extract combined strength summary without guessing missing values."""
    if clean_text(existing_strength):
        return clean_text(existing_strength)
    parts = split_active_parts(active_ingredients)
    strengths: list[str] = []
    for part in parts:
        _, val, unit = parse_composition_part(part)
        if val:
            strengths.append(f"{val} {unit}".strip() if unit else val)
    return " + ".join(strengths) if strengths else None


def derive_generic_name(existing_generic: str | None, active_ingredients: str | None) -> str | None:
    """Derive generic name purely from listed active ingredients if missing."""
    if clean_text(existing_generic):
        return clean_text(existing_generic)
    parts = split_active_parts(active_ingredients)
    names: list[str] = []
    for part in parts:
        ing_name, _, _ = parse_composition_part(part)
        if ing_name:
            names.append(ing_name)
    return " + ".join(names) if names else None


def main() -> None:
    ensure_directories()

    if not STAGING_PATH.exists() or STAGING_PATH.stat().st_size < 10:
        logger.warning("Staging file %s is missing or empty. Run load_local_datasets.py first.", STAGING_PATH)
        pd.DataFrame(columns=MEDICINE_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        return

    df = pd.read_csv(STAGING_PATH, dtype=str, keep_default_na=False, low_memory=False)
    if df.empty:
        pd.DataFrame(columns=MEDICINE_COLUMNS).to_csv(OUTPUT_PATH, index=False)
        logger.info("No medicine rows to clean.")
        return

    initial_count = len(df)
    logger.info("Cleaning %d raw medicine rows...", initial_count)

    records: list[dict] = []
    today = utc_today()

    for _, row in df.iterrows():
        brand_name = clean_text(row.get("brand_name"))
        if not brand_name:
            continue

        active_raw = clean_text(row.get("active_ingredients"))
        pack_size = clean_text(row.get("pack_size"))
        dosage_form = clean_text(row.get("dosage_form"))
        if dosage_form:
            dosage_form = dosage_form.lower()
        else:
            dosage_form = infer_dosage_form(brand_name, pack_size)

        strength = extract_strength_summary(active_raw, row.get("ingredient_strength"))
        generic_name = derive_generic_name(row.get("generic_name"), active_raw)
        price = parse_price(row.get("price"))
        discontinued = parse_bool_nullable(row.get("discontinued_status"))
        source_name = clean_text(row.get("source_name")) or "unknown_source"
        source_record_id = clean_text(row.get("source_record_id"))

        # Dedupe key strictly keeps different strengths and dosage forms separate!
        brand_key = normalize_key(brand_name)
        form_key = normalize_key(dosage_form)
        strength_key = normalize_key(strength)
        source_key = normalize_key(source_name)

        records.append(
            {
                "medicine_id": build_medicine_id(brand_key, form_key, strength_key, source_key),
                "brand_name": brand_name,
                "generic_name": generic_name,
                "active_ingredients": active_raw,
                "ingredient_strength": strength,
                "dosage_form": dosage_form,
                "manufacturer": clean_text(row.get("manufacturer")),
                "pack_size": pack_size,
                "price": price,
                "prescription_status": clean_text(row.get("prescription_status")),
                "therapeutic_category": clean_text(row.get("therapeutic_category")),
                "rxnorm_rxcui": clean_text(row.get("rxnorm_rxcui")),
                "atc_code": clean_text(row.get("atc_code")),
                "discontinued_status": discontinued,
                "source_name": source_name,
                "source_record_id": source_record_id,
                "last_updated": clean_text(row.get("last_updated")) or today,
            }
        )

    cleaned = pd.DataFrame(records, columns=MEDICINE_COLUMNS)

    # Sort so rows with richer metadata (generic_name, price, manufacturer) are kept first during dedupe
    cleaned["_completeness"] = (
        cleaned["generic_name"].notna().astype(int)
        + cleaned["active_ingredients"].notna().astype(int)
        + cleaned["ingredient_strength"].notna().astype(int)
        + cleaned["dosage_form"].notna().astype(int)
        + cleaned["manufacturer"].notna().astype(int)
        + cleaned["price"].notna().astype(int)
        + cleaned["rxnorm_rxcui"].notna().astype(int)
    )
    cleaned = cleaned.sort_values(by=["_completeness", "brand_name"], ascending=[False, True])
    cleaned = cleaned.drop_duplicates(subset=["medicine_id"], keep="first")
    cleaned = cleaned.drop(columns=["_completeness"]).reset_index(drop=True)

    removed_dupes = initial_count - len(cleaned)
    discontinued_count = int(cleaned["discontinued_status"].fillna(False).sum())

    cleaned.to_csv(OUTPUT_PATH, index=False, encoding="utf-8")
    logger.info(
        "Saved %d cleaned medicines -> %s (removed %d exact duplicates/blanks; %d marked discontinued).",
        len(cleaned),
        OUTPUT_PATH.name,
        removed_dupes,
        discontinued_count,
    )


if __name__ == "__main__":
    main()
