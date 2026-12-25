"""
MedGuard AI — Comprehensive Medicine Database Cleaning & SQLite Integration Pipeline
===================================================================================

Covers all 9 phases requested for the Indian Medicine Dataset (255,517 raw rows
across junioralive CSV, MedicineNutri CSV, and the 165 curated seed records):

  Phase 1: Data Profiling (exact counts before & after cleaning)
  Phase 2: Text Cleaning (trim, collapse spaces, clean Unicode dashes/symbols,
           smart capitalization, preserve originals, conservative salt spellings)
  Phase 3: Duplicate Detection (exact full-row, same-brand, shared composition,
           and spelling variations using RapidFuzz — NEVER auto-merges rows with
           different strength, manufacturer, ingredient, dosage form, or release type)
  Phase 4: Strength Normalization (0.5 g -> 500 mg, 1000 mcg -> 1 mg, 5 ml kept
           distinct from 5 mg, combination strengths preserved as "500 mg + 125 mg")
  Phase 5: Dosage Form Cleaning (Tab->Tablet, Cap->Capsule, Syp->Syrup,
           Inj->Injection, Susp->Suspension; preserves SR/XR/ER/CR/DT/MD release_type)
  Phase 6: Missing Values (never guesses names/ingredients/manufacturers; keeps
           unavailable values NULL; routes incomplete rows to review files)
  Phase 7: Medicine Validation (checks all core fields; never claims clinical
           identity verification without checking an authoritative registry)
  Phase 8: Generates all 8 output files under medguard-ai/datasets/cleaned/
  Phase 9: Repeatable, idempotent SQLite integration into database/medguard.db
           using SQLAlchemy (with stdlib sqlite3 fallback if optional packages
           are not installed in the current environment)

SAFETY GUARANTEE:
  - Never modifies or deletes original files in server/data/.
  - Always writes medicines_original_backup.csv FIRST before cleaning.

Run from project root (or inside medguard-ai/):
    python medguard-ai/scripts/comprehensive_data_cleaning.py
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

# ---------------------------------------------------------------------------
# Optional third-party libraries (recommended on Windows via requirements.txt)
# Falls back cleanly to Python standard library when absent.
# ---------------------------------------------------------------------------
try:
    import pandas as pd  # type: ignore

    HAS_PANDAS = True
except ImportError:
    pd = None
    HAS_PANDAS = False

try:
    import numpy as np  # type: ignore

    HAS_NUMPY = True
except ImportError:
    np = None
    HAS_NUMPY = False

try:
    from rapidfuzz import fuzz as rf_fuzz  # type: ignore

    HAS_RAPIDFUZZ = True
except ImportError:
    rf_fuzz = None
    HAS_RAPIDFUZZ = False

try:
    import sqlalchemy as sa  # type: ignore
    from sqlalchemy.dialects.sqlite import insert as sqlite_insert  # type: ignore

    HAS_SQLALCHEMY = True
except ImportError:
    sa = None
    sqlite_insert = None
    HAS_SQLALCHEMY = False


# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
SCRIPT_DIR = Path(__file__).resolve().parent
MEDGUARD_DIR = SCRIPT_DIR.parent
PROJECT_ROOT = MEDGUARD_DIR.parent

RAW_JUNIORALIVE_GZ = PROJECT_ROOT / "server" / "data" / "indian_medicine_data.csv.gz"
RAW_MEDICINENUTRI_GZ = PROJECT_ROOT / "server" / "data" / "medicinenutri_extra.csv.gz"
RAW_SEED_JSON = MEDGUARD_DIR / "datasets" / "raw" / "seed_catalog.json"

OUTPUT_DIR = MEDGUARD_DIR / "datasets" / "cleaned"
DB_PATH = MEDGUARD_DIR / "database" / "medguard.db"

SOURCE_JUNIORALIVE = "Indian Medicine Dataset (junioralive)"
SOURCE_MEDICINENUTRI = "MedicineNutri Brand Compositions India"
SOURCE_SEED = "MedGuard Curated Seed Catalog"

# ---------------------------------------------------------------------------
# Regexes & clinical standardization dictionaries
# ---------------------------------------------------------------------------
UNICODE_HYPHENS = dict.fromkeys(map(ord, "\u2010\u2011\u2012\u2013\u2014\u2212"), "-")
CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")
REPEATED_SPACES_RE = re.compile(r"\s+")
NON_KEY_CHARS_RE = re.compile(r"[^a-z0-9\s]")
STRENGTH_TOKEN_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|gm|g|ml|iu|%)\b", re.IGNORECASE
)
STRENGTH_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(%)")
PRICE_RE = re.compile(r"^-?\d+(?:\.\d+)?$")

# Modified-release / specialized formulation tokens (ALWAYS preserved distinctly)
RELEASE_SUFFIX_RE = re.compile(
    r"\b(sr|xr|er|dr|mr|cr|dt|md|pr|la|xl|tr|ec|ir|odt|fdt|hfa)\b", re.IGNORECASE
)

# Acronyms kept uppercase during title-casing
UPPER_ACRONYMS = {
    "SR", "XR", "ER", "DR", "MR", "CR", "DT", "MD", "PR", "LA", "XL", "TR",
    "EC", "IR", "ODT", "FDT", "IV", "IM", "SC", "IU", "BP", "IP", "USP", "HCl",
    "DS", "LS", "CV", "OZ", "LM", "AM", "PM", "XL", "DX", " Forte", "HFA",
}
UPPER_ACRONYMS_CLEAN = {x.strip().upper(): x.strip() for x in UPPER_ACRONYMS}

# Conservative ingredient spelling normalizations (does NOT change clinical meaning)
INGREDIENT_SYNONYMS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bamoxycillin\b", re.IGNORECASE), "Amoxicillin"),
    (re.compile(r"\bparacetmol\b", re.IGNORECASE), "Paracetamol"),
    (re.compile(r"\bparacetomol\b", re.IGNORECASE), "Paracetamol"),
    (re.compile(r"\bomeprazol\b", re.IGNORECASE), "Omeprazole"),
    (re.compile(r"\bpantoprazol\b", re.IGNORECASE), "Pantoprazole"),
    (re.compile(r"\bazithromycine\b", re.IGNORECASE), "Azithromycin"),
    (re.compile(r"\bciprofloxacine\b", re.IGNORECASE), "Ciprofloxacin"),
    (re.compile(r"\bclopidogril\b", re.IGNORECASE), "Clopidogrel"),
    (re.compile(r"\batorvastatine\b", re.IGNORECASE), "Atorvastatin"),
    (re.compile(r"\brosuvastatine\b", re.IGNORECASE), "Rosuvastatin"),
]

# Ordered dosage-form standardization rules
DOSAGE_FORM_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(eye\s+drops?)\b", re.IGNORECASE), "Eye Drops"),
    (re.compile(r"\b(ear\s+drops?)\b", re.IGNORECASE), "Ear Drops"),
    (re.compile(r"\b(nasal\s+spray)\b", re.IGNORECASE), "Nasal Spray"),
    (re.compile(r"\b(oral\s+susp(?:ension)?)\b", re.IGNORECASE), "Oral Suspension"),
    (re.compile(r"\b(oral\s+sol(?:n|ution)?)\b", re.IGNORECASE), "Oral Solution"),
    (re.compile(r"\b(tablets?|tabs?)\b", re.IGNORECASE), "Tablet"),
    (re.compile(r"\b(capsules?|caps?)\b", re.IGNORECASE), "Capsule"),
    (re.compile(r"\b(syrups?|syps?)\b", re.IGNORECASE), "Syrup"),
    (re.compile(r"\b(suspensions?|susp)\b", re.IGNORECASE), "Suspension"),
    (re.compile(r"\b(injections?|inj|infusions?|vials?|ampoules?)\b", re.IGNORECASE), "Injection"),
    (re.compile(r"\b(drops?|drop)\b", re.IGNORECASE), "Drops"),
    (re.compile(r"\b(creams?)\b", re.IGNORECASE), "Cream"),
    (re.compile(r"\b(ointments?|oint)\b", re.IGNORECASE), "Ointment"),
    (re.compile(r"\b(gels?)\b", re.IGNORECASE), "Gel"),
    (re.compile(r"\b(lotions?)\b", re.IGNORECASE), "Lotion"),
    (re.compile(r"\b(inhalers?|respules?|rotacaps?)\b", re.IGNORECASE), "Inhaler"),
    (re.compile(r"\b(sprays?)\b", re.IGNORECASE), "Spray"),
    (re.compile(r"\b(sachets?)\b", re.IGNORECASE), "Sachet"),
    (re.compile(r"\b(powders?)\b", re.IGNORECASE), "Powder"),
    (re.compile(r"\b(solutions?|soln)\b", re.IGNORECASE), "Solution"),
    (re.compile(r"\b(soap|bar)\b", re.IGNORECASE), "Soap"),
    (re.compile(r"\b(shampoo)\b", re.IGNORECASE), "Shampoo"),
    (re.compile(r"\b(suppositor(?:y|ies))\b", re.IGNORECASE), "Suppository"),
    (re.compile(r"\b(lozenges?)\b", re.IGNORECASE), "Lozenge"),
    (re.compile(r"\b(patches?|patch)\b", re.IGNORECASE), "Patch"),
]

DIRECT_FORM_MAP = {
    "tab": "Tablet",
    "tablet": "Tablet",
    "tablets": "Tablet",
    "cap": "Capsule",
    "capsule": "Capsule",
    "capsules": "Capsule",
    "syp": "Syrup",
    "syrup": "Syrup",
    "inj": "Injection",
    "injection": "Injection",
    "susp": "Suspension",
    "suspension": "Suspension",
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def stable_id(prefix: str, *parts: str) -> str:
    payload = "|".join(p.strip().lower() for p in parts)
    digest = hashlib.sha1(payload.encode("utf-8")).hexdigest()[:14]
    return f"{prefix}_{digest}"


def basic_clean(text: Any) -> str:
    if text is None:
        return ""
    s = str(text).translate(UNICODE_HYPHENS)
    s = CONTROL_CHARS_RE.sub("", s)
    # Remove stray square brackets containing footnote tags only if attached cleanly
    s = s.replace("\u00a0", " ")
    s = REPEATED_SPACES_RE.sub(" ", s).strip()
    return s


def norm_key(text: str) -> str:
    s = basic_clean(text).lower()
    s = NON_KEY_CHARS_RE.sub(" ", s)
    return REPEATED_SPACES_RE.sub(" ", s).strip()


def smart_title_case(text: str) -> str:
    """Standardize capitalization while keeping clinical acronyms (SR, XR, DT, IV, IU) uppercase."""
    cleaned = basic_clean(text)
    if not cleaned:
        return ""
    tokens = cleaned.split(" ")
    out: list[str] = []
    for tok in tokens:
        if not tok:
            continue
        upper = tok.upper()
        # Preserve hyphenated parts individually (e.g. "Pan-D", "Met-SR")
        if "-" in tok:
            parts = tok.split("-")
            fixed_parts = []
            for p in parts:
                pu = p.upper()
                if pu in UPPER_ACRONYMS_CLEAN:
                    fixed_parts.append(UPPER_ACRONYMS_CLEAN[pu])
                elif p.isdigit() or re.match(r"^\d+[a-zA-Z]+$", p):
                    fixed_parts.append(p.lower() if p.lower().endswith(("mg", "ml", "mcg", "gm", "g")) else p)
                elif len(p) <= 2 and p.isalpha():
                    fixed_parts.append(pu)
                else:
                    fixed_parts.append(p[:1].upper() + p[1:].lower() if p.isupper() else p[:1].upper() + p[1:])
            out.append("-".join(fixed_parts))
        elif upper in UPPER_ACRONYMS_CLEAN:
            out.append(UPPER_ACRONYMS_CLEAN[upper])
        elif re.match(r"^\d+(?:\.\d+)?(mg|ml|mcg|gm|g|iu|%)$", tok, re.IGNORECASE):
            m = re.match(r"^(\d+(?:\.\d+)?)(mg|ml|mcg|gm|g|iu|%)$", tok, re.IGNORECASE)
            if m:
                unit = "IU" if m.group(2).lower() == "iu" else m.group(2).lower()
                out.append(f"{m.group(1)}{unit}")
            else:
                out.append(tok)
        elif tok.isupper() and len(tok) > 3:
            out.append(tok[:1].upper() + tok[1:].lower())
        elif tok.islower() and tok.isalpha() and tok not in {"of", "and", "with", "in", "for", "per", "plus"}:
            out.append(tok[:1].upper() + tok[1:])
        else:
            out.append(tok)
    return " ".join(out)


def normalize_ingredient_text(raw: str) -> tuple[str, bool]:
    """Normalize salt spellings conservatively without changing clinical meaning."""
    cleaned = basic_clean(raw)
    changed = False
    for pattern, replacement in INGREDIENT_SYNONYMS:
        updated, count = pattern.subn(replacement, cleaned)
        if count > 0:
            cleaned = updated
            changed = True
    return cleaned, changed


def extract_active_ingredients(comp_raw: str) -> list[str]:
    """Split a composition string into normalized base active-ingredient names (no strengths)."""
    if not comp_raw:
        return []
    parts = re.split(r"\+|&|,", comp_raw)
    ingredients: list[str] = []
    seen: set[str] = set()
    for p in parts:
        # Remove bracketed strengths like "(500mg)" or inline "500 mg/5 ml"
        base = re.sub(r"\([^)]*\)", " ", p)
        base = re.sub(r"\b\d+(?:\.\d+)?\s*(?:mcg|µg|ug|mg|gm|g|ml|iu|%|w/v|w/w|v/v)\b", " ", base, flags=re.IGNORECASE)
        base = re.sub(r"[/]+", " ", base)
        base = REPEATED_SPACES_RE.sub(" ", base).strip(" -.,")
        base, _ = normalize_ingredient_text(base)
        if len(base) >= 2:
            key = base.lower()
            if key not in seen:
                seen.add(key)
                ingredients.append(base)
    return ingredients


def _format_num(val: float) -> str:
    rounded = round(val, 4)
    if abs(rounded - round(rounded)) < 1e-6:
        return str(int(round(rounded)))
    return f"{rounded:g}"


def normalize_strengths(comp_raw: str, brand_raw: str) -> tuple[str, str, str, bool]:
    """
    Standardize strength units while preserving combinations and keeping ml != mg:
      - 0.5 g / 0.5 gm -> 500 mg
      - 1000 mcg / µg / ug -> 1 mg
      - 5 ml stays "5 ml" (distinct from "5 mg")
      - Combination strengths preserved: "500 mg + 125 mg"

    Returns: (strength_original, strength_standardized, strength_units, was_converted)
    """
    source = comp_raw if (STRENGTH_TOKEN_RE.search(comp_raw) or STRENGTH_PCT_RE.search(comp_raw)) else brand_raw
    if not source:
        return "", "", "", False

    orig_tokens: list[str] = []
    std_tokens: list[str] = []
    units: list[str] = []
    converted = False

    # Capture standard unit tokens and % tokens in order
    combined_re = re.compile(
        r"(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|gm|g|ml|iu|%)", re.IGNORECASE
    )
    for match in combined_re.finditer(source):
        raw_num = match.group(1)
        raw_unit = match.group(2)
        u_low = raw_unit.lower()
        try:
            num = float(raw_num)
        except ValueError:
            continue
        if num <= 0:
            continue

        orig_disp = f"{raw_num} {raw_unit}" if raw_unit != "%" else f"{raw_num}%"
        orig_tokens.append(orig_disp)

        if u_low in ("g", "gm"):
            mg_val = num * 1000.0
            std_disp = f"{_format_num(mg_val)} mg"
            units.append("mg")
            converted = True
        elif u_low in ("mcg", "µg", "ug"):
            if num >= 1000.0:
                mg_val = num / 1000.0
                std_disp = f"{_format_num(mg_val)} mg"
                units.append("mg")
                converted = True
            else:
                std_disp = f"{_format_num(num)} mcg"
                units.append("mcg")
                if u_low != "mcg":
                    converted = True
        elif u_low == "mg":
            std_disp = f"{_format_num(num)} mg"
            units.append("mg")
        elif u_low == "ml":
            # Explicitly distinct from mg!
            std_disp = f"{_format_num(num)} ml"
            units.append("ml")
        elif u_low == "iu":
            std_disp = f"{_format_num(num)} IU"
            units.append("IU")
        elif u_low == "%":
            std_disp = f"{_format_num(num)}%"
            units.append("%")
        else:
            std_disp = orig_disp
            units.append(u_low)

        std_tokens.append(std_disp)

    # Deduplicate exact repeated pairs while keeping combination order
    uniq_orig = list(dict.fromkeys(orig_tokens))
    uniq_std = list(dict.fromkeys(std_tokens))
    uniq_units = list(dict.fromkeys(units))

    return " + ".join(uniq_orig), " + ".join(uniq_std), "|".join(uniq_units), converted


def extract_release_type(brand_name: str, dosage_form_raw: str = "") -> str:
    combined = f"{brand_name} {dosage_form_raw}"
    found = [m.upper() for m in RELEASE_SUFFIX_RE.findall(combined)]
    if "slow release" in combined.lower() and "SR" not in found:
        found.append("SR")
    if "extended release" in combined.lower() and "ER" not in found:
        found.append("ER")
    if not found:
        return ""
    return "|".join(dict.fromkeys(found))


def standardize_dosage_form(
    explicit_form: str, brand_name: str, pack_size: str
) -> tuple[str, str]:
    """
    Returns (dosage_form_standardized, inference_method):
      - explicit_standard : came from an explicit dosage-form column
      - inferred_from_name: detected from brand name
      - inferred_from_pack: detected from pack_size_label
      - missing_null      : unavailable (kept NULL rather than blindly guessed)
    """
    exp_clean = basic_clean(explicit_form)
    if exp_clean and exp_clean.lower() not in {"allopathy", "unknown", "na", "n/a", "none"}:
        low = exp_clean.lower()
        if low in DIRECT_FORM_MAP:
            return DIRECT_FORM_MAP[low], "explicit_standard"
        for pattern, label in DOSAGE_FORM_RULES:
            if pattern.search(exp_clean):
                return label, "explicit_standard"
        return smart_title_case(exp_clean), "explicit_standard"

    for pattern, label in DOSAGE_FORM_RULES:
        if pattern.search(brand_name):
            return label, "inferred_from_name"

    for pattern, label in DOSAGE_FORM_RULES:
        if pattern.search(pack_size):
            return label, "inferred_from_pack"

    return "", "missing_null"


def parse_price(raw: str) -> tuple[Optional[float], bool]:
    """Returns (price_float_or_None, is_invalid_flag)."""
    s = basic_clean(raw)
    if not s:
        return None, False
    if not PRICE_RE.match(s):
        return None, True
    val = float(s)
    if val <= 0:
        return None, True
    return round(val, 2), False


def parse_discontinued(raw: str) -> tuple[Optional[bool], bool]:
    s = basic_clean(raw).upper()
    if not s:
        return None, False
    if s in ("TRUE", "1", "YES", "Y"):
        return True, False
    if s in ("FALSE", "0", "NO", "N"):
        return False, False
    return None, True


def similarity_score(a: str, b: str) -> float:
    if HAS_RAPIDFUZZ and rf_fuzz is not None:
        return float(rf_fuzz.WRatio(a, b))
    import difflib

    return round(difflib.SequenceMatcher(None, a, b).ratio() * 100.0, 1)


# ---------------------------------------------------------------------------
# Phase 0 — Load raw source files (READ-ONLY — never alters server/data/*)
# ---------------------------------------------------------------------------
def load_raw_records() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []

    if not RAW_JUNIORALIVE_GZ.exists():
        raise FileNotFoundError(f"Missing raw dataset: {RAW_JUNIORALIVE_GZ}")

    with gzip.open(RAW_JUNIORALIVE_GZ, "rt", encoding="utf-8", errors="replace") as f:
        for row in csv.DictReader(f):
            c1 = row.get("short_composition1", "") or ""
            c2 = row.get("short_composition2", "") or ""
            comp = " + ".join([x for x in (c1, c2) if x and x.strip()])
            rows.append(
                {
                    "source_name": SOURCE_JUNIORALIVE,
                    "source_record_id": str(row.get("id", "") or "").strip(),
                    "brand_name_original": row.get("name", "") or "",
                    "generic_name_original": comp,
                    "dosage_form_original": row.get("type", "") or "",
                    "manufacturer_original": row.get("manufacturer_name", "") or "",
                    "pack_size_original": row.get("pack_size_label", "") or "",
                    "price_original": row.get("price(₹)", "") or "",
                    "discontinued_original": row.get("Is_discontinued", "") or "",
                    "therapeutic_class_original": "",
                    "source_url": "https://github.com/junioralive/Indian-Medicine-Dataset",
                }
            )

    if RAW_MEDICINENUTRI_GZ.exists():
        with gzip.open(RAW_MEDICINENUTRI_GZ, "rt", encoding="utf-8", errors="replace") as f:
            for idx, row in enumerate(csv.DictReader(f), start=1):
                rows.append(
                    {
                        "source_name": SOURCE_MEDICINENUTRI,
                        "source_record_id": f"mn_{idx}",
                        "brand_name_original": row.get("brand_name", "") or "",
                        "generic_name_original": row.get("composition", "") or "",
                        "dosage_form_original": row.get("dosage_form", "") or "",
                        "manufacturer_original": row.get("manufacturer", "") or "",
                        "pack_size_original": "",
                        "price_original": "",
                        "discontinued_original": "",
                        "therapeutic_class_original": "",
                        "source_url": row.get("source_url", "") or "https://medicinenutri.com/data/",
                    }
                )

    if RAW_SEED_JSON.exists():
        seed_items = json.loads(RAW_SEED_JSON.read_text(encoding="utf-8"))
        for item in seed_items:
            rows.append(
                {
                    "source_name": SOURCE_SEED,
                    "source_record_id": f"seed_{item.get('id', '')}",
                    "brand_name_original": item.get("brand_name", "") or "",
                    "generic_name_original": item.get("generic_name", "") or "",
                    "dosage_form_original": item.get("dosage_form", "") or "",
                    "manufacturer_original": item.get("manufacturer", "") or "",
                    "pack_size_original": item.get("pack_size", "") or "",
                    "price_original": "",
                    "discontinued_original": "FALSE",
                    "therapeutic_class_original": item.get("therapeutic_class", "") or "",
                    "source_url": "local://server/data/indiaMedicines.ts",
                }
            )
    else:
        print(
            f"[WARN] Seed snapshot not found at {RAW_SEED_JSON}. "
            "Run export command from CLEANING_README.md to include the 165 curated seed records."
        )

    return rows


def write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for r in rows:
            # Convert None explicitly to empty string (represents SQL NULL cleanly in CSV)
            writer.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in fieldnames})


# ---------------------------------------------------------------------------
# Phase 9 — SQLite Integration (SQLAlchemy primary, sqlite3 fallback)
# ---------------------------------------------------------------------------
def load_into_sqlite(
    db_path: Path,
    backup_rows: list[dict[str, Any]],
    cleaned_rows: list[dict[str, Any]],
    log_rows: list[dict[str, Any]],
    report: dict[str, Any],
) -> dict[str, Any]:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    mode = "sqlalchemy" if HAS_SQLALCHEMY else "sqlite3_stdlib"

    if HAS_SQLALCHEMY and sa is not None and sqlite_insert is not None:
        engine = sa.create_engine(f"sqlite:///{db_path}", future=True)
        metadata = sa.MetaData()

        t_backup = sa.Table(
            "medicines_original_backup",
            metadata,
            sa.Column("backup_id", sa.String(64), primary_key=True),
            sa.Column("source_name", sa.String(128)),
            sa.Column("source_record_id", sa.String(64)),
            sa.Column("brand_name_original", sa.Text),
            sa.Column("generic_name_original", sa.Text),
            sa.Column("dosage_form_original", sa.Text),
            sa.Column("manufacturer_original", sa.Text),
            sa.Column("pack_size_original", sa.Text),
            sa.Column("price_original", sa.Text),
            sa.Column("discontinued_original", sa.Text),
            sa.Column("source_url", sa.Text),
        )
        t_cleaned = sa.Table(
            "medicines_cleaned",
            metadata,
            sa.Column("medicine_id", sa.String(64), primary_key=True),
            sa.Column("source_name", sa.String(128), index=True),
            sa.Column("source_record_id", sa.String(64)),
            sa.Column("brand_name", sa.Text, index=True),
            sa.Column("brand_name_original", sa.Text),
            sa.Column("generic_name", sa.Text),
            sa.Column("generic_name_original", sa.Text),
            sa.Column("active_ingredients", sa.Text),
            sa.Column("strength_original", sa.Text),
            sa.Column("strength_standardized", sa.Text),
            sa.Column("strength_units", sa.String(64)),
            sa.Column("dosage_form", sa.String(64)),
            sa.Column("dosage_form_inference", sa.String(32)),
            sa.Column("release_type", sa.String(64)),
            sa.Column("manufacturer", sa.Text),
            sa.Column("pack_size", sa.Text),
            sa.Column("price", sa.Float, nullable=True),
            sa.Column("discontinued_status", sa.Boolean, nullable=True),
            sa.Column("duplicate_status", sa.String(64)),
            sa.Column("review_required", sa.Boolean),
            sa.Column("review_reasons", sa.Text),
            sa.Column("validation_status", sa.String(64)),
            sa.Column("source_url", sa.Text),
            sa.Column("cleaned_at", sa.String(40)),
        )
        t_log = sa.Table(
            "cleaning_audit_log",
            metadata,
            sa.Column("log_id", sa.String(64), primary_key=True),
            sa.Column("medicine_id", sa.String(64)),
            sa.Column("phase", sa.String(64)),
            sa.Column("action", sa.String(64)),
            sa.Column("field_name", sa.String(64)),
            sa.Column("old_value", sa.Text),
            sa.Column("new_value", sa.Text),
            sa.Column("reason", sa.Text),
            sa.Column("recorded_at", sa.String(40)),
        )
        t_reports = sa.Table(
            "data_quality_snapshots",
            metadata,
            sa.Column("snapshot_id", sa.String(64), primary_key=True),
            sa.Column("generated_at", sa.String(40)),
            sa.Column("total_raw_rows", sa.Integer),
            sa.Column("total_cleaned_rows", sa.Integer),
            sa.Column("report_json", sa.Text),
        )
        metadata.create_all(engine)

        def _upsert_sa(conn, table, data: list[dict[str, Any]], pk: str, chunk: int = 1000) -> None:
            cols = [c.name for c in table.columns if c.name != pk]
            for i in range(0, len(data), chunk):
                batch = data[i : i + chunk]
                stmt = sqlite_insert(table).values(batch)
                stmt = stmt.on_conflict_do_update(
                    index_elements=[pk],
                    set_={c: getattr(stmt.excluded, c) for c in cols},
                )
                conn.execute(stmt)

        with engine.begin() as conn:
            conn.execute(sa.text("PRAGMA journal_mode=WAL"))
            _upsert_sa(conn, t_backup, backup_rows, "backup_id")
            _upsert_sa(conn, t_cleaned, cleaned_rows, "medicine_id")
            if log_rows:
                _upsert_sa(conn, t_log, log_rows[:50000], "log_id")
            snap_row = {
                "snapshot_id": stable_id("snap", report["generated_at"]),
                "generated_at": report["generated_at"],
                "total_raw_rows": report["raw_totals"]["all_raw_rows"],
                "total_cleaned_rows": len(cleaned_rows),
                "report_json": json.dumps(report),
            }
            _upsert_sa(conn, t_reports, [snap_row], "snapshot_id")

            totals = {
                "medicines_original_backup": conn.execute(sa.text("SELECT COUNT(*) FROM medicines_original_backup")).scalar_one(),
                "medicines_cleaned": conn.execute(sa.text("SELECT COUNT(*) FROM medicines_cleaned")).scalar_one(),
                "cleaning_audit_log": conn.execute(sa.text("SELECT COUNT(*) FROM cleaning_audit_log")).scalar_one(),
                "data_quality_snapshots": conn.execute(sa.text("SELECT COUNT(*) FROM data_quality_snapshots")).scalar_one(),
            }
        engine.dispose()
        return {"engine": mode, "db_path": str(db_path), "table_counts": totals}

    # Graceful stdlib sqlite3 fallback (completely idempotent)
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS medicines_original_backup (
                backup_id TEXT PRIMARY KEY,
                source_name TEXT,
                source_record_id TEXT,
                brand_name_original TEXT,
                generic_name_original TEXT,
                dosage_form_original TEXT,
                manufacturer_original TEXT,
                pack_size_original TEXT,
                price_original TEXT,
                discontinued_original TEXT,
                source_url TEXT
            );
            CREATE TABLE IF NOT EXISTS medicines_cleaned (
                medicine_id TEXT PRIMARY KEY,
                source_name TEXT,
                source_record_id TEXT,
                brand_name TEXT,
                brand_name_original TEXT,
                generic_name TEXT,
                generic_name_original TEXT,
                active_ingredients TEXT,
                strength_original TEXT,
                strength_standardized TEXT,
                strength_units TEXT,
                dosage_form TEXT,
                dosage_form_inference TEXT,
                release_type TEXT,
                manufacturer TEXT,
                pack_size TEXT,
                price REAL,
                discontinued_status INTEGER,
                duplicate_status TEXT,
                review_required INTEGER,
                review_reasons TEXT,
                validation_status TEXT,
                source_url TEXT,
                cleaned_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_mc_brand ON medicines_cleaned(brand_name);
            CREATE INDEX IF NOT EXISTS idx_mc_source ON medicines_cleaned(source_name);
            CREATE TABLE IF NOT EXISTS cleaning_audit_log (
                log_id TEXT PRIMARY KEY,
                medicine_id TEXT,
                phase TEXT,
                action TEXT,
                field_name TEXT,
                old_value TEXT,
                new_value TEXT,
                reason TEXT,
                recorded_at TEXT
            );
            CREATE TABLE IF NOT EXISTS data_quality_snapshots (
                snapshot_id TEXT PRIMARY KEY,
                generated_at TEXT,
                total_raw_rows INTEGER,
                total_cleaned_rows INTEGER,
                report_json TEXT
            );
            """
        )

        backup_cols = [
            "backup_id", "source_name", "source_record_id", "brand_name_original",
            "generic_name_original", "dosage_form_original", "manufacturer_original",
            "pack_size_original", "price_original", "discontinued_original", "source_url",
        ]
        conn.executemany(
            f"INSERT OR REPLACE INTO medicines_original_backup ({','.join(backup_cols)}) VALUES ({','.join('?' * len(backup_cols))})",
            [tuple(r.get(c) for c in backup_cols) for r in backup_rows],
        )

        clean_cols = [
            "medicine_id", "source_name", "source_record_id", "brand_name", "brand_name_original",
            "generic_name", "generic_name_original", "active_ingredients", "strength_original",
            "strength_standardized", "strength_units", "dosage_form", "dosage_form_inference",
            "release_type", "manufacturer", "pack_size", "price", "discontinued_status",
            "duplicate_status", "review_required", "review_reasons", "validation_status",
            "source_url", "cleaned_at",
        ]
        conn.executemany(
            f"INSERT OR REPLACE INTO medicines_cleaned ({','.join(clean_cols)}) VALUES ({','.join('?' * len(clean_cols))})",
            [
                tuple(
                    (1 if r.get(c) is True else 0 if r.get(c) is False else None)
                    if c in ("discontinued_status", "review_required")
                    else r.get(c)
                    for c in clean_cols
                )
                for r in cleaned_rows
            ],
        )

        log_cols = [
            "log_id", "medicine_id", "phase", "action", "field_name",
            "old_value", "new_value", "reason", "recorded_at",
        ]
        conn.executemany(
            f"INSERT OR REPLACE INTO cleaning_audit_log ({','.join(log_cols)}) VALUES ({','.join('?' * len(log_cols))})",
            [tuple(r.get(c) for c in log_cols) for r in log_rows[:50000]],
        )

        snap_id = stable_id("snap", report["generated_at"])
        conn.execute(
            "INSERT OR REPLACE INTO data_quality_snapshots VALUES (?, ?, ?, ?, ?)",
            (snap_id, report["generated_at"], report["raw_totals"]["all_raw_rows"], len(cleaned_rows), json.dumps(report)),
        )
        conn.commit()

        totals = {
            tbl: conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
            for tbl in (
                "medicines_original_backup",
                "medicines_cleaned",
                "cleaning_audit_log",
                "data_quality_snapshots",
            )
        }
    finally:
        conn.close()

    return {"engine": mode, "db_path": str(db_path), "table_counts": totals}


