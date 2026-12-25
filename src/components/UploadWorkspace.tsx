import React, { useEffect, useRef, useState } from 'react';
import {
  FileUp,
  RotateCw,
  ZoomIn,
  ZoomOut,
  X,
  AlertCircle,
  ArrowRight,
  Loader2,
  Camera,
  Globe,
  CheckCircle2,
  AlertTriangle,
  AlertOctagon,
  Volume2,
  Database,
  Layers,
  ShieldCheck,
  Languages,
} from 'lucide-react';
import type { PrescriptionAnalysisResponse, VerifiedMedicine } from '../types';
import { AnalysisReport } from './AnalysisReport';
import { SUPPORTED_LANGUAGES, type SupportedLanguageCode } from '../i18n/languages';
import { getUiStrings } from '../i18n/uiStrings';
import { authFetch } from '../services/apiFetch';

interface SamplePrescription {
  id: string;
  title: string;
  subtitle: string;
  finding: string;
  path: string;
}

const SAMPLE_PRESCRIPTIONS: SamplePrescription[] = [
  {
    id: 'fever',
    title: 'Fever & pain clinic pad',
    subtitle: 'Handwritten script',
    finding: 'Duplicate paracetamol',
    path: '/src/assets/images/sample_rx_fever_1797691873208.jpg',
  },
  {
    id: 'cardio',
    title: 'Cardiology outpatient sheet',
    subtitle: 'Printed clinic sheet',
    finding: 'Warfarin interaction',
    path: '/src/assets/images/sample_rx_cardio_1797691874217.jpg',
  },
];

const PIPELINE_STEPS = [
  {
    title: 'Normalize names',
    desc: 'Strips forms (Tab, Cap, Syp, Inj, Drops), units (mg, ml, g), and punctuation.',
  },
  {
    title: 'DrugDB India (primary)',
    desc: 'Looks up live Indian medicine details, photos, prices, and safety flags first.',
  },
  {
    title: 'Local catalog & AI fallback',
    desc: 'Falls back to the 250k+ local Indian catalog or AI reference (flagged yellow).',
  },
  {
    title: 'Cross-source safety & voice',
    desc: 'Runs duplicate/interaction checks across all matched sources and speaks in 10 languages.',
  },
];

interface UploadWorkspaceProps {
  analysis: PrescriptionAnalysisResponse | null;
  imagePreview: string | null;
  language: SupportedLanguageCode;
  onLanguageChange: (lang: SupportedLanguageCode) => void;
  onAnalysisComplete: (
    result: PrescriptionAnalysisResponse,
    previewUrl: string,
    uploadedFile?: File,
  ) => void;
  onClearAnalysis: () => void;
  onInspectCatalog: (query: string) => void;
  onEditInManual: (medicines: VerifiedMedicine[], notes: string) => void;
  onUpdateAnalysis?: (updated: PrescriptionAnalysisResponse) => void;
  onSetReminders?: (analysis: PrescriptionAnalysisResponse) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  catalogSize: number;
}

