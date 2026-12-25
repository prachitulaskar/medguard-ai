"""
FastAPI microservice bridging OpenCV preprocessing + Microsoft TrOCR
handwritten line recognition + CER/WER evaluation to the MedGuard AI Node app.

Start locally in VS Code PowerShell:
    cd medguard-ai
    .\\.venv\\Scripts\\Activate.ps1
    uvicorn ocr_service.app:app --host 127.0.0.1 --port 8001 --reload
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .evaluate import evaluate_entry, save_evaluation_result
from .preprocess import encode_png_data_url, preprocess_prescription_image
from .trocr_engine import TrOCREngine

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)-7s | %(message)s")
logger = logging.getLogger("medguard_ocr_service")

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB

app = FastAPI(title="MedGuard AI — OpenCV + TrOCR Service", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:3000",
        "http://localhost:3000",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)
trocr = TrOCREngine()


class EvaluationRequest(BaseModel):
    reference_text: str
    hypothesis_text: str
    reference_medicines: list[dict[str, str]] = []
    hypothesis_medicines: list[dict[str, str]] = []
    note: str = ""


async def _read_validated_upload(file: UploadFile) -> bytes:
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty image uploaded.")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Image exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.",
        )
    return raw


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "MedGuard AI OpenCV + TrOCR",
        "version": "1.1.0",
        "trocr": trocr.get_status(),
    }


@app.post("/reload-model")
def reload_model() -> dict[str, Any]:
    """Retry loading TrOCR weights without restarting uvicorn (e.g., after reconnecting internet)."""
    loaded = trocr.ensure_loaded(force_retry=True)
    return {
        "ok": loaded,
        "trocr": trocr.get_status(),
    }


@app.post("/preprocess")
async def preprocess_only(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await _read_validated_upload(file)
    try:
        result = preprocess_prescription_image(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "steps_applied": result.steps_applied,
        "warnings": result.warnings,
        "skew_angle_deg": result.skew_angle_deg,
        "line_count": len(result.lines),
        "preprocessed_preview_data_url": encode_png_data_url(result.enhanced_gray),
        "overlay_preview_data_url": encode_png_data_url(result.overlay_preview_bgr),
        "lines": [line.to_api_dict() for line in result.lines],
    }


@app.post("/ocr")
async def preprocess_and_trocr(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await _read_validated_upload(file)

    try:
        prep = preprocess_prescription_image(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"OpenCV preprocessing failed: {exc}") from exc

    # Ensure model loads once (returns graceful error inside response if offline/unavailable)
    trocr_ready = trocr.ensure_loaded()
    trocr_status = trocr.get_status()
    warnings = list(prep.warnings)

    lines_out: list[dict[str, Any]] = []
    if trocr_ready and prep.lines:
        # Batched inference on preprocessed grayscale crops while preserving original crops for UI
        batch_results = trocr.recognize_batch([l.processed_crop_gray for l in prep.lines])
        truncated_lines: list[int] = []
        for line, rec in zip(prep.lines, batch_results):
            item = line.to_api_dict()
            item["trocr_text"] = rec["text"]
            item["trocr_confidence"] = rec["confidence"]
            item["device"] = rec["device"]
            item["truncated"] = bool(rec.get("truncated"))
            item["error"] = rec["error"]
            if item["truncated"]:
                truncated_lines.append(line.line_id)
            lines_out.append(item)
        if truncated_lines:
            warnings.append(
                f"TrOCR reached max token length on line(s): {', '.join(map(str, truncated_lines))}. Verify carefully."
            )
    else:
        for line in prep.lines:
            item = line.to_api_dict()
            item["trocr_text"] = ""
            item["trocr_confidence"] = 0.0
            item["device"] = trocr_status["device"]
            item["truncated"] = False
            item["error"] = trocr_status["error"]
            lines_out.append(item)

    return {
        "pipeline_used": "opencv_trocr" if trocr_ready else "opencv_only",
        "steps_applied": prep.steps_applied,
        "warnings": warnings,
        "skew_angle_deg": prep.skew_angle_deg,
        "line_count": len(lines_out),
        "trocr_status": "ready" if trocr_ready else "unavailable",
        "trocr_device": trocr_status["device"],
        "trocr_error": trocr_status["error"],
        "preprocessed_preview_data_url": encode_png_data_url(prep.enhanced_gray),
        "overlay_preview_data_url": encode_png_data_url(prep.overlay_preview_bgr),
        "lines": lines_out,
    }


@app.post("/evaluate")
def evaluate_ocr(payload: EvaluationRequest) -> dict[str, Any]:
    result = evaluate_entry(
        reference_text=payload.reference_text,
        hypothesis_text=payload.hypothesis_text,
        reference_medicines=payload.reference_medicines,
        hypothesis_medicines=payload.hypothesis_medicines,
        note=payload.note,
    )
    save_evaluation_result(result)
    return result
