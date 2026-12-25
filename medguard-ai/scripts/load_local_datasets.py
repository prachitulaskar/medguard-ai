"""
Script 2: load_local_datasets.py
Scans datasets/raw/manual/ (plus datasets/raw/downloaded/ and optional sample/)
and loads CSV, TSV, TSV.GZ, JSON, and Excel (.xlsx) files into standardized
intermediate staging CSVs inside datasets/processed/staging/.

Zero authentication bypass: drop manually downloaded files from Kaggle,
Hugging Face, DrugCentral, DrugBank, onSIDES, SIDER, TWOSIDES/OFFSIDES,
WHO ATC, or ABDM into datasets/raw/manual/.

Run from medguard-ai/:
    python scripts/load_local_datasets.py
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, Optional

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    RAW_DOWNLOADED_DIR,
    RAW_MANUAL_DIR,
    RAW_SAMPLE_DIR,
    SAMPLE_SOURCE_NAME,
    clean_text,
    ensure_directories,
    get_logger,
    utc_today,
)

logger = get_logger("load_local_datasets")

STAGING_DIR = PROCESSED_DIR / "staging"

# Flexible column aliases so different CSV/Excel sources load cleanly without editing code
MEDICINE_COLUMN_MAP: dict[str, list[str]] = {
    "source_record_id": ["id", "medicine_id", "source_record_id", "drug_id", "ndc"],
    "brand_name": ["brand_name", "name", "medicine name", "medicine_name", "product_name", "brand"],
    "generic_name": ["generic_name", "generic", "salt", "inn_name", "active_ingredient"],
    "short_composition1": ["short_composition1", "composition1", "composition", "active_ingredients"],
    "short_composition2": ["short_composition2", "composition2"],
    "ingredient_strength": ["ingredient_strength", "strength", "dosage"],
    "dosage_form": ["dosage_form", "form", "route_form"],
    "manufacturer": ["manufacturer", "manufacturer_name", "company", "labeler_name"],
    "pack_size": ["pack_size", "pack_size_label", "packaging"],
    "price": ["price", "price(₹)", "price_inr", "mrp"],
    "prescription_status": ["prescription_status", "rx_otc", "schedule"],
    "therapeutic_category": ["therapeutic_category", "type", "class", "category", "therapeutic_class"],
    "rxnorm_rxcui": ["rxnorm_rxcui", "rxcui"],
    "atc_code": ["atc_code", "atc"],
    "discontinued_status": ["discontinued_status", "is_discontinued", "discontinued"],
}

SOURCE_BY_FILENAME_HINT: list[tuple[str, str]] = [
    ("indian_medicine_data", "Indian Medicine Dataset (junioralive)"),
    ("a_z_medicines", "A-Z Medicines Dataset of India (Kaggle)"),
    ("medicinenutri", "Medicine Compositions India (medicinenutri)"),
    ("medicine_details", "Hugging Face Medicine Details (MattBastar)"),
    ("drugcentral", "DrugCentral"),
    ("drugbank", "DrugBank"),
    ("onsides", "onSIDES (Tatonetti Lab)"),
    ("twosides", "TWOSIDES / OFFSIDES (Tatonetti Lab)"),
    ("offsides", "TWOSIDES / OFFSIDES (Tatonetti Lab)"),
    ("sider", "SIDER (Side Effect Resource)"),
    ("faers", "openFDA FAERS (Adverse Events)"),
    ("openfda_label", "openFDA Drug Label API"),
    ("abdm", "ABDM Drug Registry (India)"),
    ("kegg", "KEGG Drug"),
    ("atc", "WHO ATC/DDD Classification"),
    ("sample_", SAMPLE_SOURCE_NAME),
]


def detect_source_name(path: Path, default_name: str) -> str:
    """Infer dataset provenance from filename or folder."""
    lower = path.name.lower()
    for hint, source in SOURCE_BY_FILENAME_HINT:
        if hint in lower:
            return source
    return default_name


def read_tabular_file(path: Path) -> Optional[pd.DataFrame]:
    """Read CSV, TSV, TSV.GZ, JSON, or Excel safely as strings to preserve IDs/leading zeros."""
    suffix = path.name.lower()
    try:
        if suffix.endswith(".csv") or suffix.endswith(".csv.gz"):
            return pd.read_csv(path, dtype=str, keep_default_na=False, low_memory=False)
        if suffix.endswith(".tsv") or suffix.endswith(".tsv.gz"):
            return pd.read_csv(path, sep="\t", dtype=str, keep_default_na=False, low_memory=False)
        if suffix.endswith(".json"):
            data = pd.read_json(path, dtype=str)
            return data if isinstance(data, pd.DataFrame) else None
        if suffix.endswith(".xlsx") or suffix.endswith(".xls"):
            return pd.read_excel(path, dtype=str, keep_default_na=False)
    except Exception as exc:
        logger.warning("Failed to read %s: %s", path.name, exc)
    return None


def pick_column(df: pd.DataFrame, candidates: list[str]) -> Optional[str]:
    """Return the first matching column name (case-insensitive)."""
    lookup = {col.strip().lower(): col for col in df.columns}
    for cand in candidates:
        if cand.lower() in lookup:
            return lookup[cand.lower()]
    return None


def normalize_medicines_frame(df: pd.DataFrame, source_name: str) -> pd.DataFrame:
    """Map diverse source columns to MedGuard AI's staging medicine columns."""
    out = pd.DataFrame(index=df.index)
    for target, candidates in MEDICINE_COLUMN_MAP.items():
        col = pick_column(df, candidates)
        out[target] = df[col].apply(clean_text) if col else None

    # Combine short_composition1 + short_composition2 cleanly when present
    if "active_ingredients" not in out.columns:
        comp1 = out.get("short_composition1")
        comp2 = out.get("short_composition2")
        combined = []
        for c1, c2 in zip(comp1, comp2):
            parts = [p for p in (c1, c2) if p]
            combined.append(" + ".join(parts) if parts else None)
        out["active_ingredients"] = combined

    out = out.drop(columns=["short_composition1", "short_composition2"], errors="ignore")
    out["source_name"] = source_name
    out["last_updated"] = utc_today()
    out = out[out["brand_name"].notna()]
    return out


