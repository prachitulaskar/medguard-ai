import type { CroppedTextLine, PreprocessingReport } from '../../src/types.ts';

const DEFAULT_TROCR_URL = 'http://127.0.0.1:8001';

function getServiceUrl(): string {
  const raw = (process.env.TROCR_SERVICE_URL || '').trim();
  if (!raw) return DEFAULT_TROCR_URL;
  return raw.replace(/\/+$/, '');
}

export interface TrOCRHealthStatus {
  reachable: boolean;
  url: string;
  trocr_loaded: boolean;
  device: string;
  error: string | null;
}

/**
 * Checks whether the optional local Python OpenCV + TrOCR microservice is running.
 * Uses a fast 1.5s timeout so the web app never stalls when running without Python locally.
 */
export async function checkTrOCRServiceHealth(): Promise<TrOCRHealthStatus> {
  const baseUrl = getServiceUrl();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const resp = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      return {
        reachable: false,
        url: baseUrl,
        trocr_loaded: false,
        device: 'unavailable',
        error: `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as {
      trocr?: { loaded?: boolean; device?: string; error?: string | null };
    };
    return {
      reachable: true,
      url: baseUrl,
      trocr_loaded: Boolean(data?.trocr?.loaded),
      device: data?.trocr?.device || 'cpu',
      error: data?.trocr?.error ?? null,
    };
  } catch {
    return {
      reachable: false,
      url: baseUrl,
      trocr_loaded: false,
      device: 'unavailable',
      error: 'Local OpenCV/TrOCR Python service not running (using Gemini Vision mode).',
    };
  }
}

/**
 * Sends the uploaded prescription image to the optional Python OpenCV + TrOCR service.
 * Returns a clean fallback PreprocessingReport when the Python service is offline,
 * so the existing upload flow ALWAYS stays functional.
 */
export async function runOpenCvAndTrOCR(
  imageBuffer: Buffer,
  mimeType: string,
  filename: string,
): Promise<PreprocessingReport> {
  const baseUrl = getServiceUrl();
  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(imageBuffer)], { type: mimeType });
    form.append('file', blob, filename || 'prescription.png');

    const controller = new AbortController();
    // Generous timeout in case CPU TrOCR is inferring multiple handwritten lines
    const timer = setTimeout(() => controller.abort(), 45000);
    const resp = await fetch(`${baseUrl}/ocr`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        pipeline_used: 'gemini_vision_only',
        steps_applied: ['gemini_vision_fallback'],
        skew_angle_deg: 0,
        line_count: 0,
        trocr_status: 'unavailable',
        trocr_error: `OpenCV/TrOCR service returned HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
        lines: [],
      };
    }

    const payload = (await resp.json()) as {
      pipeline_used?: 'opencv_trocr' | 'opencv_only';
      steps_applied?: string[];
      warnings?: string[];
      skew_angle_deg?: number;
      line_count?: number;
      trocr_status?: 'ready' | 'unavailable';
      trocr_device?: string;
      trocr_error?: string | null;
      preprocessed_preview_data_url?: string;
      overlay_preview_data_url?: string;
      lines?: CroppedTextLine[];
    };

    return {
      pipeline_used: payload.pipeline_used ?? 'opencv_only',
      steps_applied: Array.isArray(payload.steps_applied) ? payload.steps_applied : [],
      warnings: Array.isArray(payload.warnings) ? payload.warnings.slice(0, 12) : undefined,
      skew_angle_deg: typeof payload.skew_angle_deg === 'number' ? payload.skew_angle_deg : 0,
      line_count: Array.isArray(payload.lines) ? payload.lines.length : 0,
      trocr_status: payload.trocr_status ?? 'unavailable',
      trocr_device: payload.trocr_device,
      trocr_error: payload.trocr_error ?? null,
      preprocessed_preview_data_url: payload.preprocessed_preview_data_url,
      overlay_preview_data_url: payload.overlay_preview_data_url,
      lines: Array.isArray(payload.lines) ? payload.lines.slice(0, 18) : [],
    };
  } catch {
    return {
      pipeline_used: 'gemini_vision_only',
      steps_applied: ['direct_gemini_vision_analysis'],
      skew_angle_deg: 0,
      line_count: 0,
      trocr_status: 'not_configured',
      trocr_error: null,
      lines: [],
    };
  }
}
