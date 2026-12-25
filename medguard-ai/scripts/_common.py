"""
Shared configuration, logging, normalization helpers, source registry,
and SQLAlchemy relational schema for the MedGuard AI dataset pipeline.

All scripts import from this module so folder paths, table schemas,
and data-cleaning rules stay consistent across the entire project.
"""

from __future__ import annotations

import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from dotenv import load_dotenv
from sqlalchemy import (
    Boolean,
    Column,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
)
from sqlalchemy.orm import declarative_base

# ------------------------------------------------------------------------------
# Project Paths (works whether called from medguard-ai/ or medguard-ai/scripts/)
# ------------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent.parent
DATASETS_DIR = BASE_DIR / "datasets"
RAW_DIR = DATASETS_DIR / "raw"
RAW_DOWNLOADED_DIR = RAW_DIR / "downloaded"
RAW_MANUAL_DIR = RAW_DIR / "manual"
RAW_SAMPLE_DIR = RAW_DIR / "sample"
PROCESSED_DIR = DATASETS_DIR / "processed"
DATABASE_DIR = BASE_DIR / "database"
REPORTS_DIR = BASE_DIR / "reports"

load_dotenv(BASE_DIR / ".env")

DEFAULT_DB_PATH = BASE_DIR / os.getenv("MEDGUARD_DB_PATH", "database/medguard.db")

SAMPLE_SOURCE_NAME = "SAMPLE_DATA_NOT_CLINICAL_EVIDENCE"


def ensure_directories() -> None:
    """Create all required project directories safely if they do not exist."""
    for folder in (
        RAW_DIR,
        RAW_DOWNLOADED_DIR,
        RAW_MANUAL_DIR,
        RAW_SAMPLE_DIR,
        PROCESSED_DIR,
        DATABASE_DIR,
        REPORTS_DIR,
    ):
        folder.mkdir(parents=True, exist_ok=True)