def load_sider_files(download_dir: Path) -> pd.DataFrame:
    """Parse SIDER meddra_all_se.tsv.gz + drug_names.tsv if both are downloaded."""
    se_path = download_dir / "sider_meddra_all_se.tsv.gz"
    names_path = download_dir / "sider_drug_names.tsv"
    if not se_path.exists():
        se_path = RAW_MANUAL_DIR / "meddra_all_se.tsv.gz"
    if not names_path.exists():
        names_path = RAW_MANUAL_DIR / "drug_names.tsv"
    if not se_path.exists():
        return pd.DataFrame()

    logger.info("Parsing SIDER side-effect file: %s", se_path.name)
    se_cols = ["stitch_flat", "stitch_stereo", "umls_label", "meddra_type", "umls_meddra", "side_effect_name"]
    se_df = pd.read_csv(se_path, sep="\t", names=se_cols, dtype=str, keep_default_na=False)
    # Keep preferred terms (PT) to avoid duplicate LLT variants when available
    if "meddra_type" in se_df.columns and (se_df["meddra_type"] == "PT").any():
        se_df = se_df[se_df["meddra_type"] == "PT"]

    name_map: dict[str, str] = {}
    if names_path.exists():
        names_df = pd.read_csv(names_path, sep="\t", names=["stitch_flat", "drug_name"], dtype=str, keep_default_na=False)
        name_map = dict(zip(names_df["stitch_flat"], names_df["drug_name"]))

    se_df["ingredient_name"] = se_df["stitch_flat"].map(name_map)
    se_df = se_df[se_df["ingredient_name"].notna() & (se_df["side_effect_name"].str.strip() != "")]

    # Deduplicate (ingredient, side_effect) pairs cleanly
    se_df = se_df.drop_duplicates(subset=["ingredient_name", "side_effect_name"]).head(50000)

    return pd.DataFrame(
        {
            "ingredient_name": se_df["ingredient_name"],
            "side_effect_name": se_df["side_effect_name"],
            "frequency": None,
            "evidence_type": "regulatory_label",
            "source_name": "SIDER (Side Effect Resource)",
            "source_record_id": se_df["stitch_flat"] + ":" + se_df["umls_meddra"],
        }
    )


def classify_table(df: pd.DataFrame, path: Path) -> str:
    """Identify which entity type a local file represents."""
    cols = {c.strip().lower() for c in df.columns}
    lower_name = path.name.lower()

    if "side_effect_name" in cols or "side_effects" in lower_name or "faers" in lower_name or "onsides" in lower_name:
        return "side_effects"
    if ("ingredient_1" in cols and "ingredient_2" in cols) or "interaction" in lower_name or "twosides" in lower_name:
        return "interactions"
    if ("chemical_formula" in cols or "pubchem_cid" in cols or "smiles" in cols) and "brand_name" not in cols:
        return "ingredients"
    return "medicines"