# ---------------------------------------------------------------------------
# Main Pipeline
# ---------------------------------------------------------------------------
def main() -> None:
    started_at = datetime.now(timezone.utc).isoformat()
    print("=" * 72)
    print("MedGuard AI — Comprehensive Medicine Data Cleaning Pipeline")
    print(f"Engines: pandas={HAS_PANDAS} numpy={HAS_NUMPY} rapidfuzz={HAS_RAPIDFUZZ} sqlalchemy={HAS_SQLALCHEMY}")
    print("=" * 72)

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    # Load all raw records (READ-ONLY)
    raw_rows = load_raw_records()
    print(f"[Phase 0] Loaded {len(raw_rows):,} raw rows (originals untouched).")

    # STEP 1 — WRITE BACKUP FIRST (before any transformation)
    backup_rows: list[dict[str, Any]] = []
    for idx, r in enumerate(raw_rows, start=1):
        backup_rows.append(
            {
                "backup_id": stable_id("bak", str(idx), r["source_name"], r["source_record_id"]),
                **r,
            }
        )
    backup_fields = [
        "backup_id", "source_name", "source_record_id", "brand_name_original",
        "generic_name_original", "dosage_form_original", "manufacturer_original",
        "pack_size_original", "price_original", "discontinued_original", "source_url",
    ]
    write_csv(OUTPUT_DIR / "medicines_original_backup.csv", backup_fields, backup_rows)
    print(f"[Backup] Wrote medicines_original_backup.csv ({len(backup_rows):,} rows).")

    # Audit log collector (keeps full CSV log + capped SQLite preview if huge)
    cleaning_log: list[dict[str, Any]] = []
    def log_change(med_id: str, phase: str, action: str, field: str, old_val: Any, new_val: Any, reason: str) -> None:
        cleaning_log.append(
            {
                "log_id": stable_id("log", str(len(cleaning_log) + 1), med_id, phase, field),
                "medicine_id": med_id,
                "phase": phase,
                "action": action,
                "field_name": field,
                "old_value": "" if old_val is None else str(old_val),
                "new_value": "" if new_val is None else str(new_val),
                "reason": reason,
                "recorded_at": started_at,
            }
        )

    # Phases 2, 4, 5, 6, 7 — Row-by-row cleaning & validation
    cleaned_rows: list[dict[str, Any]] = []
    missing_rows: list[dict[str, Any]] = []
    review_rows: list[dict[str, Any]] = []

    raw_source_counts: Counter[str] = Counter()
    cleaned_source_counts: Counter[str] = Counter()
    raw_invalid_prices = 0
    raw_invalid_disc = 0
    raw_repeated_ws = 0
    raw_special_chars = 0
    strengths_converted = 0
    ing_spell_normalized = 0
    forms_inferred_name = 0
    forms_inferred_pack = 0
    forms_missing = 0

    for idx, r in enumerate(raw_rows, start=1):
        src = r["source_name"]
        raw_source_counts[src] += 1

        med_id = stable_id("med", src, r["source_record_id"] or str(idx), r["brand_name_original"])
        brand_orig = r["brand_name_original"]
        gen_orig = r["generic_name_original"]

        if "  " in brand_orig.strip():
            raw_repeated_ws += 1
        if re.search(r"[^\w\s\-\./()%+,&:'\u00a0]", brand_orig):
            raw_special_chars += 1

        # Phase 2: Text Cleaning
        brand_clean = smart_title_case(brand_orig)
        if brand_clean != brand_orig:
            log_change(med_id, "phase2_text_clean", "normalized", "brand_name", brand_orig, brand_clean, "Trim/spaces/Unicode/capitalization")

        gen_clean, ing_changed = normalize_ingredient_text(gen_orig)
        if ing_changed:
            ing_spell_normalized += 1
            log_change(med_id, "phase2_text_clean", "normalized", "generic_name", gen_orig, gen_clean, "Conservative ingredient spelling standardization")

        active_ings = extract_active_ingredients(gen_clean)
        active_ings_str = "|".join(active_ings)

        mfg_clean = basic_clean(r["manufacturer_original"]) or None
        pack_clean = basic_clean(r["pack_size_original"]) or None

        # Phase 4: Strength Normalization (0.5 g -> 500 mg, 1000 mcg -> 1 mg, ml != mg)
        str_orig, str_std, str_units, str_conv = normalize_strengths(gen_clean, brand_clean)
        if str_conv:
            strengths_converted += 1
            log_change(med_id, "phase4_strength", "unit_standardized", "strength", str_orig, str_std, "Converted g/gm->mg or >=1000 mcg->mg; preserved ml vs mg")

        # Phase 5: Dosage Form Cleaning + preserve modified-release suffix
        form_std, form_method = standardize_dosage_form(
            r["dosage_form_original"], brand_clean, pack_clean or ""
        )
        if form_method == "inferred_from_name":
            forms_inferred_name += 1
        elif form_method == "inferred_from_pack":
            forms_inferred_pack += 1
        elif form_method == "missing_null":
            forms_missing += 1

        release_type = extract_release_type(brand_clean, r["dosage_form_original"])

        # Phase 6: Missing & Invalid values (never invent!)
        price_val, price_invalid = parse_price(r["price_original"])
        if price_invalid:
            raw_invalid_prices += 1
            log_change(med_id, "phase6_missing", "flagged_invalid", "price", r["price_original"], "NULL", "Non-positive or malformed price set to NULL")

        disc_val, disc_invalid = parse_discontinued(r["discontinued_original"])
        if disc_invalid:
            raw_invalid_disc += 1

        missing_fields: list[str] = []
        if not brand_clean:
            missing_fields.append("brand_name")
        if not gen_clean:
            missing_fields.append("generic_name")
        if not active_ings_str:
            missing_fields.append("active_ingredients")
        if not str_std:
            missing_fields.append("strength")
        if not form_std:
            missing_fields.append("dosage_form")
        if mfg_clean is None:
            missing_fields.append("manufacturer")
        if price_val is None:
            missing_fields.append("price")

        review_reasons: list[str] = []
        if not brand_clean or not gen_clean or not active_ings_str:
            review_reasons.append("missing_core_identity")
        if not str_std:
            review_reasons.append("missing_strength")
        if not form_std:
            review_reasons.append("missing_dosage_form")
        if mfg_clean is None:
            review_reasons.append("missing_manufacturer")
        if price_invalid:
            review_reasons.append("invalid_price")
        if disc_invalid:
            review_reasons.append("invalid_discontinued_flag")
        if disc_val is True:
            review_reasons.append("discontinued_medicine")

        # Phase 7: Honest Validation Status (never claim identity verified without external registry)
        if not brand_clean or not gen_clean:
            validation_status = "incomplete_core_fields"
        elif price_invalid or disc_invalid:
            validation_status = "invalid_metadata_flagged"
        else:
            validation_status = "source_present_unverified_identity"

        row_out = {
            "medicine_id": med_id,
            "source_name": src,
            "source_record_id": r["source_record_id"],
            "brand_name": brand_clean,
            "brand_name_original": brand_orig,
            "generic_name": gen_clean,
            "generic_name_original": gen_orig,
            "active_ingredients": active_ings_str,
            "strength_original": str_orig or None,
            "strength_standardized": str_std or None,
            "strength_units": str_units or None,
            "dosage_form": form_std or None,
            "dosage_form_inference": form_method,
            "release_type": release_type or None,
            "manufacturer": mfg_clean,
            "pack_size": pack_clean,
            "price": price_val,
            "discontinued_status": disc_val,
            "duplicate_status": "unique",
            "review_required": len(review_reasons) > 0,
            "review_reasons": "|".join(review_reasons) if review_reasons else "",
            "validation_status": validation_status,
            "missing_fields": "|".join(missing_fields) if missing_fields else "",
            "source_url": r["source_url"],
            "cleaned_at": started_at,
        }
        cleaned_rows.append(row_out)

        if missing_fields:
            missing_rows.append(row_out)

    print(f"[Phase 2–7] Cleaned & validated {len(cleaned_rows):,} rows.")

    # Phase 3 — Duplicate Detection (NEVER auto-merge differing strength/mfg/ingredient/form/release!)
    exact_seen: dict[tuple[Any, ...], str] = {}
    brand_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    comp_groups: dict[str, list[str]] = defaultdict(list)
    norm_spelling_groups: dict[str, set[str]] = defaultdict(set)

    duplicate_records: list[dict[str, Any]] = []
    exact_dup_count = 0

    for row in cleaned_rows:
        exact_key = (
            row["brand_name"].lower(),
            norm_key(row["generic_name"]),
            (row["strength_standardized"] or "").lower(),
            (row["dosage_form"] or "").lower(),
            (row["release_type"] or "").lower(),
            (row["manufacturer"] or "").lower(),
            (row["pack_size"] or "").lower(),
            row["price"],
            row["discontinued_status"],
        )
        if exact_key in exact_seen:
            exact_dup_count += 1
            row["duplicate_status"] = "exact_duplicate"
            row["review_required"] = True
            reasons = set(filter(None, row["review_reasons"].split("|")))
            reasons.add("exact_duplicate_row")
            row["review_reasons"] = "|".join(sorted(reasons))
            duplicate_records.append(
                {
                    "medicine_id": row["medicine_id"],
                    "duplicate_type": "exact_full_row",
                    "matched_medicine_id": exact_seen[exact_key],
                    "brand_name": row["brand_name"],
                    "generic_name": row["generic_name"],
                    "strength_standardized": row["strength_standardized"],
                    "dosage_form": row["dosage_form"],
                    "release_type": row["release_type"],
                    "manufacturer": row["manufacturer"],
                    "source_name": row["source_name"],
                    "similarity_score": 100.0,
                    "decision": "flagged_not_deleted",
                }
            )
            log_change(
                row["medicine_id"], "phase3_duplicates", "flagged_exact_duplicate",
                "row", row["brand_name"], exact_seen[exact_key],
                "Exact duplicate across brand/ingredient/strength/form/release/mfg/pack/price/status; kept for audit",
            )
        else:
            exact_seen[exact_key] = row["medicine_id"]

        b_low = row["brand_name"].lower()
        if b_low:
            brand_groups[b_low].append(row)
            norm_spelling_groups[norm_key(row["brand_name"])].add(row["brand_name"])
        c_key = norm_key(row["active_ingredients"])
        if c_key:
            comp_groups[c_key].append(row["medicine_id"])

    # Same-brand multi-row groups: distinguish safe non-merge conflicts!
    dup_brand_groups_count = 0
    brand_comp_conflicts = 0
    brand_mfg_conflicts = 0
    brand_disc_conflicts = 0

    for b_low, grp in brand_groups.items():
        if len(grp) <= 1:
            continue
        dup_brand_groups_count += 1
        comps = {norm_key(x["active_ingredients"]) for x in grp}
        mfgs = {(x["manufacturer"] or "").lower() for x in grp}
        strengths = {(x["strength_standardized"] or "").lower() for x in grp}
        forms = {(x["dosage_form"] or "").lower() for x in grp}
        releases = {(x["release_type"] or "").lower() for x in grp}
        discs = {x["discontinued_status"] for x in grp}

        if len(comps) > 1:
            brand_comp_conflicts += 1
        if len(mfgs) > 1:
            brand_mfg_conflicts += 1
        if len(discs) > 1:
            brand_disc_conflicts += 1

        primary_id = grp[0]["medicine_id"]
        for extra in grp[1:]:
            if extra["duplicate_status"] == "exact_duplicate":
                continue
            conflict_flags: list[str] = []
            if len(comps) > 1:
                conflict_flags.append("diff_ingredient")
            if len(strengths) > 1:
                conflict_flags.append("diff_strength")
            if len(mfgs) > 1:
                conflict_flags.append("diff_manufacturer")
            if len(forms) > 1:
                conflict_flags.append("diff_form")
            if len(releases) > 1:
                conflict_flags.append("diff_release")
            if len(discs) > 1:
                conflict_flags.append("diff_discontinued")

            dup_type = (
                "brand_conflict_no_merge"
                if conflict_flags
                else "duplicate_brand_same_product"
            )
            extra["duplicate_status"] = dup_type
            extra["review_required"] = True
            reasons = set(filter(None, extra["review_reasons"].split("|")))
            reasons.add(dup_type)
            extra["review_reasons"] = "|".join(sorted(reasons))
            duplicate_records.append(
                {
                    "medicine_id": extra["medicine_id"],
                    "duplicate_type": dup_type,
                    "matched_medicine_id": primary_id,
                    "brand_name": extra["brand_name"],
                    "generic_name": extra["generic_name"],
                    "strength_standardized": extra["strength_standardized"],
                    "dosage_form": extra["dosage_form"],
                    "release_type": extra["release_type"],
                    "manufacturer": extra["manufacturer"],
                    "source_name": extra["source_name"],
                    "similarity_score": 100.0,
                    "decision": (
                        f"kept_separate_due_to_{','.join(conflict_flags)}"
                        if conflict_flags
                        else "flagged_for_manual_review"
                    ),
                }
            )

    # Spelling-variant candidates (punctuation/whitespace normalized collisions)
    spelling_variant_groups = 0
    for nk, names in norm_spelling_groups.items():
        if len(names) > 1:
            spelling_variant_groups += 1
            sorted_names = sorted(names)
            score = similarity_score(sorted_names[0].lower(), sorted_names[1].lower())
            duplicate_records.append(
                {
                    "medicine_id": f"grp_{nk[:24]}",
                    "duplicate_type": "spelling_punctuation_variant",
                    "matched_medicine_id": sorted_names[1],
                    "brand_name": sorted_names[0],
                    "generic_name": "",
                    "strength_standardized": "",
                    "dosage_form": "",
                    "release_type": "",
                    "manufacturer": "",
                    "source_name": "cross_dataset",
                    "similarity_score": score,
                    "decision": "candidate_only_never_auto_merged",
                }
            )

    shared_comp_groups = sum(1 for ids in comp_groups.values() if len(ids) > 1)

    for row in cleaned_rows:
        cleaned_source_counts[row["source_name"]] += 1
        if row["review_required"]:
            review_rows.append(row)

    print(
        f"[Phase 3] Duplicates flagged: exact={exact_dup_count}, "
        f"same_brand_groups={dup_brand_groups_count}, spelling_variants={spelling_variant_groups}."
    )

    # Build comprehensive Data Quality Report (Phase 1 + post-cleaning summary)
    report: dict[str, Any] = {
        "generated_at": started_at,
        "pipeline_engines": {
            "pandas": HAS_PANDAS,
            "numpy": HAS_NUMPY,
            "rapidfuzz": HAS_RAPIDFUZZ,
            "sqlalchemy": HAS_SQLALCHEMY,
            "sqlite3_version": sqlite3.sqlite_version,
        },
        "raw_totals": {
            "all_raw_rows": len(raw_rows),
            "by_source": dict(raw_source_counts),
        },
        "cleaned_totals": {
            "all_cleaned_rows": len(cleaned_rows),
            "exact_full_row_duplicates_flagged": exact_dup_count,
            "duplicate_brand_groups": dup_brand_groups_count,
            "brand_groups_with_composition_conflict": brand_comp_conflicts,
            "brand_groups_with_manufacturer_conflict": brand_mfg_conflicts,
            "brand_groups_with_discontinued_conflict": brand_disc_conflicts,
            "unique_active_ingredient_combinations": len(comp_groups),
            "shared_composition_groups": shared_comp_groups,
            "spelling_variant_candidate_groups": spelling_variant_groups,
            "review_required_rows": len(review_rows),
            "rows_with_any_missing_field": len(missing_rows),
        },
        "field_quality": {
            "missing_brand_name": sum(1 for r in cleaned_rows if not r["brand_name"]),
            "missing_generic_name": sum(1 for r in cleaned_rows if not r["generic_name"]),
            "missing_active_ingredients": sum(1 for r in cleaned_rows if not r["active_ingredients"]),
            "missing_strength": sum(1 for r in cleaned_rows if not r["strength_standardized"]),
            "missing_manufacturer": sum(1 for r in cleaned_rows if r["manufacturer"] is None),
            "missing_dosage_form": sum(1 for r in cleaned_rows if not r["dosage_form"]),
            "missing_price": sum(1 for r in cleaned_rows if r["price"] is None),
            "invalid_price_flagged_null": raw_invalid_prices,
            "discontinued_true": sum(1 for r in cleaned_rows if r["discontinued_status"] is True),
            "invalid_discontinued_flag": raw_invalid_disc,
        },
        "transformations_applied": {
            "raw_repeated_spaces_fixed": raw_repeated_ws,
            "raw_special_chars_detected": raw_special_chars,
            "ingredient_spellings_normalized": ing_spell_normalized,
            "strengths_unit_standardized": strengths_converted,
            "dosage_forms_inferred_from_name": forms_inferred_name,
            "dosage_forms_inferred_from_pack": forms_inferred_pack,
            "dosage_forms_kept_null": forms_missing,
            "audit_log_entries_generated": len(cleaning_log),
        },
        "safety_note": (
            "Original files in server/data/ were never modified. No missing medicine names, "
            "ingredients, or manufacturers were invented. Records with conflicting strengths, "
            "manufacturers, ingredients, dosage forms, or release types were never auto-merged. "
            "Validation status stays 'source_present_unverified_identity' unless checked against "
            "an authoritative registry (e.g., ABDM Drug Registry or RxNorm)."
        ),
    }

    # Phase 8 — Write all 8 required output files
    cleaned_fields = [
        "medicine_id", "source_name", "source_record_id", "brand_name", "brand_name_original",
        "generic_name", "generic_name_original", "active_ingredients", "strength_original",
        "strength_standardized", "strength_units", "dosage_form", "dosage_form_inference",
        "release_type", "manufacturer", "pack_size", "price", "discontinued_status",
        "duplicate_status", "review_required", "review_reasons", "validation_status",
        "missing_fields", "source_url", "cleaned_at",
    ]
    write_csv(OUTPUT_DIR / "medicines_cleaned.csv", cleaned_fields, cleaned_rows)
    write_csv(
        OUTPUT_DIR / "medicines_duplicates.csv",
        [
            "medicine_id", "duplicate_type", "matched_medicine_id", "brand_name",
            "generic_name", "strength_standardized", "dosage_form", "release_type",
            "manufacturer", "source_name", "similarity_score", "decision",
        ],
        duplicate_records,
    )
    write_csv(OUTPUT_DIR / "medicines_missing_values.csv", cleaned_fields, missing_rows)
    write_csv(OUTPUT_DIR / "medicines_review_required.csv", cleaned_fields, review_rows)
    write_csv(
        OUTPUT_DIR / "cleaning_log.csv",
        ["log_id", "medicine_id", "phase", "action", "field_name", "old_value", "new_value", "reason", "recorded_at"],
        cleaning_log,
    )

    flat_report_rows = [
        {"section": "raw_totals", "metric": "all_raw_rows", "value": report["raw_totals"]["all_raw_rows"]},
        *[
            {"section": "raw_by_source", "metric": k, "value": v}
            for k, v in report["raw_totals"]["by_source"].items()
        ],
        *[
            {"section": "cleaned_totals", "metric": k, "value": v}
            for k, v in report["cleaned_totals"].items()
        ],
        *[
            {"section": "field_quality", "metric": k, "value": v}
            for k, v in report["field_quality"].items()
        ],
        *[
            {"section": "transformations", "metric": k, "value": v}
            for k, v in report["transformations_applied"].items()
        ],
    ]
    write_csv(OUTPUT_DIR / "data_quality_report.csv", ["section", "metric", "value"], flat_report_rows)
    (OUTPUT_DIR / "data_quality_report.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(f"[Phase 8] Wrote all 8 output files to {OUTPUT_DIR}")

    # Phase 9 — Repeatable, idempotent SQLite integration
    db_result = load_into_sqlite(DB_PATH, backup_rows, cleaned_rows, cleaning_log, report)
    print(f"[Phase 9] SQLite updated ({db_result['engine']}): {db_result['table_counts']}")
    print("Done! Originals in server/data/ were not modified.")


if __name__ == "__main__":
    main()