export function UploadWorkspace({
  analysis,
  imagePreview,
  language,
  onLanguageChange,
  onAnalysisComplete,
  onClearAnalysis,
  onInspectCatalog,
  onEditInManual,
  onUpdateAnalysis,
  onSetReminders,
  fileInputRef,
  catalogSize,
}: UploadWorkspaceProps) {
  const t = getUiStrings(language);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreview, setLocalPreview] = useState<string | null>(imagePreview);
  const [dragActive, setDragActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeStage, setActiveStage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [previewMode, setPreviewMode] = useState<'original' | 'preprocessed' | 'overlay'>('original');
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const stageTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setLocalPreview(imagePreview);
  }, [analysis?.analysis_id, imagePreview]);

  const previewSrc = localPreview ?? imagePreview;
  const prepPreprocessed = analysis?.preprocessing?.preprocessed_preview_data_url ?? null;
  const prepOverlay = analysis?.preprocessing?.overlay_preview_data_url ?? null;
  const activeLeftImageSrc =
    previewMode === 'overlay' && prepOverlay
      ? prepOverlay
      : previewMode === 'preprocessed' && prepPreprocessed
        ? prepPreprocessed
        : previewSrc;
  const showFullHero = !analysis && !loading && !previewSrc;

  const stopStageTimer = () => {
    if (stageTimerRef.current !== null) {
      window.clearInterval(stageTimerRef.current);
      stageTimerRef.current = null;
    }
  };

  const applyFile = (file: File) => {
    setError(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && !file.type.startsWith('image/')) {
      setError('Please upload a JPG, PNG, or WEBP prescription image.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Image is larger than 15 MB. Please choose a smaller photo.');
      return;
    }
    setSelectedFile(file);
    setRotation(0);
    setZoom(1);
    setPreviewMode('original');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLocalPreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  /**
   * Resizes very large smartphone photos (> 1600px or > 600KB) into a crisp JPEG
   * so uploads pass quickly through proxies without "Failed to fetch" drops.
   */
  const compressImageForUpload = async (file: File): Promise<File> => {
    if (file.size <= 600 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      return file;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      bitmap.close?.();

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.85),
      );
      if (!blob || blob.size === 0) return file;
      const cleanName = file.name.replace(/\.[^.]+$/, '') || 'prescription';
      return new File([blob], `${cleanName}.jpg`, { type: 'image/jpeg' });
    } catch {
      return file;
    }
  };

  const runAnalysis = async (fileToUpload: File, previewDataUrl: string | null) => {
    setError(null);
    setLoading(true);
    setActiveStage(0);

    stopStageTimer();
    stageTimerRef.current = window.setInterval(() => {
      setActiveStage((prev) => (prev < 3 ? prev + 1 : prev));
    }, 1000);

    try {
      const optimizedFile = await compressImageForUpload(fileToUpload);
      const formData = new FormData();
      formData.append('file', optimizedFile);
      formData.append('output_language', language);

      let response: Response | null = null;
      let lastFetchErr: unknown = null;

      // Single quick retry in case of a brief proxy/server hiccup
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await authFetch('/api/v1/prescriptions/analyze', {
            method: 'POST',
            body: formData,
          });
          lastFetchErr = null;
          if (attempt === 0 && (response.status === 502 || response.status === 503 || response.status === 504)) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          break;
        } catch (fetchErr) {
          lastFetchErr = fetchErr;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      }

      if (!response) {
        const msg =
          lastFetchErr instanceof Error && /failed to fetch|network/i.test(lastFetchErr.message)
            ? 'Could not reach the analysis server. Please try again with a slightly smaller photo or wait a moment.'
            : lastFetchErr instanceof Error
              ? lastFetchErr.message
              : 'Network connection was interrupted. Please try again.';
        throw new Error(msg);
      }

      const rawText = await response.text();
      let payload: { error?: string } & Partial<PrescriptionAnalysisResponse> = {};
      try {
        payload = rawText ? JSON.parse(rawText) : {};
      } catch {
        const contentType = response.headers.get('content-type') || '';
        throw new Error(
          response.ok && contentType.includes('text/html')
            ? 'The analysis API is unreachable on this link (received HTML instead of JSON). Please try again on the live server URL or refresh the app.'
            : response.ok
              ? 'Received an unexpected response from the server. Please try again.'
              : `Server returned status ${response.status}. Please retry in a moment.`,
        );
      }

      if (!response.ok) {
        throw new Error(payload?.error || 'Could not analyze this prescription image.');
      }

      stopStageTimer();
      const isStaticSample = Boolean(previewDataUrl?.startsWith('/src/assets/'));
      onAnalysisComplete(
        payload as PrescriptionAnalysisResponse,
        previewDataUrl ?? '',
        isStaticSample ? undefined : optimizedFile,
      );
    } catch (err) {
      stopStageTimer();
      setError(err instanceof Error ? err.message : 'Something went wrong while analyzing the image.');
    } finally {
      setLoading(false);
    }
  };

  const handleSampleSelect = async (sample: SamplePrescription) => {
    setError(null);
    setRotation(0);
    setZoom(1);
    setLocalPreview(sample.path);

    try {
      const resp = await fetch(sample.path);
      if (!resp.ok) throw new Error('Unable to load sample prescription image.');
      const blob = await resp.blob();
      const file = new File([blob], `${sample.id}_prescription.jpg`, { type: 'image/jpeg' });
      setSelectedFile(file);
      await runAnalysis(file, sample.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run sample prescription.');
    }
  };

  const handleReset = () => {
    stopStageTimer();
    setSelectedFile(null);
    setLocalPreview(null);
    setError(null);
    setRotation(0);
    setZoom(1);
    setPreviewMode('original');
    if (fileInputRef.current) fileInputRef.current.value = '';
    onClearAnalysis();
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) applyFile(file);
  };

  return (
    <div className="space-y-8 animate-fade-up">
      {/* Hidden global file input so top CTA works in both hero and report states */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) applyFile(file);
        }}
      />

      {showFullHero ? (
        <section className="space-y-5">
          {/* Calm Editorial Clinical Hero */}
          <div className="surface-card overflow-hidden rounded-2xl">
            <div className="grid grid-cols-1 lg:grid-cols-12">
              <div className="flex flex-col justify-center gap-6 p-6 sm:p-9 lg:col-span-7">
                <div>
                  <h1
                    className="font-display text-3xl font-bold tracking-tight text-[#0F1F2E] sm:text-[2.5rem] sm:leading-[1.1]"
                    style={{ textWrap: 'balance' }}
                  >
                    {t.analyze.headline}
                  </h1>
                  <p className="mt-3.5 max-w-xl text-[15px] leading-relaxed text-[#475A6C] sm:text-base">
                    {t.analyze.subtitle}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#0B6E75] px-5 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_6px_18px_rgba(11,110,117,0.34)] active:scale-[0.98] whitespace-nowrap cursor-pointer"
                  >
                    <Camera className="h-4 w-4" />
                    <span>{t.analyze.chooseImage}</span>
                  </button>

                  <label className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-[#CBDCE0] bg-[#F5F9FA] px-3.5 py-2 transition-colors hover:border-[#0B6E75]">
                    <Globe className="h-4 w-4 text-[#0B6E75] shrink-0" />
                    <span className="text-xs font-medium text-[#4F6273] whitespace-nowrap">
                      {t.analyze.languageLabel}:
                    </span>
                    <select
                      value={language}
                      onChange={(e) => onLanguageChange(e.target.value as SupportedLanguageCode)}
                      className="bg-transparent text-xs font-semibold text-[#0F1F2E] focus:outline-none cursor-pointer"
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.nativeName} {lang.code !== 'en' ? `(${lang.name})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#4F6273]">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#0E6F4E]" />
                    <span>Reads Marathi, Hindi &amp; regional scripts</span>
                  </span>
                  <span className="hidden sm:inline text-[#C3CFD7]" aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5">
                    <Volume2 className="h-3.5 w-3.5 text-[#0B6E75]" />
                    <span>Slower elder-friendly voice playback</span>
                  </span>
                </div>
              </div>

              <div className="relative min-h-[240px] bg-[#E8F1F2] lg:col-span-5 lg:min-h-[340px]">
                {!heroImgFailed ? (
                  <img
                    src="/src/assets/images/clinical_hero_rx_1797753530569.jpg"
                    alt="Calm pharmacy desk with eyeglasses, notepad, blister pack, and water glass"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#E7F3F4] to-[#D4E9EC] p-8">
                    <ShieldCheck className="h-16 w-16 text-[#0B6E75]/60" />
                  </div>
                )}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 hidden w-12 bg-gradient-to-r from-white/40 to-transparent lg:block"
                />
              </div>
            </div>
          </div>

          {/* Horizontal Capability & Trust Metrics Row */}
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            <div className="surface-card flex items-center gap-3.5 rounded-xl px-4 py-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EBF4F5] text-[#0B6E75]">
                <Database className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="font-mono text-lg font-semibold leading-tight text-[#0F1F2E] tabular-nums">
                  {catalogSize.toLocaleString()}
                </p>
                <p className="truncate text-xs text-[#4F6273]">Indian medicine brands</p>
              </div>
            </div>

            <div className="surface-card flex items-center gap-3.5 rounded-xl px-4 py-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EAF6F0] text-[#0E6F4E]">
                <Layers className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="font-mono text-lg font-semibold leading-tight text-[#0F1F2E] tabular-nums">
                  4 stages
                </p>
                <p className="truncate text-xs text-[#4F6273]">DrugDB, Catalog &amp; AI</p>
              </div>
            </div>

            <div className="surface-card flex items-center gap-3.5 rounded-xl px-4 py-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#FDF6E7] text-[#9A5A06]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="font-mono text-lg font-semibold leading-tight text-[#0F1F2E] tabular-nums">
                  21 rules
                </p>
                <p className="truncate text-xs text-[#4F6273]">Interaction safety checks</p>
              </div>
            </div>

            <div className="surface-card flex items-center gap-3.5 rounded-xl px-4 py-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF2FA] text-[#2F4E8A]">
                <Languages className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="font-mono text-lg font-semibold leading-tight text-[#0F1F2E] tabular-nums">
                  10 langs
                </p>
                <p className="truncate text-xs text-[#4F6273]">Translated report &amp; audio</p>
              </div>
            </div>
          </div>
        </section>
      ) : (
        /* Compact Header when actively inspecting or reviewing a prescription */
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCE4EA] pb-5">
          <div className="max-w-2xl">
            <h1
              className="font-display text-2xl font-bold tracking-tight text-[#0F1F2E] sm:text-3xl"
              style={{ textWrap: 'balance' }}
            >
              {t.analyze.headline}
            </h1>
            <p className="mt-1.5 text-sm text-[#4F6273]">{t.analyze.subtitle}</p>
          </div>

          <label className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#CBDCE0] bg-white px-3 py-1.5 shrink-0">
            <Globe className="h-4 w-4 text-[#0B6E75] shrink-0" />
            <span className="text-xs text-[#4F6273] whitespace-nowrap">{t.analyze.languageLabel}:</span>
            <select
              value={language}
              onChange={(e) => onLanguageChange(e.target.value as SupportedLanguageCode)}
              className="bg-transparent text-xs font-semibold text-[#0F1F2E] focus:outline-none cursor-pointer"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeName} {lang.code !== 'en' ? `(${lang.name})` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-12">
        {/* Left Column: Upload & Image Viewer (sole prescription image location on Analyze page) */}
        <div
          className={`space-y-5 lg:sticky lg:top-[88px] ${
            analysis ? 'lg:col-span-4' : 'lg:col-span-5'
          }`}
        >
          {!previewSrc ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`group relative flex min-h-[300px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-all duration-200 ${
                dragActive
                  ? 'border-[#0B6E75] bg-[#EBF5F6] shadow-[0_8px_24px_-12px_rgba(11,110,117,0.3)]'
                  : 'border-[#BDD0D7] bg-white hover:border-[#0B6E75] hover:bg-[#F7FBFC] hover:shadow-[0_12px_28px_-16px_rgba(11,110,117,0.22)]'
              }`}
            >
              {/* Subtle corner viewfinder ticks */}
              <span aria-hidden="true" className="pointer-events-none absolute left-4 top-4 h-4 w-4 rounded-tl-md border-l-2 border-t-2 border-[#0B6E75]/35 transition-colors group-hover:border-[#0B6E75]" />
              <span aria-hidden="true" className="pointer-events-none absolute right-4 top-4 h-4 w-4 rounded-tr-md border-r-2 border-t-2 border-[#0B6E75]/35 transition-colors group-hover:border-[#0B6E75]" />
              <span aria-hidden="true" className="pointer-events-none absolute bottom-4 left-4 h-4 w-4 rounded-bl-md border-b-2 border-l-2 border-[#0B6E75]/35 transition-colors group-hover:border-[#0B6E75]" />
              <span aria-hidden="true" className="pointer-events-none absolute bottom-4 right-4 h-4 w-4 rounded-br-md border-b-2 border-r-2 border-[#0B6E75]/35 transition-colors group-hover:border-[#0B6E75]" />

              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#E6F3F5] to-[#D4EAEE] text-[#0B6E75] transition-transform duration-200 group-hover:scale-105">
                <FileUp className="h-6 w-6" />
              </div>
              <p className="mt-4 font-display text-base font-semibold text-[#0F1F2E]">
                {t.analyze.dropTitle}
              </p>
              <p className="mt-1.5 max-w-xs text-sm text-[#4F6273]">
                {t.analyze.dropHint}
              </p>
              <span className="mt-5 inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white transition-colors group-hover:bg-[#08585E]">
                <Camera className="h-3.5 w-3.5" />
                {t.analyze.chooseImage}
              </span>
              <p className="mt-3 text-[11px] text-[#64788A]">
                JPG, PNG, or WEBP · Auto-optimized for fast upload
              </p>
            </div>
          ) : (
            <div className="surface-card overflow-hidden rounded-2xl">
              <div className="flex items-center justify-between border-b border-[#E2E9EE] bg-[#F8FAFB] px-4 py-2.5">
                <span className="truncate text-xs font-semibold text-[#2A3D4F]">
                  {selectedFile?.name || analysis?.source_filename || 'Prescription preview'}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-[#4F6273] transition-colors hover:bg-[#EBF1F4] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    onClick={() => setZoom((z) => Math.min(2.25, +(z + 0.25).toFixed(2)))}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-[#4F6273] transition-colors hover:bg-[#EBF1F4] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Rotate 90 degrees"
                    onClick={() => setRotation((r) => (r + 90) % 360)}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-[#4F6273] transition-colors hover:bg-[#EBF1F4] hover:text-[#0F1F2E] cursor-pointer"
                  >
                    <RotateCw className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Remove image"
                    onClick={handleReset}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-[#4F6273] transition-colors hover:bg-[#FDF3F3] hover:text-[#A62626] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {(prepPreprocessed || prepOverlay) && (
                <div className="flex items-center gap-1 border-b border-[#E2E9EE] bg-[#F2F6F8] px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('original')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                      previewMode === 'original'
                        ? 'bg-white text-[#0F1F2E] shadow-xs'
                        : 'text-[#526476] hover:text-[#0F1F2E]'
                    }`}
                  >
                    Original
                  </button>
                  {prepPreprocessed && (
                    <button
                      type="button"
                      onClick={() => setPreviewMode('preprocessed')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                        previewMode === 'preprocessed'
                          ? 'bg-white text-[#0F1F2E] shadow-xs'
                          : 'text-[#526476] hover:text-[#0F1F2E]'
                      }`}
                    >
                      OpenCV
                    </button>
                  )}
                  {prepOverlay && (
                    <button
                      type="button"
                      onClick={() => setPreviewMode('overlay')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                        previewMode === 'overlay'
                          ? 'bg-white text-[#0F1F2E] shadow-xs'
                          : 'text-[#526476] hover:text-[#0F1F2E]'
                      }`}
                    >
                      Line Boxes
                    </button>
                  )}
                </div>
              )}

              <div className="relative flex max-h-[460px] min-h-[300px] items-center justify-center overflow-auto bg-[#EEF3F6] p-4">
                <img
                  src={activeLeftImageSrc ?? previewSrc}
                  alt={
                    previewMode === 'overlay'
                      ? 'Detected handwritten line bounding boxes'
                      : previewMode === 'preprocessed'
                        ? 'OpenCV preprocessed prescription'
                        : 'Uploaded prescription'
                  }
                  referrerPolicy="no-referrer"
                  className="max-h-[420px] w-auto rounded-lg object-contain shadow-sm transition-transform duration-200"
                  style={{
                    transform: `rotate(${rotation}deg) scale(${zoom})`,
                  }}
                />
              </div>

              <div className="flex items-center gap-3 border-t border-[#E2E9EE] bg-white p-4">
                <button
                  type="button"
                  disabled={loading || !selectedFile}
                  onClick={() => {
                    if (selectedFile) {
                      void runAnalysis(selectedFile, previewSrc);
                    }
                  }}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_2px_10px_rgba(11,110,117,0.25)] transition-all hover:bg-[#08585E] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t.analyze.analyzing}</span>
                    </>
                  ) : (
                    <>
                      <span>{analysis ? t.analyze.rerunAnalysis : t.analyze.runAnalysis}</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] rounded-xl border border-[#CED8DF] bg-white px-4 py-2.5 text-sm font-medium text-[#0F1F2E] transition-colors hover:bg-[#F3F6F8] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {t.analyze.replace}
                </button>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-4 text-sm text-[#7F1D1D]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
              <div className="min-w-0">
                <p className="font-semibold">Analysis could not be completed</p>
                <p className="mt-0.5 text-xs text-[#5E2828]">{error}</p>
              </div>
            </div>
          )}

          {/* Sample Prescriptions for Immediate Testing */}
          <div className="space-y-2.5">
            <h2 className="text-xs font-semibold tracking-wide text-[#4F6273] uppercase">
              {t.analyze.trySample}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {SAMPLE_PRESCRIPTIONS.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  disabled={loading}
                  onClick={() => void handleSampleSelect(sample)}
                  className="surface-card surface-card-hover group flex items-center gap-3 rounded-xl p-2.5 text-left disabled:opacity-60 cursor-pointer"
                >
                  <div className="h-16 w-12 shrink-0 overflow-hidden rounded-lg border border-[#DCE4EA] bg-[#EEF3F6]">
                    <img
                      src={sample.path}
                      alt={sample.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[#0F1F2E] group-hover:text-[#0B6E75]">
                      {sample.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#5B6E80]">{sample.subtitle}</p>
                    <p className="mt-1 text-[11px] font-medium text-[#0B6E75]">{sample.finding}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Live Progress / Empty State / Verification Report */}
        <div className={analysis ? 'lg:col-span-8' : 'lg:col-span-7'}>
          {loading ? (
            <div className="surface-card rounded-2xl p-6 sm:p-8">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EBF4F5] text-[#0B6E75]">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#0F1F2E]">
                    Analyzing prescription
                  </h2>
                  <p className="text-xs text-[#4F6273]">
                    Data sources checked: DrugDB India → Local Catalog → AI Reference
                  </p>
                </div>
              </div>

              {/* Smooth stage progress bar */}
              <div className="mt-6 h-1.5 w-full overflow-hidden rounded-full bg-[#E6EDF1]">
                <div
                  className="h-full rounded-full bg-[#0B6E75] transition-transform duration-500 ease-out origin-left"
                  style={{ transform: `scaleX(${Math.min(1, (activeStage + 1) / 4)})` }}
                />
              </div>

              <ol className="mt-6 divide-y divide-[#E7EDF1]">
                {PIPELINE_STEPS.map((step, i) => {
                  const state = i < activeStage ? 'done' : i === activeStage ? 'active' : 'pending';
                  return (
                    <li key={step.title} className="flex items-center justify-between gap-4 py-3.5">
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold tabular-nums ${
                            state === 'done'
                              ? 'bg-[#EAF6F0] text-[#0E6F4E]'
                              : state === 'active'
                                ? 'bg-[#0B6E75] text-white'
                                : 'bg-[#EEF3F6] text-[#7B8C9C]'
                          }`}
                        >
                          {state === 'done' ? '✓' : i + 1}
                        </span>
                        <div className="min-w-0">
                          <p
                            className={`text-sm font-semibold ${
                              state === 'pending' ? 'text-[#7B8C9C]' : 'text-[#0F1F2E]'
                            }`}
                          >
                            {step.title}
                          </p>
                          <p className="mt-0.5 text-xs text-[#5B6E80]">{step.desc}</p>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                          state === 'done'
                            ? 'text-[#0E6F4E]'
                            : state === 'active'
                              ? 'text-[#0B6E75]'
                              : 'text-[#8F9FAC]'
                        }`}
                      >
                        {state === 'done' ? 'Done' : state === 'active' ? 'Running' : 'Queued'}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : analysis ? (
            <AnalysisReport
              analysis={analysis}
              imagePreview={previewSrc}
              showImageInPanel={false}
              language={language}
              onLanguageChange={onLanguageChange}
              onInspectCatalog={onInspectCatalog}
              onEditInManual={onEditInManual}
              onUpdateAnalysis={onUpdateAnalysis}
              onSetReminders={onSetReminders}
              onReset={handleReset}
            />
          ) : (
            <div className="surface-card rounded-2xl p-6 sm:p-8">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-lg font-bold text-[#0F1F2E]">
                  {t.analyze.howItWorks}
                </h2>
                <span className="text-xs font-medium text-[#0B6E75]">
                  DrugDB India → Local Catalog → AI Reference
                </span>
              </div>
              <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-[#4F6273]">
                Every uploaded prescription passes through four safeguards before color-coded medicine cards and voice instructions are prepared.
              </p>

              <ol className="mt-6 space-y-3">
                {PIPELINE_STEPS.map((step, i) => (
                  <li
                    key={step.title}
                    className="flex items-start gap-4 rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] px-4 py-3.5 transition-colors hover:border-[#CBE0E4] hover:bg-white"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EBF4F5] font-mono text-xs font-semibold text-[#0B6E75] tabular-nums">
                      0{i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0F1F2E]">{step.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#4F6273]">{step.desc}</p>
                    </div>
                  </li>
                ))}
              </ol>

              {/* 3-Tier Confidence Legend (Icon + Text + Soft Surface) */}
              <div className="mt-6 grid grid-cols-1 gap-3 border-t border-[#E4EBEF] pt-6 sm:grid-cols-3">
                <div className="rounded-xl border border-[#CDE7DB] bg-[#F2FAF6] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0E6F4E]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Verified (≥ 88%)</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#2D4A3F]">
                    Strong DrugDB India or local catalog match with exact strength and form.
                  </p>
                </div>

                <div className="rounded-xl border border-[#EED9AE] bg-[#FDF8EE] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#9A5A06]">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>Confirm (65–87%)</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#5C431C]">
                    Partial match or AI reference flagged for pharmacist check.
                  </p>
                </div>

                <div className="rounded-xl border border-[#EBC7C7] bg-[#FDF3F3] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#A62626]">
                    <AlertOctagon className="h-4 w-4 shrink-0" />
                    <span>Unverified (&lt; 65%)</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#5E2828]">
                    Unreadable text — never guesses and refers directly to a pharmacist.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
