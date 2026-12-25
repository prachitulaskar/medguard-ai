import React, { useEffect, useState } from 'react';
import { BarChart3, CheckCircle2, Loader2, Trash2, X } from 'lucide-react';
import type { OcrEvaluationSummary, PrescriptionAnalysisResponse } from '../types';

interface EvaluationDrawerProps {
  open: boolean;
  onClose: () => void;
  analysis: PrescriptionAnalysisResponse;
}

export function EvaluationDrawer({ open, onClose, analysis }: EvaluationDrawerProps) {
  const [summary, setSummary] = useState<OcrEvaluationSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultHypText = analysis.medicines
    .map((m) =>
      `${m.brand_name_raw} ${m.strength || ''} ${m.dosage !== 'Not specified' ? m.dosage : ''}`
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .join('\n');

  const pipelineUsed = analysis.preprocessing?.pipeline_used || 'gemini_vision_only';

  // Intentionally leave reference text blank so users never record accidental 0% CER runs
  const [refText, setRefText] = useState('');
  const [hypText, setHypText] = useState(defaultHypText);
  const [medRows, setMedRows] = useState<
    Array<{
      hypName: string;
      hypStrength: string;
      hypDose: string;
      refName: string;
      refStrength: string;
      refDose: string;
    }>
  >(
    analysis.medicines.map((m) => ({
      hypName: m.brand_name_raw,
      hypStrength: m.strength || '',
      hypDose: m.dosage === 'Not specified' ? '' : m.dosage,
      refName: '',
      refStrength: '',
      refDose: '',
    })),
  );
  const [note, setNote] = useState(analysis.source_filename || '');
  const [savedNotice, setSavedNotice] = useState(false);

  const loadSummary = async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/v1/evaluation/results');
      if (!resp.ok) throw new Error('Unable to load evaluation history.');
      setSummary((await resp.json()) as OcrEvaluationSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load evaluation results.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadSummary();
    }
  }, [open]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refText.trim()) {
      setError('Enter the manually verified ground-truth text first.');
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const resp = await fetch('/api/v1/evaluation/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference_text: refText.trim(),
          hypothesis_text: hypText.trim(),
          reference_medicines: medRows
            .filter((r) => r.refName.trim().length > 0)
            .map((r) => ({
              name: r.refName.trim(),
              dosage: r.refDose.trim(),
              strength: r.refStrength.trim() || undefined,
            })),
          hypothesis_medicines: medRows
            .filter((r) => r.refName.trim().length > 0)
            .map((r) => ({
              name: r.hypName.trim(),
              dosage: r.hypDose.trim(),
              strength: r.hypStrength.trim() || undefined,
            })),
          pipeline_used: pipelineUsed,
          note: note.trim() || undefined,
        }),
      });
      const payload = await resp.json();
      if (!resp.ok) throw new Error(payload?.error || 'Could not save evaluation.');
      setSummary(payload.summary as OcrEvaluationSummary);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const resp = await fetch(`/api/v1/evaluation/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (resp.ok) {
        setSummary((await resp.json()) as OcrEvaluationSummary);
      }
    } catch {
      // Non-fatal
    }
  };

  const fmtPct = (v: number | null | undefined) =>
    typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : '—';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-[#0F1F2E]/40 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="OCR Recognition Evaluation Module"
    >
      <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E4EBEF] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#E4F2F4] text-[#0B6E75]">
              <BarChart3 className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-[#0F1F2E]">
                Recognition Evaluation (CER / WER)
              </h2>
              <p className="text-xs text-[#526476]">
                Compare OCR output against manually verified ground truth and save test results.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evaluation panel"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#526476] hover:bg-[#F1F5F9] hover:text-[#0F1F2E] cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Aggregate Metrics */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-xl bg-[#F6F9FB] px-3 py-2.5">
              <p className="text-[11px] font-medium text-[#526476]">Avg CER</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#0F1F2E] tabular-nums">
                {summary ? fmtPct(summary.avg_cer) : '—'}
              </p>
            </div>
            <div className="rounded-xl bg-[#F6F9FB] px-3 py-2.5">
              <p className="text-[11px] font-medium text-[#526476]">Avg WER</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#0F1F2E] tabular-nums">
                {summary ? fmtPct(summary.avg_wer) : '—'}
              </p>
            </div>
            <div className="rounded-xl bg-[#F2FAF6] px-3 py-2.5">
              <p className="text-[11px] font-medium text-[#0E6F4E]">Med Name</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#0E6F4E] tabular-nums">
                {summary ? fmtPct(summary.avg_medicine_name_accuracy) : '—'}
              </p>
            </div>
            <div className="rounded-xl bg-[#F2FAF6] px-3 py-2.5">
              <p className="text-[11px] font-medium text-[#0E6F4E]">Dosage</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#0E6F4E] tabular-nums">
                {summary ? fmtPct(summary.avg_dosage_accuracy) : '—'}
              </p>
            </div>
            <div className="rounded-xl bg-[#F2FAF6] px-3 py-2.5">
              <p className="text-[11px] font-medium text-[#0E6F4E]">Strength</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#0E6F4E] tabular-nums">
                {summary ? fmtPct(summary.avg_strength_accuracy) : '—'}
              </p>
            </div>
          </div>

          {/* Form */}
          <form onSubmit={(e) => void handleSave(e)} className="space-y-4 rounded-xl border border-[#DCE5EA] bg-[#FBFDFE] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#526476]">
              <span>
                Active pipeline:{' '}
                <strong className="font-mono text-[#0B6E75]">{pipelineUsed}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setRefText(hypText);
                  setMedRows((prev) =>
                    prev.map((r) => ({
                      ...r,
                      refName: r.hypName,
                      refStrength: r.hypStrength,
                      refDose: r.hypDose,
                    })),
                  );
                }}
                className="rounded border border-[#C6DCE0] bg-white px-2 py-0.5 font-medium text-[#0B6E75] hover:bg-[#F2F8F9] cursor-pointer"
              >
                Copy OCR as starting draft
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-[#2A3D4F]">
                Ground-truth text (manually verified)
                <textarea
                  rows={4}
                  value={refText}
                  onChange={(e) => setRefText(e.target.value)}
                  placeholder="Type exact doctor-verified prescription text here..."
                  className="mt-1 w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 font-mono text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </label>
              <label className="block text-xs font-semibold text-[#2A3D4F]">
                OCR extracted text (model output)
                <textarea
                  rows={4}
                  value={hypText}
                  onChange={(e) => setHypText(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-2 font-mono text-xs text-[#0F1F2E] focus:border-[#0B6E75] focus:outline-none"
                />
              </label>
            </div>

            {medRows.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#2A3D4F]">
                  Per-medicine exact accuracy check (optional)
                </p>
                {medRows.map((row, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 rounded-lg border border-[#E4EBEF] bg-white p-2 sm:grid-cols-3">
                    <div className="space-y-1">
                      <span className="text-[10px] font-medium text-[#526476]">
                        OCR #{idx + 1}: {row.hypName} {row.hypStrength ? `(${row.hypStrength})` : ''}
                      </span>
                      <input
                        type="text"
                        value={row.refName}
                        onChange={(e) =>
                          setMedRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, refName: e.target.value } : r)),
                          )
                        }
                        placeholder="Verified medicine name"
                        className="w-full rounded border border-[#CED8DF] px-2 py-1 text-xs focus:border-[#0B6E75] focus:outline-none"
                      />
                    </div>
                    <div className="flex flex-col justify-end">
                      <input
                        type="text"
                        value={row.refStrength}
                        onChange={(e) =>
                          setMedRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, refStrength: e.target.value } : r)),
                          )
                        }
                        placeholder="Verified strength (e.g. 650 mg)"
                        className="w-full rounded border border-[#CED8DF] px-2 py-1 text-xs focus:border-[#0B6E75] focus:outline-none"
                      />
                    </div>
                    <div className="flex flex-col justify-end">
                      <input
                        type="text"
                        value={row.refDose}
                        onChange={(e) =>
                          setMedRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, refDose: e.target.value } : r)),
                          )
                        }
                        placeholder="Verified dosage (e.g. 1 tab)"
                        className="w-full rounded border border-[#CED8DF] px-2 py-1 text-xs focus:border-[#0B6E75] focus:outline-none"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note (e.g. Handwritten Sample #1)"
              className="w-full rounded-lg border border-[#CED8DF] bg-white px-3 py-1.5 text-xs focus:border-[#0B6E75] focus:outline-none"
            />

            {error && <p className="text-xs text-[#A62626]">{error}</p>}
            {savedNotice && (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0E6F4E]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified evaluation saved.
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0B6E75] px-4 py-2 text-xs font-semibold text-white hover:bg-[#08585E] disabled:opacity-60 cursor-pointer"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Compute &amp; Save Evaluation</span>
              </button>
            </div>
          </form>

          {/* Saved History */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#4F6273]">
              Saved Test Runs ({summary?.total_runs ?? 0})
            </h3>
            {loading ? (
              <div className="flex items-center gap-2 text-xs text-[#526476]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading saved evaluations...</span>
              </div>
            ) : !summary || summary.results.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#CED8DF] p-4 text-xs text-[#64748B]">
                No saved evaluation runs yet. Enter verified ground-truth text above and save your first test.
              </p>
            ) : (
              summary.results.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl border border-[#DCE5EA] bg-white p-3.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[#0F1F2E]">
                        {r.note || 'Manual verification run'}
                      </p>
                      <p className="text-[11px] text-[#64748B]">
                        {new Date(r.recorded_at).toLocaleString()}
                        {r.pipeline_used ? ` · ${r.pipeline_used}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDelete(r.id)}
                      aria-label="Delete evaluation entry"
                      className="rounded p-1 text-[#64748B] hover:bg-[#FDF3F3] hover:text-[#A62626] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 font-mono text-[11px]">
                    <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F1F2E]">
                      CER {fmtPct(r.cer)}
                    </span>
                    <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F1F2E]">
                      WER {fmtPct(r.wer)}
                    </span>
                    <span className="rounded bg-[#E8F6EE] px-2 py-0.5 text-[#0E6F4E]">
                      Name {fmtPct(r.medicine_name_accuracy)}
                    </span>
                    <span className="rounded bg-[#E8F6EE] px-2 py-0.5 text-[#0E6F4E]">
                      Dosage {fmtPct(r.dosage_accuracy)}
                    </span>
                    {typeof r.strength_accuracy === 'number' && (
                      <span className="rounded bg-[#E8F6EE] px-2 py-0.5 text-[#0E6F4E]">
                        Strength {fmtPct(r.strength_accuracy)}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
