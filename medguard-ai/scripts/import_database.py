"""
Script 9: import_database.py
Creates/updates the normalized 6-table SQLite database (database/medguard.db)
using SQLAlchemy with foreign keys enabled and idempotent upsert logic
(safe to rerun anytime without creating duplicate rows).

Tables created (ready to connect directly to FastAPI + React):
  1. medicines
  2. ingredients
  3. medicine_ingredients
  4. side_effects
  5. drug_interactions
  6. dataset_sources

Run from medguard-ai/:
    python scripts/import_database.py
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import pandas as pd
from sqlalchemy import event, text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _common import (  # noqa: E402
    DEFAULT_DB_PATH,
    PROCESSED_DIR,
    Base,
    DatasetSource,
    DrugInteraction,
    Ingredient,
    Medicine,
    MedicineIngredient,
    SideEffect,
    clean_text,
    create_sqlite_engine,
    ensure_directories,
    get_logger,
    parse_bool_nullable,
    parse_price,
)

logger = get_logger("import_database")

CHUNK_SIZE = 500


def read_processed(filename: str) -> pd.DataFrame:
    path = PROCESSED_DIR / filename
    if not path.exists() or path.stat().st_size < 5:
        return pd.DataFrame()
    return pd.read_csv(path, dtype=str, keep_default_na=False, low_memory=False)


def upsert_rows(conn, model, rows: list[dict[str, Any]], pk_columns: list[str]) -> int:
    """Chunked SQLite INSERT ... ON CONFLICT DO UPDATE (completely idempotent)."""
    if not rows:
        return 0
    table = model.__table__
    update_cols = [c.name for c in table.columns if c.name not in pk_columns]

    total = 0
    for i in range(0, len(rows), CHUNK_SIZE):
        batch = rows[i : i + CHUNK_SIZE]
        stmt = sqlite_insert(table).values(batch)
        if update_cols:
            set_map = {col: getattr(stmt.excluded, col) for col in update_cols}
            stmt = stmt.on_conflict_do_update(index_elements=pk_columns, set_=set_map)
        else:
            stmt = stmt.on_conflict_do_nothing(index_elements=pk_columns)
        conn.execute(stmt)
        total += len(batch)
    return total


def main() -> None:
    ensure_directories()
    engine = create_sqlite_engine(DEFAULT_DB_PATH)

    # Enforce SQLite foreign key constraints on every connection
    @event.listens_for(engine, "connect")
    def _enable_fk(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()

    Base.metadata.create_all(engine)
    logger.info("Initialized SQLite schema at %s", DEFAULT_DB_PATH)

    # Load cleaned CSVs
    sources_df = read_processed("dataset_sources.csv")
    ings_df = read_processed("ingredients_cleaned.csv")
    meds_df = read_processed("medicines_cleaned.csv")
    links_df = read_processed("medicine_ingredients.csv")
    se_df = read_processed("side_effects_cleaned.csv")
    int_df = read_processed("drug_interactions_cleaned.csv")

    with engine.begin() as conn:
        # 1. dataset_sources
        source_rows = [
            {
                "source_id": clean_text(r.get("source_id")),
                "source_name": clean_text(r.get("source_name")),
                "source_url": clean_text(r.get("source_url")),
                "license": clean_text(r.get("license")),
                "retrieval_date": clean_text(r.get("retrieval_date")),
                "dataset_version": clean_text(r.get("dataset_version")),
                "import_status": clean_text(r.get("import_status")) or "pending",
                "notes": clean_text(r.get("notes")),
            }
            for _, r in sources_df.iterrows()
            if clean_text(r.get("source_id")) and clean_text(r.get("source_name"))
        ]
        n_sources = upsert_rows(conn, DatasetSource, source_rows, ["source_id"])

        # 2. ingredients (must import before FK child tables)
        ing_rows = [
            {
                "ingredient_id": clean_text(r.get("ingredient_id")),
                "ingredient_name": clean_text(r.get("ingredient_name")),
                "synonyms": clean_text(r.get("synonyms")),
                "chemical_formula": clean_text(r.get("chemical_formula")),
                "pubchem_cid": clean_text(r.get("pubchem_cid")),
                "rxnorm_rxcui": clean_text(r.get("rxnorm_rxcui")),
                "source_name": clean_text(r.get("source_name")) or "unknown_source",
            }
            for _, r in ings_df.iterrows()
            if clean_text(r.get("ingredient_id")) and clean_text(r.get("ingredient_name"))
        ]
        n_ings = upsert_rows(conn, Ingredient, ing_rows, ["ingredient_id"])

        # 3. medicines
        med_rows = [
            {
                "medicine_id": clean_text(r.get("medicine_id")),
                "brand_name": clean_text(r.get("brand_name")),
                "generic_name": clean_text(r.get("generic_name")),
                "active_ingredients": clean_text(r.get("active_ingredients")),
                "ingredient_strength": clean_text(r.get("ingredient_strength")),
                "dosage_form": clean_text(r.get("dosage_form")),
                "manufacturer": clean_text(r.get("manufacturer")),
                "pack_size": clean_text(r.get("pack_size")),
                "price": parse_price(r.get("price")),
                "prescription_status": clean_text(r.get("prescription_status")),
                "therapeutic_category": clean_text(r.get("therapeutic_category")),
                "rxnorm_rxcui": clean_text(r.get("rxnorm_rxcui")),
                "atc_code": clean_text(r.get("atc_code")),
                "discontinued_status": parse_bool_nullable(r.get("discontinued_status")),
                "source_name": clean_text(r.get("source_name")) or "unknown_source",
                "source_record_id": clean_text(r.get("source_record_id")),
                "last_updated": clean_text(r.get("last_updated")),
            }
            for _, r in meds_df.iterrows()
            if clean_text(r.get("medicine_id")) and clean_text(r.get("brand_name"))
        ]
        n_meds = upsert_rows(conn, Medicine, med_rows, ["medicine_id"])

        # 4. medicine_ingredients (filter to valid existing FKs)
        valid_med_ids = {r["medicine_id"] for r in med_rows}
        valid_ing_ids = {r["ingredient_id"] for r in ing_rows}
        link_rows = [
            {
                "medicine_id": clean_text(r.get("medicine_id")),
                "ingredient_id": clean_text(r.get("ingredient_id")),
                "ingredient_strength": clean_text(r.get("ingredient_strength")),
                "strength_unit": clean_text(r.get("strength_unit")),
            }
            for _, r in links_df.iterrows()
            if clean_text(r.get("medicine_id")) in valid_med_ids
            and clean_text(r.get("ingredient_id")) in valid_ing_ids
        ]
        n_links = upsert_rows(conn, MedicineIngredient, link_rows, ["medicine_id", "ingredient_id"])

        # 5. side_effects
        se_rows = [
            {
                "side_effect_id": clean_text(r.get("side_effect_id")),
                "ingredient_id": clean_text(r.get("ingredient_id"))
                if clean_text(r.get("ingredient_id")) in valid_ing_ids
                else None,
                "side_effect_name": clean_text(r.get("side_effect_name")),
                "frequency": clean_text(r.get("frequency")),
                "evidence_type": clean_text(r.get("evidence_type")) or "research_association",
                "source_name": clean_text(r.get("source_name")) or "unknown_source",
                "source_record_id": clean_text(r.get("source_record_id")),
            }
            for _, r in se_df.iterrows()
            if clean_text(r.get("side_effect_id")) and clean_text(r.get("side_effect_name"))
        ]
        n_se = upsert_rows(conn, SideEffect, se_rows, ["side_effect_id"])

        # 6. drug_interactions
        int_rows = [
            {
                "interaction_id": clean_text(r.get("interaction_id")),
                "ingredient_1": clean_text(r.get("ingredient_1")),
                "ingredient_2": clean_text(r.get("ingredient_2")),
                "interaction_description": clean_text(r.get("interaction_description")),
                "severity": clean_text(r.get("severity")),
                "evidence_level": clean_text(r.get("evidence_level")) or "research_association",
                "source_name": clean_text(r.get("source_name")) or "unknown_source",
                "source_record_id": clean_text(r.get("source_record_id")),
            }
            for _, r in int_df.iterrows()
            if clean_text(r.get("interaction_id"))
            and clean_text(r.get("ingredient_1"))
            and clean_text(r.get("ingredient_2"))
            and clean_text(r.get("interaction_description"))
        ]
        n_int = upsert_rows(conn, DrugInteraction, int_rows, ["interaction_id"])

        # Verify actual row counts stored in SQLite
        counts = {
            tbl: conn.execute(text(f"SELECT COUNT(*) FROM {tbl}")).scalar_one()
            for tbl in (
                "dataset_sources",
                "ingredients",
                "medicines",
                "medicine_ingredients",
                "side_effects",
                "drug_interactions",
            )
        }

    logger.info(
        "Upserted rows -> sources=%d, ingredients=%d, medicines=%d, links=%d, side_effects=%d, interactions=%d",
        n_sources,
        n_ings,
        n_meds,
        n_links,
        n_se,
        n_int,
    )
    logger.info("Current SQLite totals: %s", counts)


if __name__ == "__main__":
    main()
