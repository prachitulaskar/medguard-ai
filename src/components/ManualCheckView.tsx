import { useState, useEffect } from 'react';
import {
  Plus,
  Trash2,
  ShieldCheck,
  Loader2,
  AlertCircle,
  FlaskConical,
  ArrowRight,
  Layers,
  CheckCircle2,
} from 'lucide-react';
import type { PrescriptionAnalysisResponse, VerifiedMedicine } from '../types';
import { AnalysisReport } from './AnalysisReport';
import type { SupportedLanguageCode } from '../i18n/languages';
import { authFetch } from '../services/apiFetch';

export interface ManualEntryRow {
  id: string;
  brand_name_raw: string;
  dosage: string;
  frequency: string;
}

interface ManualCheckViewProps {
  initialRows: ManualEntryRow[] | null;
  initialNotes?: string;
  language: SupportedLanguageCode;
  onLanguageChange: (lang: SupportedLanguageCode) => void;
  onInspectCatalog: (query: string) => void;
  onSaveHistory: (analysis: PrescriptionAnalysisResponse) => void;
}

const QUICK_SCENARIOS: Array<{
  label: string;
  summary: string;
  rows: Omit<ManualEntryRow, 'id'>[];
  notes: string;
}> = [
  {
    label: 'Duplicate paracetamol',
    summary: 'Dolo 650 + Combiflam + Pan-D',
    notes: 'Check overlapping antipyretic ingredients across two brands.',
    rows: [
      { brand_name_raw: 'Dolo 650', dosage: '650 mg', frequency: 'TDS after food' },
      { brand_name_raw: 'Combiflam', dosage: '1 tablet', frequency: 'BD after food' },
      { brand_name_raw: 'Pan-D', dosage: '1 capsule', frequency: 'OD before breakfast' },
    ],
  },
  {
    label: 'NSAID + Aspirin',
    summary: 'Ecosprin 75 + Brufen + Voveran',
    notes: 'Evaluating antiplatelet interaction with OTC pain reliever.',
    rows: [
      { brand_name_raw: 'Ecosprin 75', dosage: '75 mg', frequency: 'OD after lunch' },
      { brand_name_raw: 'Brufen 400', dosage: '400 mg', frequency: 'SOS pain' },
      { brand_name_raw: 'Voveran 50', dosage: '50 mg', frequency: 'BD after food' },
    ],
  },
  {
    label: 'Clopidogrel + Omeprazole',
    summary: 'Clopilet 75 + Omez 20 + Atorva',
    notes: 'Post-stent discharge check.',
    rows: [
      { brand_name_raw: 'Clopilet 75', dosage: '75 mg', frequency: 'OD morning' },
      { brand_name_raw: 'Omez 20', dosage: '20 mg', frequency: 'OD before breakfast' },
      { brand_name_raw: 'Atorva 20', dosage: '20 mg', frequency: 'HS night' },
    ],
  },
  {
    label: 'Test multi-source fallback',
    summary: 'DrugDB, Local, AI & unverified',
    notes: 'Tests formatting normalization, DrugDB India lookup, local catalog fallback, and unverified text.',
    rows: [
      { brand_name_raw: 'Tab. Dolo-650 mg', dosage: '650 mg', frequency: 'TDS' },
      { brand_name_raw: 'Cap. Pantoprazole 40 mg', dosage: '40 mg', frequency: 'OD before breakfast' },
      { brand_name_raw: 'Lisinopril 10 mg', dosage: '10 mg', frequency: 'OD morning' },
      { brand_name_raw: 'Zxqplm 999', dosage: 'Not specified', frequency: 'Not specified' },
    ],
  },
];

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

