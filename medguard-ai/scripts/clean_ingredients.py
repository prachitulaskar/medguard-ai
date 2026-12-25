"""
Script 4: clean_ingredients.py
Builds a clean, standardized master table of active pharmaceutical ingredients:
  - Extracts unique ingredients from cleaned medicines, raw ingredient files, and API snapshots
  - Standardizes verified INN/USAN synonyms (e.g., acetaminophen -> paracetamol)
  - Preserves PubChem CID, chemical formula, RxNorm RxCUI, and original source_name
  - Generates normalized medicine_ingredients.csv junction table

Run from medguard-ai/:
    python scripts/clean_ingredients.py
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    INGREDIENT_SYNONYMS,
    PROCESSED_DIR,
    RAW_DOWNLOADED_DIR,
    canonicalize_ingredient,
    clean_text,
    ensure_directories,
    get_logger,
    parse_composition_part,
)

logger = get_logger("clean_ingredients")

MEDS_PATH = PROCESSED_DIR / "medicines_cleaned.csv"
RAW_ING_PATH = PROCESSED_DIR / "staging" / "ingredients_raw.csv"
API_JSON_PATH = RAW_DOWNLOADED_DIR / "api_snapshots" / "ingredient_api_enrichment.json"

OUT_INGREDIENTS = PROCESSED_DIR / "ingredients_cleaned.csv"
OUT_LINKS = PROCESSED_DIR / "medicine_ingredients.csv"

ING_COLUMNS = [
    "ingredient_id",
    "ingredient_name",
    "synonyms",
    "chemical_formula",
    "pubchem_cid",
    "rxnorm_rxcui",
    "source_name",
]

LINK_COLUMNS = [
    "medicine_id",
    "ingredient_id",
    "ingredient_strength",
    "strength_unit",
]


def build_ingredient_id(canonical_name: str) -> str:
    """Stable ID based on canonical lowercased ingredient name."""
    digest = hashlib.sha1(canonical_name.encode("utf-8")).hexdigest()[:12]
    return f"ING_{digest.upper()}"


def merge_synonyms(existing: set[str], new_items: list[str]) -> set[str]:
    for item in new_items:
        cleaned = clean_text(item)
        if cleaned:
            existing.add(cleaned)
    return existing


def main() -> None:
    ensure_directories()

    catalog: dict[str, dict[str, Any]] = {}

    def upsert_ingredient(
        raw_name: str | None,
        source_name: str,
        synonyms: list[str] | None = None,
        formula: str | None = None,
        pubchem_cid: str | None = None,
        rxnorm_rxcui: str | None = None,
    ) -> str | None:
        cleaned_raw = clean_text(raw_name)
        if not cleaned_raw:
            return None
        canon = canonicalize_ingredient(cleaned_raw)
        if not canon:
            return None

        if canon not in catalog:
            catalog[canon] = {
                "ingredient_id": build_ingredient_id(canon),
                "ingredient_name": canon.title(),
                "synonyms": set(),
                "chemical_formula": None,
                "pubchem_cid": None,
                "rxnorm_rxcui": None,
                "source_name": source_name,
            }

        entry = catalog[canon]
        # Record raw spelling variant as synonym if it differs from canonical display
        if cleaned_raw.lower() != canon.lower():
            entry["synonyms"].add(cleaned_raw)
        if synonyms:
            merge_synonyms(entry["synonyms"], synonyms)
        if clean_text(formula) and not entry["chemical_formula"]:
            entry["chemical_formula"] = clean_text(formula)
        if clean_text(pubchem_cid) and not entry["pubchem_cid"]:
            entry["pubchem_cid"] = clean_text(pubchem_cid)
        if clean_text(rxnorm_rxcui) and not entry["rxnorm_rxcui"]:
            entry["rxnorm_rxcui"] = clean_text(rxnorm_rxcui)
        return entry["ingredient_id"]

    # 1. Load staging ingredients (e.g., sample or DrugCentral/manual files)
    if RAW_ING_PATH.exists() and RAW_ING_PATH.stat().st_size > 10:
        ing_df = pd.read_csv(RAW_ING_PATH, dtype=str, keep_default_na=False)
        for _, row in ing_df.iterrows():
            syns_raw = clean_text(row.get("synonyms")) or ""
            syns = [s.strip() for s in re.split(r"[;|,]", syns_raw) if s.strip()]
            upsert_ingredient(
                raw_name=row.get("ingredient_name"),
                source_name=clean_text(row.get("source_name")) or "ingredients_raw",
                synonyms=syns,
                formula=row.get("chemical_formula"),
                pubchem_cid=row.get("pubchem_cid"),
                rxnorm_rxcui=row.get("rxnorm_rxcui"),
            )

    # 2. Enrich with verified API snapshots (RxNorm, PubChem, ChEMBL)
    if API_JSON_PATH.exists():
        try:
            api_records = json.loads(API_JSON_PATH.read_text(encoding="utf-8"))
            for rec in api_records:
                syns_raw = rec.get("chembl_synonyms") or ""
                syns = [s.strip() for s in syns_raw.split(";") if s.strip()]
                upsert_ingredient(
                    raw_name=rec.get("ingredient_name"),
                    source_name="RxNorm/PubChem/ChEMBL API",
                    synonyms=syns,
                    formula=rec.get("chemical_formula"),
                    pubchem_cid=rec.get("pubchem_cid"),
                    rxnorm_rxcui=rec.get("rxnorm_rxcui"),
                )
        except Exception as exc:
            logger.warning("Could not parse API enrichment JSON: %s", exc)

    # 3. Extract active ingredients from medicines_cleaned.csv and build junction links
    links: dict[tuple[str, str], dict[str, Any]] = {}
    if MEDS_PATH.exists() and MEDS_PATH.stat().st_size > 10:
        meds_df = pd.read_csv(MEDS_PATH, dtype=str, keep_default_na=False, low_memory=False)
        logger.info("Extracting ingredients & strengths from %d cleaned medicines...", len(meds_df))

        for _, row in meds_df.iterrows():
            med_id = clean_text(row.get("medicine_id"))
            active_raw = clean_text(row.get("active_ingredients")) or clean_text(row.get("generic_name"))
            source_name = clean_text(row.get("source_name")) or "medicines_cleaned"
            if not med_id or not active_raw:
                continue

            parts = [p.strip() for p in re.split(r"\s*[+;|]\s*", active_raw) if p.strip()]
            for part in parts:
                raw_name, val, unit = parse_composition_part(part)
                ing_id = upsert_ingredient(raw_name=raw_name, source_name=source_name)
                if ing_id:
                    key = (med_id, ing_id)
                    if key not in links or (not links[key]["ingredient_strength"] and val):
                        links[key] = {
                            "medicine_id": med_id,
                            "ingredient_id": ing_id,
                            "ingredient_strength": val,
                            "strength_unit": unit,
                        }

    # Add curated INN/USAN synonyms so lookup stays accurate even offline
    for alias, canon in INGREDIENT_SYNONYMS.items():
        if canon in catalog:
            catalog[canon]["synonyms"].add(alias.title())

    # Convert to clean DataFrames
    ing_rows = [
        {
            "ingredient_id": e["ingredient_id"],
            "ingredient_name": e["ingredient_name"],
            "synonyms": "; ".join(sorted(e["synonyms"], key=str.lower)) if e["synonyms"] else None,
            "chemical_formula": e["chemical_formula"],
            "pubchem_cid": e["pubchem_cid"],
            "rxnorm_rxcui": e["rxnorm_rxcui"],
            "source_name": e["source_name"],
        }
        for e in catalog.values()
    ]

    ing_out = pd.DataFrame(ing_rows, columns=ING_COLUMNS)
    if not ing_out.empty:
        ing_out = ing_out.sort_values(by="ingredient_name").reset_index(drop=True)
    ing_out.to_csv(OUT_INGREDIENTS, index=False, encoding="utf-8")

    links_out = pd.DataFrame(list(links.values()), columns=LINK_COLUMNS)
    links_out.to_csv(OUT_LINKS, index=False, encoding="utf-8")

    logger.info(
        "Saved %d unique ingredients -> %s | %d medicine-ingredient links -> %s",
        len(ing_out),
        OUT_INGREDIENTS.name,
        len(links_out),
        OUT_LINKS.name,
    )


if __name__ == "__main__":
    main()
