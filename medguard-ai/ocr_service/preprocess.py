"""
OpenCV prescription image preprocessing & handwritten text-line cropping.

Steps performed (each documented clearly for beginners):
  1. EXIF auto-orientation       — fixes rotated phone photos before deskewing
  2. Grayscale conversion        — removes color clutter from clinic pads/shadows
  3. Shadow/illumination cleanup — balances uneven mobile camera lighting
  4. Noise removal               — smooths paper grain & camera speckles
  5. Contrast enhancement        — CLAHE boosts faint pen ink against paper
  6. Image deskewing             — estimates tilt angle and rotates image level
  7. Text-region line cropping   — detects horizontal text lines, filters blank
                                   noise, generates a numbered bounding-box
                                   overlay preview, and crops BOTH:
                                   * original color/RGB crop (for human review)
                                   * preprocessed grayscale crop (for TrOCR)
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from io import BytesIO
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps


@dataclass
class CroppedLineRegion:
    line_id: int
    bbox: dict[str, int]
    original_crop_bgr: np.ndarray
    processed_crop_gray: np.ndarray
    ink_ratio: float = 0.0

    def to_api_dict(self) -> dict[str, Any]:
        return {
            "line_id": self.line_id,
            "bbox": self.bbox,
            "ink_ratio": round(self.ink_ratio, 4),
            "original_crop_data_url": encode_png_data_url(self.original_crop_bgr),
            "processed_crop_data_url": encode_png_data_url(self.processed_crop_gray),
        }


@dataclass
class PreprocessingResult:
    original_bgr: np.ndarray
    deskewed_original_bgr: np.ndarray
    enhanced_gray: np.ndarray
    overlay_preview_bgr: np.ndarray
    binary_mask: np.ndarray
    skew_angle_deg: float
    steps_applied: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    lines: list[CroppedLineRegion] = field(default_factory=list)


def decode_image_bytes(image_bytes: bytes) -> tuple[np.ndarray, bool]:
    """
    Decode raw uploaded bytes (JPG/PNG/WEBP) into an OpenCV BGR image,
    respecting phone camera EXIF orientation tags when Pillow is available.
    Returns (image_bgr, exif_rotated).
    """
    exif_rotated = False
    img: np.ndarray | None = None

    try:
        with Image.open(BytesIO(image_bytes)) as pil_raw:
            raw_size = pil_raw.size
            exif = pil_raw.getexif()
            orientation = exif.get(274, 1) if exif else 1
            pil_fixed = ImageOps.exif_transpose(pil_raw).convert("RGB")
            exif_rotated = orientation != 1 or pil_fixed.size != raw_size
            img = cv2.cvtColor(np.array(pil_fixed), cv2.COLOR_RGB2BGR)
    except Exception:
        np_buf = np.frombuffer(image_bytes, dtype=np.uint8)
        img = cv2.imdecode(np_buf, cv2.IMREAD_COLOR)

    if img is None:
        raise ValueError(
            "OpenCV could not decode the uploaded image. Use a valid JPG, PNG, or WEBP file."
        )

    h, w = img.shape[:2]
    if h < 40 or w < 40:
        raise ValueError(
            f"Uploaded image is too small ({w}x{h}px) for prescription preprocessing."
        )

    return img, exif_rotated


def encode_png_data_url(image: np.ndarray) -> str:
    """Encode a BGR or grayscale NumPy image into a PNG base64 data URL."""
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("Failed to encode image region as PNG.")
    b64 = base64.b64encode(encoded.tobytes()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def resize_if_huge(img: np.ndarray, max_dim: int = 2200) -> np.ndarray:
    """Downscale giant phone photos gently so processing stays fast without losing ink detail."""
    h, w = img.shape[:2]
    longest = max(h, w)
    if longest <= max_dim:
        return img
    scale = max_dim / float(longest)
    return cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)


def to_grayscale(bgr: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)


def normalize_illumination(gray: np.ndarray) -> np.ndarray:
    """
    Softly divides out uneven paper shadows caused by phone flash or desk lamps.
    Blends 65% normalized + 35% original to avoid over-whitening very faint ink.
    """
    h, w = gray.shape[:2]
    kernel_size = max(21, int(min(h, w) * 0.06) | 1)
    bg_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel_size, kernel_size))
    background = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, bg_kernel)
    # Prevent divide-by-zero on pure black borders
    safe_bg = np.maximum(background, 1)
    normalized = cv2.divide(gray, safe_bg, scale=255)
    return cv2.addWeighted(normalized, 0.65, gray, 0.35, 0)


def remove_noise(gray: np.ndarray) -> tuple[np.ndarray, str]:
    """
    Keep thin handwriting strokes sharp while reducing speckle noise.
    Uses NLM denoising on typical scans and faster bilateral filtering on huge photos.
    """
    h, w = gray.shape[:2]
    if max(h, w) > 1700:
        filtered = cv2.bilateralFilter(gray, d=7, sigmaColor=40, sigmaSpace=40)
        return filtered, "noise_removal_bilateral"
    filtered = cv2.fastNlMeansDenoising(gray, None, h=9, templateWindowSize=7, searchWindowSize=21)
    return filtered, "noise_removal_nlm"


def enhance_contrast(gray: np.ndarray) -> np.ndarray:
    """CLAHE handles uneven phone flash & shadows much better than global equalization."""
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    return clahe.apply(gray)


def estimate_skew_angle(gray: np.ndarray) -> float:
    """
    Estimate small document tilt angle (clamped to +/- 20 degrees so
    upright scans are never rotated sideways by mistake).
    """
    thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]
    coords = np.column_stack(np.where(thresh > 0))
    if len(coords) < 200:
        return 0.0

    angle = cv2.minAreaRect(coords)[-1]
    # OpenCV 4.x returns angles in (0, 90]
    if angle > 45:
        angle = angle - 90
    if abs(angle) < 0.4 or abs(angle) > 20.0:
        return 0.0
    return round(float(angle), 2)


def rotate_image(img: np.ndarray, angle_deg: float) -> np.ndarray:
    if abs(angle_deg) < 0.4:
        return img
    h, w = img.shape[:2]
    center = (w // 2, h // 2)
    matrix = cv2.getRotationMatrix2D(center, angle_deg, 1.0)
    border_val = (255, 255, 255) if img.ndim == 3 else 255
    return cv2.warpAffine(
        img,
        matrix,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=border_val,
    )


def _merge_overlapping_line_boxes(
    boxes: list[tuple[int, int, int, int]],
) -> list[tuple[int, int, int, int]]:
    """
    Merge boxes on the same horizontal baseline that overlap strongly in Y
    so split handwritten words stay readable on one cropped line.
    """
    if len(boxes) <= 1:
        return boxes

    sorted_boxes = sorted(boxes, key=lambda b: (b[1], b[0]))
    merged: list[tuple[int, int, int, int]] = [sorted_boxes[0]]

    for x, y, bw, bh in sorted_boxes[1:]:
        px, py, pbw, pbh = merged[-1]
        y_overlap = min(py + pbh, y + bh) - max(py, y)
        min_h = min(pbh, bh)
        x_gap = max(0, max(x - (px + pbw), px - (x + bw)))
        # Only merge if lines share >55% vertical overlap and sit reasonably close horizontally
        if y_overlap > min_h * 0.55 and x_gap < max(80, int(max(pbw, bw) * 0.65)):
            nx1 = min(px, x)
            ny1 = min(py, y)
            nx2 = max(px + pbw, x + bw)
            ny2 = max(py + pbh, y + bh)
            merged[-1] = (nx1, ny1, nx2 - nx1, ny2 - ny1)
        else:
            merged.append((x, y, bw, bh))

    return merged


def render_overlay_preview(
    deskewed_bgr: np.ndarray,
    regions: list[CroppedLineRegion],
) -> np.ndarray:
    """Draw numbered green boxes on a copy of the deskewed image for visual line auditing."""
    canvas = deskewed_bgr.copy()
    thickness = max(2, int(max(canvas.shape[:2]) * 0.0022))
    font_scale = max(0.55, max(canvas.shape[:2]) / 1800.0)

    for reg in regions:
        x = reg.bbox["x"]
        y = reg.bbox["y"]
        w = reg.bbox["w"]
        h = reg.bbox["h"]
        cv2.rectangle(canvas, (x, y), (x + w, y + h), (22, 130, 88), thickness)

        label = f"#{reg.line_id}"
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, font_scale, 2)
        tag_y1 = max(0, y - th - 8)
        tag_y2 = max(th + 8, y)
        cv2.rectangle(canvas, (x, tag_y1), (x + tw + 10, tag_y2), (22, 130, 88), -1)
        cv2.putText(
            canvas,
            label,
            (x + 5, tag_y2 - 5),
            cv2.FONT_HERSHEY_SIMPLEX,
            font_scale,
            (255, 255, 255),
            2,
            cv2.LINE_AA,
        )
    return canvas


def detect_and_crop_lines(
    deskewed_bgr: np.ndarray,
    enhanced_gray: np.ndarray,
    max_lines: int = 18,
) -> tuple[list[CroppedLineRegion], np.ndarray, list[str]]:
    """
    Detect individual handwritten text lines using adaptive thresholding and
    horizontal morphological dilation, filtering out blank/noise boxes.
    """
    h, w = enhanced_gray.shape[:2]
    warnings: list[str] = []

    binary = cv2.adaptiveThreshold(
        enhanced_gray,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        31,
        15,
    )

    # Remove tiny isolated dust dots
    open_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    cleaned_bin = cv2.morphologyEx(binary, cv2.MORPH_OPEN, open_kernel)

    # Merge characters along the same horizontal line into one bounding box
    line_w = max(22, int(w * 0.042))
    line_h = max(3, int(h * 0.004))
    dilate_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (line_w, line_h))
    dilated = cv2.dilate(cleaned_bin, dilate_kernel, iterations=1)

    contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    min_box_w = max(40, int(w * 0.08))
    min_box_h = max(14, int(h * 0.014))
    max_box_h = int(h * 0.25)

    boxes: list[tuple[int, int, int, int]] = []
    for cnt in contours:
        x, y, bw, bh = cv2.boundingRect(cnt)
        if bw < min_box_w or bh < min_box_h or bh > max_box_h:
            continue
        # Ignore thin full-page horizontal divider rules
        if bh < 18 and bw > int(w * 0.65):
            continue
        boxes.append((x, y, bw, bh))

    boxes = _merge_overlapping_line_boxes(boxes)
    boxes.sort(key=lambda b: (b[1], b[0]))

    regions: list[CroppedLineRegion] = []
    pad_x = max(8, int(w * 0.01))
    pad_y = max(6, int(h * 0.008))
    skipped_blank = 0

    for x, y, bw, bh in boxes:
        x1 = max(0, x - pad_x)
        y1 = max(0, y - pad_y)
        x2 = min(w, x + bw + pad_x)
        y2 = min(h, y + bh + pad_y)

        bin_crop = cleaned_bin[y1:y2, x1:x2]
        ink_ratio = float(np.count_nonzero(bin_crop)) / float(max(1, bin_crop.size))
        # Skip nearly blank margin/shadow artifacts
        if ink_ratio < 0.008:
            skipped_blank += 1
            continue

        regions.append(
            CroppedLineRegion(
                line_id=len(regions) + 1,
                bbox={"x": int(x1), "y": int(y1), "w": int(x2 - x1), "h": int(y2 - y1)},
                original_crop_bgr=deskewed_bgr[y1:y2, x1:x2].copy(),
                processed_crop_gray=enhanced_gray[y1:y2, x1:x2].copy(),
                ink_ratio=ink_ratio,
            )
        )
        if len(regions) >= max_lines:
            warnings.append(
                f"Page had more than {max_lines} detected lines; showing the top {max_lines} lines."
            )
            break

    if skipped_blank > 0:
        warnings.append(f"Filtered out {skipped_blank} blank/low-ink noise region(s).")
    if not regions:
        warnings.append(
            "No distinct handwritten lines could be cropped; Gemini Vision will still read the full image."
        )

    return regions, cleaned_bin, warnings


def preprocess_prescription_image(image_bytes: bytes, max_lines: int = 18) -> PreprocessingResult:
    """Run the complete OpenCV preprocessing pipeline on uploaded bytes."""
    decoded, exif_rotated = decode_image_bytes(image_bytes)
    original = resize_if_huge(decoded)
    steps: list[str] = []

    if exif_rotated:
        steps.append("exif_auto_orient")

    gray = to_grayscale(original)
    steps.append("grayscale_conversion")

    balanced = normalize_illumination(gray)
    steps.append("illumination_normalization")

    denoised, denoise_step = remove_noise(balanced)
    steps.append(denoise_step)

    enhanced = enhance_contrast(denoised)
    steps.append("contrast_enhancement_clahe")

    skew_angle = estimate_skew_angle(enhanced)
    if abs(skew_angle) >= 0.4:
        deskewed_bgr = rotate_image(original, skew_angle)
        deskewed_gray = rotate_image(enhanced, skew_angle)
        steps.append(f"deskew_rotated_{skew_angle}deg")
    else:
        deskewed_bgr = original
        deskewed_gray = enhanced
        steps.append("deskew_not_needed")

    lines, binary_mask, line_warnings = detect_and_crop_lines(
        deskewed_bgr, deskewed_gray, max_lines=max_lines
    )
    steps.append(f"line_region_crop_{len(lines)}_regions")

    overlay_bgr = render_overlay_preview(deskewed_bgr, lines)
    steps.append("line_box_overlay_preview")

    return PreprocessingResult(
        original_bgr=original,
        deskewed_original_bgr=deskewed_bgr,
        enhanced_gray=deskewed_gray,
        overlay_preview_bgr=overlay_bgr,
        binary_mask=binary_mask,
        skew_angle_deg=skew_angle,
        steps_applied=steps,
        warnings=line_warnings,
        lines=lines,
    )
