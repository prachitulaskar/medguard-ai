"""
Script 1: download_datasets.py
Downloads publicly accessible datasets and API records WITHOUT bypassing
any login, access restriction, or paid subscription.

Public sources downloaded automatically (when reachable):
  - Indian Medicine Dataset (junioralive GitHub raw CSV) — MIT License
  - Medicine Compositions India (medicinenutri CSV) — verify site terms
  - SIDER 4.1 side effects (meddra_all_se.tsv.gz & drug_names.tsv) — academic use
  - RxNorm REST API (NLM) — RxCUI enrichment
  - PubChem PUG REST API (NCBI) — CID & molecular formula enrichment
  - ChEMBL API (EMBL-EBI) — synonym & molecule metadata enrichment
  - openFDA Drug Label API — regulatory label side effects/warnings (CC0)
  - openFDA FAERS API — spontaneous reports (tagged NOT proof of causation)
  - DailyMed REST API — SPL label IDs

Run from medguard-ai/:
    python scripts/download_datasets.py
    python scripts/download_datasets.py --skip-apis
    python scripts/download_datasets.py --api-limit 15
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    PROCESSED_DIR,
    RAW_DOWNLOADED_DIR,
    ensure_directories,
    get_logger,
    get_user_agent,
    utc_today,
)

logger = get_logger("download_datasets")

# Public direct-download URLs verified during source audit
DIRECT_DOWNLOADS: list[dict[str, str]] = [
    {
        "key": "indian_medicine_data",
        "source_name": "Indian Medicine Dataset (junioralive)",
        "url": "https://raw.githubusercontent.com/junioralive/Indian-Medicine-Dataset/main/DATA/indian_medicine_data.csv",
        "filename": "indian_medicine_data.csv",
    },
    {
        "key": "medicinenutri_compositions",
        "source_name": "Medicine Compositions India (medicinenutri)",
        "url": "https://medicinenutri.com/data/medicinenutri-brand-compositions.csv",
        "filename": "medicinenutri-brand-compositions.csv",
    },
    {
        "key": "sider_meddra_all_se",
        "source_name": "SIDER (Side Effect Resource)",
        "url": "http://sideeffects.embl.de/media/download/meddra_all_se.tsv.gz",
        "filename": "sider_meddra_all_se.tsv.gz",
    },
    {
        "key": "sider_drug_names",
        "source_name": "SIDER (Side Effect Resource)",
        "url": "http://sideeffects.embl.de/media/download/drug_names.tsv",
        "filename": "sider_drug_names.tsv",
    },
]

# Starter ingredient list used when no local catalog has been cleaned yet
DEFAULT_SEED_INGREDIENTS = [
    "paracetamol",
    "amoxicillin",
    "clavulanic acid",
    "azithromycin",
    "pantoprazole",
    "omeprazole",
    "metformin",
    "atorvastatin",
    "amlodipine",
    "losartan",
    "ibuprofen",
    "diclofenac",
    "aspirin",
    "cetirizine",
    "levocetirizine",
    "fexofenadine",
    "montelukast",
    "warfarin",
    "lisinopril",
    "ciprofloxacin",
]


def download_file(url: str, destination: Path, timeout: int = 60, force: bool = False) -> bool:
    """Stream-download a public file safely. Skips if already downloaded unless --force."""
    if destination.exists() and destination.stat().st_size > 0 and not force:
        logger.info("Already downloaded (skipping): %s", destination.name)
        return True

    headers = {"User-Agent": get_user_agent()}
    temp_path = destination.with_suffix(destination.suffix + ".part")
    try:
        logger.info("Downloading %s ...", url)
        with requests.get(url, headers=headers, stream=True, timeout=timeout) as resp:
            if resp.status_code != 200:
                logger.warning("Skipped %s (HTTP %s). Use manual download if restricted.", url, resp.status_code)
                return False
            with open(temp_path, "wb") as out:
                for chunk in resp.iter_content(chunk_size=65536):
                    if chunk:
                        out.write(chunk)
        temp_path.replace(destination)
        size_mb = destination.stat().st_size / (1024 * 1024)
        logger.info("Saved %s (%.2f MB)", destination.name, size_mb)
        return True
    except Exception as exc:
        logger.warning("Download failed for %s: %s", url, exc)
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)
        return False


def verify_gzip_integrity(path: Path) -> bool:
    """Verify a downloaded .gz file is readable."""
    if not path.exists() or not path.name.endswith(".gz"):
        return True
    try:
        with gzip.open(path, "rb") as gz:
            gz.read(1024)
        return True
    except Exception as exc:
        logger.warning("Corrupt gzip file %s: %s", path.name, exc)
        return False


def query_rxnorm(client: httpx.Client, ingredient: str) -> dict[str, Any]:
    """Look up standardized RxCUI and official RxNorm name (no API key required)."""
    url = "https://rxnav.nlm.nih.gov/REST/rxcui.json"
    resp = client.get(url, params={"name": ingredient, "search": 1})
    if resp.status_code != 200:
        return {}
    data = resp.json()
    ids = data.get("idGroup", {}).get("rxnormId", [])
    if not ids:
        # Fallback to approximate match (recorded separately — never treated as exact)
        approx = client.get(
            "https://rxnav.nlm.nih.gov/REST/approximateTerm.json",
            params={"term": ingredient, "maxEntries": 1},
        )
        if approx.status_code != 200:
            return {}
        candidates = approx.json().get("approximateGroup", {}).get("candidate", [])
        if not candidates:
            return {}
        return {
            "rxnorm_rxcui": candidates[0].get("rxcui"),
            "rxnorm_match_type": "approximate",
            "rxnorm_score": candidates[0].get("score"),
        }
    return {
        "rxnorm_rxcui": str(ids[0]),
        "rxnorm_match_type": "exact",
        "rxnorm_score": "100",
    }


def query_pubchem(client: httpx.Client, ingredient: str) -> dict[str, Any]:
    """Fetch PubChem CID and molecular formula (polite rate limit: <=5 req/sec)."""
    from urllib.parse import quote

    encoded_name = quote(ingredient, safe="")
    url = f"https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/{encoded_name}/property/MolecularFormula/JSON"
    resp = client.get(url)
    if resp.status_code != 200:
        return {}
    props = resp.json().get("PropertyTable", {}).get("Properties", [])
    if not props:
        return {}
    return {
        "pubchem_cid": str(props[0].get("CID", "")),
        "chemical_formula": props[0].get("MolecularFormula"),
    }


def query_chembl(client: httpx.Client, ingredient: str) -> dict[str, Any]:
    """Fetch ChEMBL molecule ID and known synonyms."""
    resp = client.get(
        "https://www.ebi.ac.uk/chembl/api/data/molecule.json",
        params={"pref_name__iexact": ingredient, "limit": 1},
    )
    if resp.status_code != 200:
        return {}
    mols = resp.json().get("molecules", [])
    if not mols:
        return {}
    syns = [
        s.get("molecule_synonym")
        for s in (mols[0].get("molecule_synonyms") or [])[:12]
        if s.get("molecule_synonym")
    ]
    return {
        "chembl_id": mols[0].get("molecule_chembl_id"),
        "chembl_synonyms": "; ".join(dict.fromkeys(syns)),
    }


def query_dailymed(client: httpx.Client, ingredient: str) -> dict[str, Any]:
    """Fetch DailyMed SPL reference set ID."""
    resp = client.get(
        "https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json",
        params={"drug_name": ingredient, "pagesize": 1},
    )
    if resp.status_code != 200:
        return {}
    items = resp.json().get("data", [])
    if not items:
        return {}
    return {
        "dailymed_setid": items[0].get("setid"),
        "dailymed_title": items[0].get("title"),
    }


def query_openfda_label(client: httpx.Client, ingredient: str, api_key: str) -> list[dict[str, Any]]:
    """Fetch official FDA label adverse_reactions excerpt (CC0)."""
    params: dict[str, Any] = {
        "search": f'openfda.generic_name:"{ingredient}"',
        "limit": 1,
    }
    if api_key:
        params["api_key"] = api_key
    resp = client.get("https://api.fda.gov/drug/label.json", params=params)
    if resp.status_code != 200:
        return []
    results = resp.json().get("results", [])
    if not results:
        return []
    rec = results[0]
    set_id = (rec.get("set_id") or "")
    adverse = rec.get("adverse_reactions") or []
    rows: list[dict[str, Any]] = []
    if adverse:
        excerpt = adverse[0][:500].replace("\n", " ").strip()
        rows.append(
            {
                "ingredient_name": ingredient,
                "side_effect_name": excerpt,
                "frequency": None,
                "evidence_type": "regulatory_label",
                "source_name": "openFDA Drug Label API",
                "source_record_id": set_id or ingredient,
            }
        )
    return rows


def query_openfda_faers(client: httpx.Client, ingredient: str, api_key: str) -> list[dict[str, Any]]:
    """
    Fetch top spontaneous adverse-event reaction terms from openFDA FAERS.
    IMPORTANT SAFETY RULE: Tagged as 'spontaneous_report_faers' — NEVER proof of causation.
    """
    params: dict[str, Any] = {
        "search": f'patient.drug.openfda.generic_name:"{ingredient}"',
        "count": "patient.reaction.reactionmeddrapt.exact",
    }
    if api_key:
        params["api_key"] = api_key
    resp = client.get("https://api.fda.gov/drug/event.json", params=params)
    if resp.status_code != 200:
        return []
    terms = resp.json().get("results", [])[:5]
    rows: list[dict[str, Any]] = []
    for item in terms:
        term = item.get("term")
        count = item.get("count")
        if term:
            rows.append(
                {
                    "ingredient_name": ingredient,
                    "side_effect_name": str(term).title(),
                    "frequency": f"{count} spontaneous FAERS reports (NOT causation)",
                    "evidence_type": "spontaneous_report_faers",
                    "source_name": "openFDA FAERS (Adverse Events)",
                    "source_record_id": f"{ingredient}:{term}",
                }
            )
    return rows


def run_api_enrichment(limit: int) -> dict[str, int]:
    """Query public REST APIs for seed/known ingredients and save raw JSON/CSV snapshots."""
    api_key = os.getenv("OPENFDA_API_KEY", "").strip()
    ingredients = DEFAULT_SEED_INGREDIENTS[:limit]

    # If local cleaned ingredients exist, append additional ones up to limit
    cleaned_ing_path = PROCESSED_DIR / "ingredients_cleaned.csv"
    if cleaned_ing_path.exists():
        try:
            df = pd.read_csv(cleaned_ing_path, dtype=str)
            extra = [x.strip().lower() for x in df["ingredient_name"].dropna().tolist() if x.strip()]
            combined = list(dict.fromkeys(extra + DEFAULT_SEED_INGREDIENTS))
            ingredients = combined[:limit]
        except Exception as exc:
            logger.warning("Could not read existing ingredients_cleaned.csv: %s", exc)

    headers = {"User-Agent": get_user_agent(), "Accept": "application/json"}
    ingredient_records: list[dict[str, Any]] = []
    label_rows: list[dict[str, Any]] = []
    faers_rows: list[dict[str, Any]] = []

    logger.info("Querying public APIs (RxNorm, PubChem, ChEMBL, DailyMed, openFDA) for %d ingredients...", len(ingredients))

    with httpx.Client(headers=headers, timeout=15.0, follow_redirects=True) as client:
        for idx, ing in enumerate(ingredients, start=1):
            logger.info("[%d/%d] Enriching '%s' ...", idx, len(ingredients), ing)
            rec: dict[str, Any] = {"ingredient_name": ing, "retrieval_date": utc_today()}
            for fn, label in (
                (lambda: query_rxnorm(client, ing), "RxNorm"),
                (lambda: query_pubchem(client, ing), "PubChem"),
                (lambda: query_chembl(client, ing), "ChEMBL"),
                (lambda: query_dailymed(client, ing), "DailyMed"),
            ):
                try:
                    rec.update(fn())
                except Exception as exc:
                    logger.warning("  %s lookup failed for %s: %s", label, ing, exc)
                time.sleep(0.22)  # Stay politely below PubChem's 5 req/sec limit

            try:
                label_rows.extend(query_openfda_label(client, ing, api_key))
            except Exception as exc:
                logger.warning("  openFDA label failed for %s: %s", ing, exc)
            time.sleep(0.25)

            try:
                faers_rows.extend(query_openfda_faers(client, ing, api_key))
            except Exception as exc:
                logger.warning("  openFDA FAERS failed for %s: %s", ing, exc)
            time.sleep(0.25)

            ingredient_records.append(rec)

    api_dir = RAW_DOWNLOADED_DIR / "api_snapshots"
    api_dir.mkdir(parents=True, exist_ok=True)

    (api_dir / "ingredient_api_enrichment.json").write_text(
        json.dumps(ingredient_records, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    if label_rows:
        pd.DataFrame(label_rows).to_csv(api_dir / "openfda_label_side_effects.csv", index=False)
    if faers_rows:
        pd.DataFrame(faers_rows).to_csv(api_dir / "openfda_faers_reports.csv", index=False)

    logger.info(
        "API snapshots saved: %d ingredients, %d openFDA label rows, %d FAERS spontaneous report rows",
        len(ingredient_records),
        len(label_rows),
        len(faers_rows),
    )
    return {
        "api_ingredients": len(ingredient_records),
        "openfda_label_rows": len(label_rows),
        "openfda_faers_rows": len(faers_rows),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Download publicly accessible MedGuard AI datasets.")
    parser.add_argument("--skip-files", action="store_true", help="Skip direct CSV/TSV file downloads.")
    parser.add_argument("--skip-apis", action="store_true", help="Skip live REST API enrichment calls.")
    parser.add_argument("--force", action="store_true", help="Re-download files even if they already exist.")
    parser.add_argument(
        "--api-limit",
        type=int,
        default=int(os.getenv("MEDGUARD_API_LOOKUP_LIMIT", "25")),
        help="Max number of ingredients to query against live APIs (default: 25).",
    )
    args = parser.parse_args()

    ensure_directories()
    status_log: dict[str, Any] = {"run_date": utc_today(), "downloads": {}, "apis": {}}

    if not args.skip_files:
        for item in DIRECT_DOWNLOADS:
            dest = RAW_DOWNLOADED_DIR / item["filename"]
            ok = download_file(item["url"], dest, force=args.force)
            if ok and not verify_gzip_integrity(dest):
                ok = False
            status_log["downloads"][item["key"]] = {
                "source_name": item["source_name"],
                "url": item["url"],
                "file": str(dest.relative_to(RAW_DOWNLOADED_DIR.parent.parent)),
                "status": "downloaded" if ok else "failed_or_unavailable",
            }

    if not args.skip_apis:
        status_log["apis"] = run_api_enrichment(limit=max(1, args.api_limit))

    # Warn transparently about sources requiring manual download or license
    logger.info("Manual/licensed sources (NOT bypassed): A-Z Kaggle, ABDM, Hugging Face, DrugCentral, WHO ATC, onSIDES, DrugBank, TWOSIDES/OFFSIDES, KEGG Drug.")
    logger.info("Place manual files in datasets/raw/manual/ and run: python scripts/load_local_datasets.py")

    manifest_path = RAW_DOWNLOADED_DIR / "download_manifest.json"
    manifest_path.write_text(json.dumps(status_log, indent=2), encoding="utf-8")
    logger.info("Wrote download manifest -> %s", manifest_path)


if __name__ == "__main__":
    main()
