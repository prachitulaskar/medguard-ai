"""
Microsoft TrOCR handwritten OCR engine using Hugging Face Transformers.

Default model: microsoft/trocr-base-handwritten
Override with env var: TROCR_MODEL_ID

Safety & Reliability Rules:
  - Automatically checks GPU (CUDA / Apple MPS) vs CPU availability.
  - Handles missing packages, offline environments, or download failures gracefully
    and allows retry via `ensure_loaded(force_retry=True)` or POST /reload-model.
  - Pads cropped text lines with a clean white border before inference so edge
    strokes are not clipped by the vision encoder.
  - Supports batched inference (`recognize_batch`) for faster multi-line scans.
  - Returns a TECHNICAL confidence estimate computed from average token probabilities.
    This number is NOT proof of medical correctness.
"""

from __future__ import annotations

import logging
import math
import os
from typing import Any, Optional

import cv2
import numpy as np
from PIL import Image

logger = logging.getLogger("trocr_engine")

DEFAULT_MODEL_ID = "microsoft/trocr-base-handwritten"


class TrOCREngine:
    def __init__(self, model_id: Optional[str] = None) -> None:
        env_model = (os.getenv("TROCR_MODEL_ID") or "").strip()
        self.model_id = model_id or env_model or DEFAULT_MODEL_ID
        self.processor: Any = None
        self.model: Any = None
        self.device: str = "cpu"
        self.load_error: Optional[str] = None
        self._loaded: bool = False

    def detect_device(self) -> str:
        """Detect CUDA GPU, Apple MPS, or fall back safely to CPU."""
        try:
            import torch

            if torch.cuda.is_available():
                return "cuda"
            if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                return "mps"
        except Exception:
            pass
        return "cpu"

    def reset_error(self) -> None:
        """Clear a prior load error so the next call retries loading weights."""
        self.load_error = None

    def ensure_loaded(self, force_retry: bool = False) -> bool:
        """Lazy-load TrOCR weights once; optionally retry after a transient failure."""
        if self._loaded and self.model is not None and self.processor is not None:
            return True
        if force_retry:
            self.load_error = None
        elif self.load_error is not None:
            return False

        try:
            import torch  # noqa: F401
            from transformers import TrOCRProcessor, VisionEncoderDecoderModel

            self.device = self.detect_device()
            logger.info("Loading %s on device=%s ...", self.model_id, self.device)

            self.processor = TrOCRProcessor.from_pretrained(self.model_id)
            self.model = VisionEncoderDecoderModel.from_pretrained(self.model_id)
            self.model.to(self.device)
            self.model.eval()
            self._loaded = True
            self.load_error = None
            logger.info("TrOCR loaded successfully on %s", self.device)
            return True
        except Exception as exc:
            self.load_error = (
                f"TrOCR model '{self.model_id}' could not be loaded: {type(exc).__name__}: {exc}. "
                "Verify PyTorch/Transformers installation and internet access for the first model download."
            )
            logger.error(self.load_error)
            return False

    def get_status(self) -> dict[str, Any]:
        return {
            "model_id": self.model_id,
            "loaded": self._loaded,
            "device": self.device if self._loaded else self.detect_device(),
            "error": self.load_error,
        }

    def _prepare_pil_crop(self, crop_gray_or_bgr: np.ndarray) -> Image.Image:
        """Convert OpenCV crop to RGB PIL image with gentle white border padding."""
        if crop_gray_or_bgr.ndim == 2:
            rgb = cv2.cvtColor(crop_gray_or_bgr, cv2.COLOR_GRAY2RGB)
        else:
            rgb = cv2.cvtColor(crop_gray_or_bgr, cv2.COLOR_BGR2RGB)

        h, w = rgb.shape[:2]
        pad = max(6, int(min(h, w) * 0.08))
        padded = cv2.copyMakeBorder(
            rgb,
            pad,
            pad,
            pad,
            pad,
            borderType=cv2.BORDER_CONSTANT,
            value=(255, 255, 255),
        )
        return Image.fromarray(padded)

    def recognize_batch(
        self,
        crops: list[np.ndarray],
        max_new_tokens: int = 48,
        batch_size: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """
        Run batched TrOCR inference across multiple cropped handwritten text lines.
        Returns a list of dicts: { text, confidence, device, truncated, error }.
        """
        if not crops:
            return []

        if not self.ensure_loaded():
            return [
                {
                    "text": "",
                    "confidence": 0.0,
                    "device": self.device,
                    "truncated": False,
                    "error": self.load_error,
                }
                for _ in crops
            ]

        effective_batch = batch_size or (8 if self.device == "cuda" else 4)
        results: list[dict[str, Any]] = []

        try:
            import torch

            for start in range(0, len(crops), effective_batch):
                chunk = crops[start : start + effective_batch]
                pil_images = [self._prepare_pil_crop(c) for c in chunk]
                pixel_values = self.processor(
                    images=pil_images,
                    return_tensors="pt",
                ).pixel_values.to(self.device)

                with torch.no_grad():
                    outputs = self.model.generate(
                        pixel_values,
                        max_new_tokens=max_new_tokens,
                        return_dict_in_generate=True,
                        output_scores=True,
                    )

                decoded = self.processor.batch_decode(
                    outputs.sequences,
                    skip_special_tokens=True,
                )
                scores_seq = getattr(outputs, "scores", None) or []

                for row_idx, raw_text in enumerate(decoded):
                    text = raw_text.strip()
                    gen_tokens = outputs.sequences[row_idx][1:]
                    token_probs: list[float] = []

                    for step_idx, step_logits in enumerate(scores_seq):
                        if step_idx >= len(gen_tokens):
                            break
                        probs = torch.softmax(step_logits[row_idx], dim=-1)
                        tok_id = int(gen_tokens[step_idx].item())
                        p = float(probs[tok_id].item())
                        if math.isfinite(p):
                            token_probs.append(p)

                    avg_conf = (
                        round(sum(token_probs) / len(token_probs), 3) if token_probs else 0.0
                    )
                    # Warn when generation hits token ceiling so long lines aren't silently clipped
                    truncated = len(scores_seq) >= max_new_tokens and len(gen_tokens) >= max_new_tokens
                    results.append(
                        {
                            "text": text,
                            "confidence": max(0.0, min(1.0, avg_conf)),
                            "device": self.device,
                            "truncated": truncated,
                            "error": None,
                        }
                    )

            return results
        except Exception as exc:
            logger.warning("TrOCR batch inference error (%s); falling back to single-crop mode.", exc)
            fallback_results: list[dict[str, Any]] = []
            for crop in crops:
                fallback_results.append(self._recognize_single_safe(crop, max_new_tokens))
            return fallback_results

    def _recognize_single_safe(
        self,
        crop_gray_or_bgr: np.ndarray,
        max_new_tokens: int = 48,
    ) -> dict[str, Any]:
        try:
            import torch

            pil_img = self._prepare_pil_crop(crop_gray_or_bgr)
            pixel_values = self.processor(
                images=pil_img, return_tensors="pt"
            ).pixel_values.to(self.device)

            with torch.no_grad():
                outputs = self.model.generate(
                    pixel_values,
                    max_new_tokens=max_new_tokens,
                    return_dict_in_generate=True,
                    output_scores=True,
                )

            text = self.processor.batch_decode(
                outputs.sequences, skip_special_tokens=True
            )[0].strip()

            token_probs: list[float] = []
            scores_seq = getattr(outputs, "scores", None) or []
            gen_tokens = outputs.sequences[0][1:]
            for step_idx, logits in enumerate(scores_seq):
                if step_idx >= len(gen_tokens):
                    break
                probs = torch.softmax(logits[0], dim=-1)
                tok_id = int(gen_tokens[step_idx].item())
                p = float(probs[tok_id].item())
                if math.isfinite(p):
                    token_probs.append(p)

            avg_conf = round(sum(token_probs) / len(token_probs), 3) if token_probs else 0.0
            truncated = len(scores_seq) >= max_new_tokens and len(gen_tokens) >= max_new_tokens
            return {
                "text": text,
                "confidence": max(0.0, min(1.0, avg_conf)),
                "device": self.device,
                "truncated": truncated,
                "error": None,
            }
        except Exception as exc:
            logger.warning("TrOCR recognition error on line crop: %s", exc)
            return {
                "text": "",
                "confidence": 0.0,
                "device": self.device,
                "truncated": False,
                "error": f"{type(exc).__name__}: {exc}",
            }

    def recognize_crop(
        self,
        crop_gray_or_bgr: np.ndarray,
        max_new_tokens: int = 48,
    ) -> dict[str, Any]:
        """Single-crop convenience wrapper over `recognize_batch`."""
        return self.recognize_batch([crop_gray_or_bgr], max_new_tokens=max_new_tokens)[0]