def main() -> None:
    ensure_directories()
    STAGING_DIR.mkdir(parents=True, exist_ok=True)

    include_sample = os.getenv("MEDGUARD_INCLUDE_SAMPLE_DATA", "true").strip().lower() == "true"

    med_frames: list[pd.DataFrame] = []
    ing_frames: list[pd.DataFrame] = []
    se_frames: list[pd.DataFrame] = []
    int_frames: list[pd.DataFrame] = []

    folders: list[tuple[Path, str]] = [
        (RAW_MANUAL_DIR, "Manual Local Dataset"),
        (RAW_DOWNLOADED_DIR, "Downloaded Public Dataset"),
    ]
    api_dir = RAW_DOWNLOADED_DIR / "api_snapshots"
    if api_dir.exists():
        folders.append((api_dir, "Public REST API Snapshot"))
    if include_sample:
        folders.append((RAW_SAMPLE_DIR, SAMPLE_SOURCE_NAME))
        logger.info("Sample test data ENABLED (marked '%s' — NOT real clinical evidence).", SAMPLE_SOURCE_NAME)
    else:
        logger.info("Sample test data DISABLED via MEDGUARD_INCLUDE_SAMPLE_DATA=false.")

    supported_ext = (".csv", ".csv.gz", ".tsv", ".tsv.gz", ".json", ".xlsx", ".xls")

    for folder, fallback_source in folders:
        if not folder.exists():
            continue
        for file_path in sorted(folder.iterdir()):
            if not file_path.is_file():
                continue
            low = file_path.name.lower()
            if not low.endswith(supported_ext):
                continue
            # Handled separately by load_sider_files()
            if low.startswith("sider_") or low in {"meddra_all_se.tsv.gz", "drug_names.tsv"}:
                continue
            if low.endswith("_manifest.json") or low == "ingredient_api_enrichment.json":
                continue

            df = read_tabular_file(file_path)
            if df is None or df.empty:
                logger.warning("Skipping empty/unreadable file: %s", file_path.name)
                continue

            source_name = detect_source_name(file_path, fallback_source)
            table_type = classify_table(df, file_path)
            logger.info("Loaded %-42s | rows=%7d | type=%-12s | source=%s", file_path.name, len(df), table_type, source_name)

            if table_type == "medicines":
                med_frames.append(normalize_medicines_frame(df, source_name))
            elif table_type == "ingredients":
                df = df.copy()
                df["source_name"] = df.get("source_name", pd.Series([source_name] * len(df))).replace("", source_name)
                ing_frames.append(df)
            elif table_type == "side_effects":
                df = df.copy()
                if "source_name" not in df.columns:
                    df["source_name"] = source_name
                if "evidence_type" not in df.columns:
                    # Conservative default: statistical/unknown files are marked research_association
                    df["evidence_type"] = "spontaneous_report_faers" if "faers" in low else "research_association"
                se_frames.append(df)
            elif table_type == "interactions":
                df = df.copy()
                if "source_name" not in df.columns:
                    df["source_name"] = source_name
                if "evidence_level" not in df.columns:
                    df["evidence_level"] = "research_association"
                int_frames.append(df)

    # Parse SIDER TSV files if downloaded
    sider_df = load_sider_files(RAW_DOWNLOADED_DIR)
    if not sider_df.empty:
        se_frames.append(sider_df)
        logger.info("Parsed %d SIDER side-effect rows.", len(sider_df))

    # Write staging files (safe overwrite so reruns never create duplicates)
    def save_staging(frames: list[pd.DataFrame], filename: str) -> int:
        out_path = STAGING_DIR / filename
        if frames:
            combined = pd.concat(frames, ignore_index=True)
            combined.to_csv(out_path, index=False, encoding="utf-8")
            logger.info("Wrote staging file %-30s (%d rows)", filename, len(combined))
            return len(combined)
        pd.DataFrame().to_csv(out_path, index=False, encoding="utf-8")
        logger.info("No records found for %s (wrote empty staging marker).", filename)
        return 0

    save_staging(med_frames, "medicines_raw.csv")
    save_staging(ing_frames, "ingredients_raw.csv")
    save_staging(se_frames, "side_effects_raw.csv")
    save_staging(int_frames, "interactions_raw.csv")


if __name__ == "__main__":
    main()