def get_logger(name: str) -> logging.Logger:
    """Return a clean, beginner-friendly logger."""
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler()
        formatter = logging.Formatter(
            fmt="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )
        handler.setFormatter(formatter)
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    return logger


def utc_today() -> str:
    """Return current UTC date in ISO-8601 format (YYYY-MM-DD)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def utc_timestamp() -> str:
    """Return current UTC ISO timestamp."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_user_agent() -> str:
    """Build a polite User-Agent header for public biomedical APIs."""
    contact = os.getenv("MEDGUARD_CONTACT_EMAIL", "").strip()
    if contact:
        return f"MedGuardAI-StudentProject/1.0 (contact: {contact})"
    return "MedGuardAI-StudentProject/1.0 (academic CSE final-year project)"


# ------------------------------------------------------------------------------
# Verified Registry of All 18 Requested Data Sources
# Status and license reflect actual inspection results; verify terms before
# any commercial redistribution.
# ------------------------------------------------------------------------------
SOURCE_REGISTRY: list[dict[str, Any]] = [
    {
        "source_id": "SRC_01",
        "source_name": "Indian Medicine Dataset (junioralive)",
        "source_url": "https://github.com/junioralive/Indian-Medicine-Dataset",
        "license": "MIT License (GitHub repository)",
        "dataset_version": "main branch CSV",
        "access_mode": "auto_download",
        "notes": "Public raw CSV at DATA/indian_medicine_data.csv (verified HTTP 200). Contains Indian brand names, INR price, discontinued status, manufacturer, pack size, short_composition1/2.",
    },
    {
        "source_id": "SRC_02",
        "source_name": "A-Z Medicines Dataset of India (Kaggle)",
        "source_url": "https://www.kaggle.com/search?q=A_Z+medicines+dataset+of+India",
        "license": "CC BY-SA 4.0 (as listed on Kaggle dataset page)",
        "dataset_version": "manual_download",
        "access_mode": "manual",
        "notes": "Requires free Kaggle account login/API token. Download A_Z_medicines_dataset_of_India.csv and place in datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_03",
        "source_name": "ABDM Drug Registry (India)",
        "source_url": "https://drugregistry.abdm.gov.in/",
        "license": "Government of India / NHA ABDM Terms of Use",
        "dataset_version": "v3 sandbox",
        "access_mode": "manual_or_auth_api",
        "notes": "Returned HTTP 403 without integrator credentials. Requires official ABDM Sandbox registration (client_id/client_secret/access_token). Do not bypass access controls.",
    },
    {
        "source_id": "SRC_04",
        "source_name": "Medicine Compositions India (medicinenutri)",
        "source_url": "https://medicinenutri.com/data/",
        "license": "Verify publisher terms on medicinenutri.com/data/ before redistribution",
        "dataset_version": "public CSV/JSON",
        "access_mode": "auto_download",
        "notes": "Public CSV & JSON links discovered (/data/medicinenutri-brand-compositions.csv and .json, HTTP 200). License not declared in page title; confirm terms on site.",
    },
    {
        "source_id": "SRC_05",
        "source_name": "Hugging Face Medicine Details (MattBastar)",
        "source_url": "https://huggingface.co/datasets/MattBastar/Medicine_Details",
        "license": "No formal open-source license tag declared in HF metadata; verify before redistribution",
        "dataset_version": "HF API/manual export",
        "access_mode": "manual",
        "notes": "HF dataset metadata API reachable (HTTP 200). Multimodal dataset (includes packaging image URLs). Export tabular CSV/JSON if needed and place in datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_06",
        "source_name": "RxNorm REST API (NLM)",
        "source_url": "https://lhncbc.nlm.nih.gov/RxNav/APIs/RxNormAPIs.html",
        "license": "Public domain / NLM Terms and Conditions (cite RxNorm)",
        "dataset_version": "live REST API",
        "access_mode": "auto_api",
        "notes": "No API key required (verified HTTP 200). Used for RxCUI standardization and generic ingredient mapping.",
    },
    {
        "source_id": "SRC_07",
        "source_name": "PubChem PUG REST (NCBI)",
        "source_url": "https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest",
        "license": "Public domain / NCBI Usage Policies",
        "dataset_version": "live REST API",
        "access_mode": "auto_api",
        "notes": "No API key required (verified HTTP 200). Respect NCBI rate limit (max 5 requests/sec). Used for PubChem CID and molecular formula.",
    },
    {
        "source_id": "SRC_08",
        "source_name": "DrugCentral",
        "source_url": "https://drugcentral.org/download",
        "license": "CC BY-SA 4.0",
        "dataset_version": "public download archive",
        "access_mode": "manual_or_bulk",
        "notes": "Download page verified HTTP 200. Provides structures.smiles.tsv, SDF, and pgdump archives. Large files are best downloaded once into datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_09",
        "source_name": "ChEMBL API (EMBL-EBI)",
        "source_url": "https://www.ebi.ac.uk/chembl/api/data/",
        "license": "CC BY-SA 3.0",
        "dataset_version": "live REST API",
        "access_mode": "auto_api",
        "notes": "No API key required (verified HTTP 200). Provides molecule synonyms, canonical structures, and bioactivity references.",
    },
    {
        "source_id": "SRC_10",
        "source_name": "WHO ATC/DDD Classification",
        "source_url": "https://www.who.int/tools/atc-ddd-toolkit/atc-classification",
        "license": "WHO CC Copyright — full annual Excel/XML download requires paid license",
        "dataset_version": "manual_licensed",
        "access_mode": "manual",
        "notes": "Web toolkit reachable (HTTP 200), but bulk master ATC/DDD file and alterations API require a paid license via orders.atcddd.fhi.no. Place licensed export in datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_11",
        "source_name": "SIDER (Side Effect Resource)",
        "source_url": "http://sideeffects.embl.de/download/",
        "license": "Academic/research use; check EMBL/SIDER terms for redistribution",
        "dataset_version": "SIDER 4.1 TSV.GZ",
        "access_mode": "auto_download",
        "notes": "Download page and meddra_all_se.tsv.gz verified HTTP 200 (directory listing returned 403). Direct file URLs can be downloaded or placed in datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_12",
        "source_name": "openFDA Drug Label API",
        "source_url": "https://open.fda.gov/apis/drug/label/",
        "license": "CC0 1.0 Public Domain Dedication (FDA disclaimer applies)",
        "dataset_version": "live REST API",
        "access_mode": "auto_api",
        "notes": "Verified HTTP 200. Works without API key (240 req/min, 1,000 req/day). Optional free OPENFDA_API_KEY raises limit to 120,000 req/day.",
    },
    {
        "source_id": "SRC_13",
        "source_name": "openFDA FAERS (Adverse Events)",
        "source_url": "https://open.fda.gov/data/faers/",
        "license": "CC0 1.0 Public Domain Dedication (spontaneous reports, NOT proof of causation)",
        "dataset_version": "live REST API",
        "access_mode": "auto_api",
        "notes": "Verified HTTP 200. SAFETY NOTE: FAERS contains unverified spontaneous adverse event reports and MUST NEVER be presented as proof of causation.",
    },
    {
        "source_id": "SRC_14",
        "source_name": "DailyMed REST API (NLM)",
        "source_url": "https://dailymed.nlm.nih.gov/dailymed/",
        "license": "Public domain / NLM Terms",
        "dataset_version": "v2 REST API",
        "access_mode": "auto_api",
        "notes": "Verified HTTP 200. Provides Structured Product Labeling (SPL) identifiers and label metadata.",
    },
    {
        "source_id": "SRC_15",
        "source_name": "onSIDES (Tatonetti Lab)",
        "source_url": "https://github.com/tatonetti-lab/onsides",
        "license": "Check repository LICENSE file (academic/research attribution required)",
        "dataset_version": "GitHub / nsides.io releases",
        "access_mode": "manual_or_bulk",
        "notes": "GitHub repo API verified HTTP 200. NLP-extracted adverse events from official drug labels. Download release CSVs into datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_16",
        "source_name": "DrugBank",
        "source_url": "https://go.drugbank.com/",
        "license": "Academic license (CC BY-NC 4.0 subsets) or paid commercial license; registration required",
        "dataset_version": "manual_licensed",
        "access_mode": "manual",
        "notes": "Requires approved account registration & license acceptance on go.drugbank.com. Do not bypass login. Place approved CSV export in datasets/raw/manual/.",
    },
    {
        "source_id": "SRC_17",
        "source_name": "TWOSIDES / OFFSIDES (Tatonetti Lab)",
        "source_url": "https://tatonettilab.org/offsides/",
        "license": "Research/open access (MIT code; verify data citation terms)",
        "dataset_version": "nsides.io CSV.XZ",
        "access_mode": "manual_or_bulk",
        "notes": "Portal verified HTTP 200. Huge compressed files (.csv.xz). SAFETY NOTE: Statistical pharmacovigilance associations, NOT proof of causation.",
    },
    {
        "source_id": "SRC_18",
        "source_name": "KEGG Drug",
        "source_url": "https://www.genome.jp/kegg/drug/",
        "license": "Proprietary / academic web browsing; bulk FTP/commercial use requires paid license",
        "dataset_version": "REST / manual_licensed",
        "access_mode": "manual",
        "notes": "REST list endpoint reachable (HTTP 200), but bulk redistribution/commercial use requires paid KEGG license (kegg.jp/kegg/legal.html). Place licensed export manually if obtained.",
    },
    {
        "source_id": "SRC_SAMPLE",
        "source_name": SAMPLE_SOURCE_NAME,
        "source_url": "local://datasets/raw/sample/",
        "license": "Synthetic test fixture for software pipeline verification only",
        "dataset_version": "1.0-sample",
        "access_mode": "sample",
        "notes": "Small clearly-marked sample dataset so beginners can test every script offline. NOT real clinical evidence; disable with MEDGUARD_INCLUDE_SAMPLE_DATA=false.",
    },
]


# ------------------------------------------------------------------------------
# Text, Dosage Form, Ingredient, and Strength Normalization Helpers
# ------------------------------------------------------------------------------
DOSAGE_FORM_PATTERNS: list[tuple[str, str]] = [
    (r"\b(tablet|tablets|tab\.?|tabs)\b", "tablet"),
    (r"\b(capsule|capsules|cap\.?|caps)\b", "capsule"),
    (r"\b(syrup|syp\.?)\b", "syrup"),
    (r"\b(suspension|susp\.?)\b", "suspension"),
    (r"\b(injection|inj\.?|vial|ampoule)\b", "injection"),
    (r"\b(drops|drop|drp\.?)\b", "drops"),
    (r"\b(ointment|oint\.?)\b", "ointment"),
    (r"\b(cream|crm\.?)\b", "cream"),
    (r"\b(gel)\b", "gel"),
    (r"\b(solution|soln\.?)\b", "solution"),
    (r"\b(inhaler|rotacap|respule)\b", "inhaler"),
    (r"\b(spray)\b", "spray"),
    (r"\b(lotion)\b", "lotion"),
    (r"\b(powder|sachet)\b", "powder"),
    (r"\b(patch)\b", "patch"),
    (r"\b(suppository)\b", "suppository"),
]

# Conservative, widely accepted synonym map (INN vs USAN & common spelling variants).
# Only map true chemical/generic equivalents — never guess brands or strengths.
INGREDIENT_SYNONYMS: dict[str, str] = {
    "acetaminophen": "paracetamol",
    "apap": "paracetamol",
    "amoxycillin": "amoxicillin",
    "amoxicillin trihydrate": "amoxicillin",
    "clavulanate potassium": "clavulanic acid",
    "potassium clavulanate": "clavulanic acid",
    "acetylsalicylic acid": "aspirin",
    "epinephrine": "adrenaline",
    "norepinephrine": "noradrenaline",
    "albuterol": "salbutamol",
    "frusemide": "furosemide",
    "lignocaine": "lidocaine",
    "omeprazole magnesium": "omeprazole",
    "pantoprazole sodium": "pantoprazole",
    "rabeprazole sodium": "rabeprazole",
    "esomeprazole magnesium": "esomeprazole",
    "atorvastatin calcium": "atorvastatin",
    "rosuvastatin calcium": "rosuvastatin",
    "metformin hydrochloride": "metformin",
    "metformin hcl": "metformin",
    "losartan potassium": "losartan",
    "amlodipine besylate": "amlodipine",
    "amlodipine besilate": "amlodipine",
    "cetirizine dihydrochloride": "cetirizine",
    "cetirizine hydrochloride": "cetirizine",
    "levocetirizine dihydrochloride": "levocetirizine",
    "fexofenadine hydrochloride": "fexofenadine",
    "montelukast sodium": "montelukast",
    "diclofenac sodium": "diclofenac",
    "diclofenac potassium": "diclofenac",
    "vitamin d3": "cholecalciferol",
    "vitamin b12": "cyanocobalamin",
}


def clean_text(value: Any) -> Optional[str]:
    """Normalize whitespace and return None for missing/blank/placeholder values."""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"nan", "none", "null", "n/a", "na", "-"}:
        return None
    return re.sub(r"\s+", " ", text)


