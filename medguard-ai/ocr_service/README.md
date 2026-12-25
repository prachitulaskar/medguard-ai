# MedGuard AI — OpenCV + Microsoft TrOCR Handwritten OCR Service

Optional local Python microservice that adds:
1. **OpenCV preprocessing** (`preprocess.py`): EXIF auto-orientation, grayscale conversion, shadow/illumination normalization, noise removal (NLM / bilateral), CLAHE contrast enhancement, deskewing, baseline line merging, blank-crop filtering, and a numbered bounding-box overlay preview.
2. **Microsoft TrOCR** (`trocr_engine.py`): `microsoft/trocr-base-handwritten` (override via `TROCR_MODEL_ID`) with automatic CPU/CUDA/MPS detection, white-border crop padding, batched inference, truncation warnings, and retryable model loading (`POST /reload-model`).
3. **Evaluation module** (`evaluate.py`): computes CER, WER, medicine-name accuracy, and dosage accuracy, saving verified test runs to `medguard-ai/reports/`.

The main MedGuard AI web app connects automatically via `TROCR_SERVICE_URL` (default `http://127.0.0.1:8001`). When this Python service is offline, the web app gracefully stays in Gemini Vision mode so uploads never break.

---

## Windows + VS Code Setup (PowerShell)

### 1. Create and activate a Python virtual environment (Python 3.10–3.12 recommended)
```powershell
cd medguard-ai
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```
> If PowerShell blocks script activation, run once:
> `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser`

### 2. Install dependencies
```powershell
python -m pip install --upgrade pip
pip install -r requirements.txt
```
**Optional — NVIDIA GPU (CUDA) acceleration:**
Install the CUDA build of PyTorch matching your driver from https://pytorch.org/get-started/locally/, for example:
```powershell
pip install torch --index-url https://download.pytorch.org/whl/cu121
```

### 3. Configure environment variables (optional)
In the **root** project `.env` (same folder as `package.json`):
```env
TROCR_SERVICE_URL=http://127.0.0.1:8001
```
In the PowerShell window running Python, you can optionally switch the TrOCR checkpoint:
```powershell
$env:TROCR_MODEL_ID="microsoft/trocr-base-handwritten"
```

### 4. Start both servers side-by-side (2 terminals)
**Terminal 1 — Python OpenCV + TrOCR microservice:**
```powershell
cd medguard-ai
.\.venv\Scripts\Activate.ps1
uvicorn ocr_service.app:app --host 127.0.0.1 --port 8001 --reload
```
**Terminal 2 — MedGuard AI Node + Vite web app:**
```powershell
npm run dev
```

On the **first** prescription scan, Transformers downloads `microsoft/trocr-base-handwritten` (~1.3 GB) from Hugging Face and caches it under `%USERPROFILE%\.cache\huggingface`.

---

## Step-by-Step Verification Guide

1. **Check Python microservice health:**
   Open `http://127.0.0.1:8001/health` in your browser (or run `curl http://127.0.0.1:8001/health`). Confirm `"ok": true` and check whether `"device"` says `"cuda"` or `"cpu"`.
2. **Check Node ↔ Python bridge:**
   Open `http://localhost:3000/api/v1/ocr/status`. Confirm `"reachable": true`.
3. **Upload a handwritten prescription:**
   - In the **Handwriting Verification Workspace**, toggle between **Original**, **OpenCV**, and **Line Boxes**.
   - Inspect each cropped handwriting region beside TrOCR text and Gemini Vision extraction.
   - Check the **Strength / Form / Release** verification badges for any mismatch (e.g., `SR` vs plain or `250 mg` vs `500 mg`).
   - Confirm or correct every highlighted uncertain field—fuzzy suggestions never auto-confirm as green.
4. **Retry TrOCR after fixing network/download errors (without restarting):**
   ```powershell
   Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8001/reload-model
   ```
5. **Measure real CER / WER on your own handwritten test set:**
   - In the web app: click **CER / WER Eval**, type the manually verified ground-truth text, and click **Compute & Save Evaluation**.
   - Or via PowerShell CLI:
     ```powershell
     python ocr_service/evaluate.py --ref "Dolo 650 mg BD" --hyp "Dolo 650 mg 8D" --ref-name "Dolo 650" --hyp-name "Dolo 650" --ref-dose "650 mg" --hyp-dose "650 mg" --note "Sample 1"
     ```
   - CLI results save to `medguard-ai/reports/ocr_evaluation_results.json` and `.csv`.

---

## Troubleshooting (Windows)
- **`No module named cv2` or `torch`:** Ensure `(.venv)` appears at the start of your PowerShell prompt before running `uvicorn`.
- **Slow first scan on CPU:** First run downloads ~1.3 GB and runs CPU inference (~1–3s per cropped line). Subsequent scans skip downloading and reuse batched inference.
- **`reachable: false` in `/api/v1/ocr/status`:** Confirm Terminal 1 is still running on port `8001` and nothing else occupies that port.
- **No fabricated accuracy:** MedGuard AI never displays guessed accuracy percentages—use the CER/WER Evaluator on real doctor-verified prescriptions to record your actual project metrics.

> **Safety Notice:** OCR confidence is only a technical estimate—not proof of medical correctness. Never start, stop, or change medicines based solely on automated OCR output. Always verify with a licensed doctor or pharmacist.