export function ManualCheckView({
  initialRows,
  initialNotes = '',
  language,
  onLanguageChange,
  onInspectCatalog,
  onSaveHistory,
}: ManualCheckViewProps) {
  const [rows, setRows] = useState<ManualEntryRow[]>(
    initialRows && initialRows.length > 0
      ? initialRows
      : [
          { id: makeId(), brand_name_raw: '', dosage: '', frequency: '' },
          { id: makeId(), brand_name_raw: '', dosage: '', frequency: '' },
        ],
  );
  const [notes, setNotes] = useState(initialNotes);
  const [suggestions, setSuggestions] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<PrescriptionAnalysisResponse | null>(null);

  useEffect(() => {
    if (initialRows && initialRows.length > 0) {
      setRows(initialRows);
      setNotes(initialNotes);
      setAnalysis(null);
    }
  }, [initialRows, initialNotes]);

  const fetchSuggestions = async (rowId: string, q: string) => {
    if (q.trim().length < 2) {
      setSuggestions((prev) => ({ ...prev, [rowId]: [] }));
      return;
    }
    try {
      const resp = await fetch(`/api/v1/medicines/search?q=${encodeURIComponent(q)}&limit=5`);
      if (!resp.ok) return;
      const data = (await resp.json()) as { items?: Array<{ brand_name: string }> };
      setSuggestions((prev) => ({
        ...prev,
        [rowId]: (data.items ?? []).map((i) => i.brand_name),
      }));
    } catch {
      // Ignore autocomplete network errors
    }
  };

  const updateRow = (id: string, field: keyof Omit<ManualEntryRow, 'id'>, value: string) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
    if (field === 'brand_name_raw') {
      void fetchSuggestions(id, value);
    }
  };

  const addRow = () => {
    setRows((prev) => [...prev, { id: makeId(), brand_name_raw: '', dosage: '', frequency: '' }]);
  };

  const removeRow = (id: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.id !== id)));
  };

  const runCheck = async (targetRows = rows, targetNotes = notes) => {
    setError(null);
    const cleaned = targetRows
      .map((r) => ({
        brand_name_raw: r.brand_name_raw.trim(),
        dosage: r.dosage.trim() || 'Not specified',
        frequency: r.frequency.trim() || 'Not specified',
      }))
      .filter((r) => r.brand_name_raw.length > 0);

    if (cleaned.length === 0) {
      setError('Enter at least one medicine name to run safety checks.');
      return;
    }

    setLoading(true);
    try {
      const resp = await authFetch('/api/v1/medicines/check-manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          document_type: 'Manual Medication Check',
          doctor_notes: targetNotes.trim(),
          medicines: cleaned,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || 'Could not run safety checks.');
      }
      const result = data as PrescriptionAnalysisResponse;
      setAnalysis(result);
      onSaveHistory(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run safety check.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadScenario = (scenario: (typeof QUICK_SCENARIOS)[number]) => {
    const nextRows = scenario.rows.map((r) => ({ ...r, id: makeId() }));
    setRows(nextRows);
    setNotes(scenario.notes);
    void runCheck(nextRows, scenario.notes);
  };

  const handleEditBack = (meds: VerifiedMedicine[], docNotes: string) => {
    setRows(
      meds.map((m) => ({
        id: makeId(),
        brand_name_raw: m.matched_brand_name ?? m.brand_name_raw,
        dosage: m.dosage === 'Not specified' ? '' : m.dosage,
        frequency: m.frequency === 'Not specified' ? '' : m.frequency,
      })),
    );
    setNotes(docNotes);
    setAnalysis(null);
  };

  return (
    <div className="space-y-7 animate-fade-up">
      {/* Header */}
      <div className="space-y-5">
        <div className="max-w-2xl">
          <h1
            className="font-display text-3xl font-bold tracking-tight text-[#0F1F2E]"
            style={{ textWrap: 'balance' }}
          >
            Manual medication check
          </h1>
          <p className="mt-2 text-[15px] leading-relaxed text-[#4F6273]">
            Type medicine names directly to verify active ingredients against DrugDB India and the local catalog, and run duplicate and drug-interaction checks without uploading a photo.
          </p>
        </div>

        {/* Clickable Clinical Demo Scenario Tiles */}
        <div>
          <p className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-[#4F6273]">
            Try a quick safety scenario
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {QUICK_SCENARIOS.map((sc) => (
              <button
                key={sc.label}
                type="button"
                disabled={loading}
                onClick={() => handleLoadScenario(sc)}
                className="surface-card surface-card-hover group flex items-start justify-between gap-2 rounded-xl p-3.5 text-left disabled:opacity-60 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#0F1F2E] group-hover:text-[#0B6E75]">
                    <FlaskConical className="h-3.5 w-3.5 shrink-0 text-[#0B6E75]" />
                    <span className="truncate">{sc.label}</span>
                  </div>
                  <p className="mt-1 truncate text-[11px] text-[#5B6E80]">{sc.summary}</p>
                </div>
                <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8FA1B0] transition-transform group-hover:translate-x-0.5 group-hover:text-[#0B6E75]" />
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-12">
        <div className="surface-card rounded-2xl p-5 sm:p-6 lg:col-span-5 lg:sticky lg:top-[88px]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#0F1F2E]">
              Medication list
            </h2>
            <span className="font-mono text-xs text-[#5B6E80] tabular-nums">
              {rows.length} row{rows.length > 1 ? 's' : ''}
            </span>
          </div>

          <div className="mt-4 space-y-3.5">
            {rows.map((row, index) => (
              <div
                key={row.id}
                className="space-y-2.5 rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-[#4F6273] tabular-nums">
                    Medicine {index + 1}
                  </span>
                  {rows.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove medicine ${index + 1}`}
                      onClick={() => removeRow(row.id)}
                      className="rounded-md p-1 text-[#64748B] transition-colors hover:bg-[#FDF3F3] hover:text-[#A62626] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div>
                  <input
                    type="text"
                    value={row.brand_name_raw}
                    list={`med-list-${row.id}`}
                    onChange={(e) => updateRow(row.id, 'brand_name_raw', e.target.value)}
                    placeholder="Brand or generic (e.g., Dolo 650, Warf 5)"
                    className="w-full rounded-lg border border-[#D4DFE6] bg-white px-3 py-2.5 text-sm text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                  <datalist id={`med-list-${row.id}`}>
                    {(suggestions[row.id] ?? []).map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={row.dosage}
                    onChange={(e) => updateRow(row.id, 'dosage', e.target.value)}
                    placeholder="Dosage (e.g., 650 mg)"
                    className="w-full rounded-lg border border-[#D4DFE6] bg-white px-3 py-2 text-xs text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                  <input
                    type="text"
                    value={row.frequency}
                    onChange={(e) => updateRow(row.id, 'frequency', e.target.value)}
                    placeholder="Frequency (e.g., BD)"
                    className="w-full rounded-lg border border-[#D4DFE6] bg-white px-3 py-2 text-xs text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
                  />
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={addRow}
            className="mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-dashed border-[#B7CCD2] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0B6E75] transition-colors hover:border-[#0B6E75] hover:bg-[#F3F9FA] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add another medicine</span>
          </button>

          <div className="mt-5 border-t border-[#E6EDF1] pt-4">
            <label htmlFor="manual-notes" className="block text-xs font-semibold text-[#4F6273]">
              Notes (optional)
            </label>
            <textarea
              id="manual-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Patient context or follow-up reminder..."
              className="mt-1.5 w-full rounded-lg border border-[#D4DFE6] bg-white px-3 py-2 text-xs text-[#0F1F2E] placeholder:text-[#8494A3] focus:border-[#0B6E75] focus:outline-none focus:ring-2 focus:ring-[#0B6E75]/15"
            />
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={() => void runCheck()}
            className="mt-5 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_6px_18px_rgba(11,110,117,0.34)] active:scale-[0.98] disabled:opacity-60 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Checking interactions...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" />
                <span>Run safety check</span>
              </>
            )}
          </button>
        </div>

        <div className="lg:col-span-7">
          {analysis ? (
            <AnalysisReport
              analysis={analysis}
              language={language}
              onLanguageChange={onLanguageChange}
              onInspectCatalog={onInspectCatalog}
              onEditInManual={handleEditBack}
            />
          ) : (
            <div className="surface-card rounded-2xl p-8 sm:p-10">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EBF4F5] text-[#0B6E75]">
                <Layers className="h-6 w-6" />
              </div>
              <h3 className="mt-4 text-center font-display text-lg font-bold text-[#0F1F2E]">
                Ready to verify your medication list
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-center text-sm leading-relaxed text-[#4F6273]">
                Add medicines on the left or pick a scenario above. MedGuard checks formatting, DrugDB India, local Indian brands, and safety rules automatically.
              </p>

              <div className="mx-auto mt-7 grid max-w-lg grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-start gap-2.5 rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] p-3.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0E6F4E]" />
                  <div>
                    <p className="text-xs font-semibold text-[#0F1F2E]">Smart normalization</p>
                    <p className="mt-0.5 text-[11px] text-[#5B6E80]">
                      Handles “Tab.”, “Cap.”, “mg”, and hyphens cleanly.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5 rounded-xl border border-[#E6EDF1] bg-[#F9FBFD] p-3.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0B6E75]" />
                  <div>
                    <p className="text-xs font-semibold text-[#0F1F2E]">Full voice readout</p>
                    <p className="mt-0.5 text-[11px] text-[#5B6E80]">
                      Hear verified results slowly in 10 languages.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
