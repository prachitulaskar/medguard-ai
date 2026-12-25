"""
Recognition Evaluation Module for MedGuard AI.

Calculates honest technical accuracy metrics comparing OCR output against
manually verified ground truth:
  - Character Error Rate (CER) = edit_distance(ref_chars, hyp_chars) / len(ref_chars)
  - Word Error Rate (WER)      = edit_distance(ref_words, hyp_words) / len(ref_words)
  - Medicine-Name Accuracy     = % exact normalized matches against ground truth
  - Dosage Accuracy            = % exact normalized dosage matches against ground truth

Saves manually verified test results to:
  medguard-ai/reports/ocr_evaluation_results.json
  medguard-ai/reports/ocr_evaluation_results.csv

Run standalone CLI test:
  python medguard-ai/ocr_service/evaluate.py --ref "Dolo 650 mg BD" --hyp "Dolo 650 mg 8D"
"""

from __future__ import annotations

import argparse
import csv
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPORTS_DIR = Path(__file__).resolve().parent.parent / "reports"
RESULTS_JSON = REPORTS_DIR / "ocr_evaluation_results.json"
RESULTS_CSV = REPORTS_DIR / "ocr_evaluation_results.csv"


def normalize_for_metric(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9.\s]", " ", (text or "").lower())).strip()


def levenshtein_distance(seq_a: list[str] | str, seq_b: list[str] | str) -> int:
    len_a, len_b = len(seq_a), len(seq_b)
    if len_a == 0:
        return len_b
    if len_b == 0:
        return len_a

    dp = list(range(len_b + 1))
    for i in range(1, len_a + 1):
        prev = dp[0]
        dp[0] = i
        for j in range(1, len_b + 1):
            temp = dp[j]
            cost = 0 if seq_a[i - 1] == seq_b[j - 1] else 1
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + cost)
            prev = temp
    return dp[len_b]


def compute_cer(reference: str, hypothesis: str) -> float:
    """Character Error Rate (0.0 = perfect, lower is better)."""
    ref = normalize_for_metric(reference)
    hyp = normalize_for_metric(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    return round(levenshtein_distance(ref, hyp) / float(len(ref)), 4)


def compute_wer(reference: str, hypothesis: str) -> float:
    """Word Error Rate (0.0 = perfect, lower is better)."""
    ref_words = normalize_for_metric(reference).split()
    hyp_words = normalize_for_metric(hypothesis).split()
    if not ref_words:
        return 0.0 if not hyp_words else 1.0
    return round(levenshtein_distance(ref_words, hyp_words) / float(len(ref_words)), 4)


def evaluate_entry(
    reference_text: str,
    hypothesis_text: str,
    reference_medicines: list[dict[str, str]] | None = None,
    hypothesis_medicines: list[dict[str, str]] | None = None,
    note: str = "",
) -> dict[str, Any]:
    cer = compute_cer(reference_text, hypothesis_text)
    wer = compute_wer(reference_text, hypothesis_text)

    med_acc: float | None = None
    dosage_acc: float | None = None
    ref_meds = reference_medicines or []
    hyp_meds = hypothesis_medicines or []

    if ref_meds:
        med_hits = 0
        dosage_hits = 0
        for idx, ref_item in enumerate(ref_meds):
            hyp_item = hyp_meds[idx] if idx < len(hyp_meds) else {}
            if normalize_for_metric(ref_item.get("name", "")) == normalize_for_metric(hyp_item.get("name", "")):
                med_hits += 1
            if normalize_for_metric(ref_item.get("dosage", "")) == normalize_for_metric(hyp_item.get("dosage", "")):
                dosage_hits += 1
        med_acc = round(med_hits / float(len(ref_meds)), 4)
        dosage_acc = round(dosage_hits / float(len(ref_meds)), 4)

    return {
        "recorded_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "reference_text": reference_text,
        "hypothesis_text": hypothesis_text,
        "cer": cer,
        "wer": wer,
        "medicine_name_accuracy": med_acc,
        "dosage_accuracy": dosage_acc,
        "items_compared": len(ref_meds),
        "note": note,
    }


def save_evaluation_result(entry: dict[str, Any]) -> dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    history: list[dict[str, Any]] = []
    if RESULTS_JSON.exists():
        try:
            history = json.loads(RESULTS_JSON.read_text(encoding="utf-8"))
        except Exception:
            history = []

    history.append(entry)
    RESULTS_JSON.write_text(json.dumps(history, indent=2, ensure_ascii=False), encoding="utf-8")

    fieldnames = [
        "recorded_at",
        "cer",
        "wer",
        "medicine_name_accuracy",
        "dosage_accuracy",
        "items_compared",
        "reference_text",
        "hypothesis_text",
        "note",
    ]
    with open(RESULTS_CSV, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for row in history:
            writer.writerow({k: row.get(k) for k in fieldnames})

    return entry


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate MedGuard AI handwritten OCR accuracy (CER/WER).")
    parser.add_argument("--ref", required=True, help="Manually verified ground-truth prescription text.")
    parser.add_argument("--hyp", required=True, help="OCR extracted text to score.")
    parser.add_argument("--ref-name", default="", help="Optional ground-truth medicine name.")
    parser.add_argument("--hyp-name", default="", help="Optional extracted medicine name.")
    parser.add_argument("--ref-dose", default="", help="Optional ground-truth dosage.")
    parser.add_argument("--hyp-dose", default="", help="Optional extracted dosage.")
    parser.add_argument("--note", default="", help="Optional note (e.g., handwritten sample ID).")
    args = parser.parse_args()

    ref_meds = [{"name": args.ref_name, "dosage": args.ref_dose}] if args.ref_name or args.ref_dose else None
    hyp_meds = [{"name": args.hyp_name, "dosage": args.hyp_dose}] if ref_meds else None

    result = evaluate_entry(args.ref, args.hyp, ref_meds, hyp_meds, note=args.note)
    save_evaluation_result(result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