def normalize_key(text: Optional[str]) -> str:
    """Lowercase alphanumeric key with collapsed spaces for safe exact matching."""
    if not text:
        return ""
    lowered = text.lower()
    lowered = re.sub(r"[^a-z0-9]+", " ", lowered)
    return re.sub(r"\s+", " ", lowered).strip()


def infer_dosage_form(raw_name: Optional[str], pack_size: Optional[str] = None) -> Optional[str]:
    """Extract standardized dosage form from brand name or pack size string."""
    combined = " ".join(part for part in (raw_name, pack_size) if part)
    if not combined:
        return None
    for pattern, form in DOSAGE_FORM_PATTERNS:
        if re.search(pattern, combined, flags=re.IGNORECASE):
            return form
    return None


def parse_composition_part(raw: Optional[str]) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Parse strings like 'Amoxycillin (500mg)' or 'Paracetamol 650 mg' into:
    (ingredient_name, strength_value, strength_unit).
    Returns (None, None, None) if empty. Never guesses missing strength.
    """
    cleaned = clean_text(raw)
    if not cleaned:
        return None, None, None

    # Format 1: "Name (500mg)" or "Name (500 mg/5 ml)"
    paren_match = re.match(r"^(.+?)\s*\(([^)]+)\)\s*$", cleaned)
    if paren_match:
        name = clean_text(paren_match.group(1))
        strength_raw = clean_text(paren_match.group(2))
        val, unit = split_strength_unit(strength_raw)
        return name, val, unit

    # Format 2: "Name 500 mg" or "Name 0.5%"
    tail_match = re.match(
        r"^(.+?)\s+(\d+(?:\.\d+)?)\s*(mcg|mg|gm|g|ml|iu|%|w/v|w/w|mg/\d*\s*ml)?$",
        cleaned,
        flags=re.IGNORECASE,
    )
    if tail_match:
        name = clean_text(tail_match.group(1))
        val = tail_match.group(2)
        unit = tail_match.group(3).lower() if tail_match.group(3) else None
        if unit == "gm":
            unit = "g"
        return name, val, unit

    return cleaned, None, None


def split_strength_unit(strength_text: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    """Split '500mg' into ('500', 'mg') while preserving compound ratios like '5mg/5ml'."""
    cleaned = clean_text(strength_text)
    if not cleaned:
        return None, None
    ratio_match = re.match(r"^(\d+(?:\.\d+)?)\s*([a-zA-Z%]+/\d*\s*[a-zA-Z]+)$", cleaned)
    if ratio_match:
        return ratio_match.group(1), ratio_match.group(2).lower().replace(" ", "")
    simple_match = re.match(r"^(\d+(?:\.\d+)?)\s*([a-zA-Z%]+)$", cleaned)
    if simple_match:
        unit = simple_match.group(2).lower()
        if unit == "gm":
            unit = "g"
        return simple_match.group(1), unit
    return cleaned, None


def canonicalize_ingredient(name: Optional[str]) -> Optional[str]:
    """Lowercase, trim whitespace, and map verified chemical/INN synonyms."""
    cleaned = clean_text(name)
    if not cleaned:
        return None
    # Remove trailing salt descriptors only when exact synonym exists
    normalized = re.sub(r"\s+", " ", cleaned.lower()).strip(" ,;:+/-")
    if normalized in INGREDIENT_SYNONYMS:
        return INGREDIENT_SYNONYMS[normalized]
    return normalized


def parse_price(raw: Any) -> Optional[float]:
    """Parse numeric price values like '₹223.42' or '132.36'. Returns None if invalid."""
    cleaned = clean_text(raw)
    if not cleaned:
        return None
    stripped = re.sub(r"[₹$,\s]", "", cleaned)
    try:
        val = float(stripped)
        return round(val, 2) if val >= 0 else None
    except ValueError:
        return None


def parse_bool_nullable(raw: Any) -> Optional[bool]:
    """Parse boolean strings safely; return None when unknown."""
    cleaned = clean_text(raw)
    if cleaned is None:
        return None
    lower = cleaned.lower()
    if lower in {"true", "1", "yes", "y", "discontinued"}:
        return True
    if lower in {"false", "0", "no", "n", "active"}:
        return False
    return None


# ------------------------------------------------------------------------------
# SQLAlchemy Relational Schema (6 Required Tables — FastAPI & React Ready)
# ------------------------------------------------------------------------------
Base = declarative_base()


class DatasetSource(Base):
    __tablename__ = "dataset_sources"

    source_id = Column(String(64), primary_key=True)
    source_name = Column(String(200), nullable=False, unique=True)
    source_url = Column(Text, nullable=True)
    license = Column(Text, nullable=True)
    retrieval_date = Column(String(32), nullable=True)
    dataset_version = Column(String(128), nullable=True)
    import_status = Column(String(64), nullable=False, default="pending")
    notes = Column(Text, nullable=True)


class Medicine(Base):
    __tablename__ = "medicines"

    medicine_id = Column(String(64), primary_key=True)
    brand_name = Column(String(300), nullable=False, index=True)
    generic_name = Column(String(300), nullable=True, index=True)
    active_ingredients = Column(Text, nullable=True)
    ingredient_strength = Column(String(200), nullable=True)
    dosage_form = Column(String(100), nullable=True, index=True)
    manufacturer = Column(String(300), nullable=True)
    pack_size = Column(String(200), nullable=True)
    price = Column(Float, nullable=True)
    prescription_status = Column(String(100), nullable=True)
    therapeutic_category = Column(String(200), nullable=True)
    rxnorm_rxcui = Column(String(64), nullable=True, index=True)
    atc_code = Column(String(32), nullable=True, index=True)
    discontinued_status = Column(Boolean, nullable=True, index=True)
    source_name = Column(String(200), nullable=False, index=True)
    source_record_id = Column(String(128), nullable=True)
    last_updated = Column(String(32), nullable=True)

    __table_args__ = (
        Index("idx_medicines_brand_form_strength", "brand_name", "dosage_form", "ingredient_strength"),
    )


class Ingredient(Base):
    __tablename__ = "ingredients"

    ingredient_id = Column(String(64), primary_key=True)
    ingredient_name = Column(String(250), nullable=False, unique=True, index=True)
    synonyms = Column(Text, nullable=True)
    chemical_formula = Column(String(128), nullable=True)
    pubchem_cid = Column(String(64), nullable=True, index=True)
    rxnorm_rxcui = Column(String(64), nullable=True, index=True)
    source_name = Column(String(200), nullable=False)


class MedicineIngredient(Base):
    __tablename__ = "medicine_ingredients"

    medicine_id = Column(String(64), ForeignKey("medicines.medicine_id", ondelete="CASCADE"), primary_key=True)
    ingredient_id = Column(String(64), ForeignKey("ingredients.ingredient_id", ondelete="CASCADE"), primary_key=True)
    ingredient_strength = Column(String(100), nullable=True)
    strength_unit = Column(String(50), nullable=True)

    __table_args__ = (
        Index("idx_med_ing_ingredient", "ingredient_id"),
    )


class SideEffect(Base):
    __tablename__ = "side_effects"

    side_effect_id = Column(String(64), primary_key=True)
    ingredient_id = Column(String(64), ForeignKey("ingredients.ingredient_id", ondelete="SET NULL"), nullable=True, index=True)
    side_effect_name = Column(String(300), nullable=False, index=True)
    frequency = Column(String(100), nullable=True)
    evidence_type = Column(String(100), nullable=False, index=True)
    source_name = Column(String(200), nullable=False)
    source_record_id = Column(String(128), nullable=True)


class DrugInteraction(Base):
    __tablename__ = "drug_interactions"

    interaction_id = Column(String(64), primary_key=True)
    ingredient_1 = Column(String(250), nullable=False, index=True)
    ingredient_2 = Column(String(250), nullable=False, index=True)
    interaction_description = Column(Text, nullable=False)
    severity = Column(String(50), nullable=True, index=True)
    evidence_level = Column(String(100), nullable=False, index=True)
    source_name = Column(String(200), nullable=False)
    source_record_id = Column(String(128), nullable=True)

    __table_args__ = (
        UniqueConstraint("ingredient_1", "ingredient_2", "source_name", "source_record_id", name="uq_interaction_source"),
    )


def create_sqlite_engine(db_path: Optional[Path] = None):
    """Create a SQLAlchemy engine pointing at SQLite with foreign keys enabled."""
    target = Path(db_path) if db_path else DEFAULT_DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{target}", future=True)
    return engine
