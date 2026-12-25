import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  OcrEvaluationMedicinePair,
  OcrEvaluationRecord,
  OcrEvaluationSummary,
} from '../../src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORE_PATH = path.resolve(__dirname, '../data/ocr_evaluations.json');

function normalizeForMetric(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein<T>(a: T[], b: T[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function computeCer(reference: string, hypothesis: string): number {
  const ref = normalizeForMetric(reference);
  const hyp = normalizeForMetric(hypothesis);
  if (!ref.length) return hyp.length === 0 ? 0 : 1;
  return Math.round((levenshtein(ref.split(''), hyp.split('')) / ref.length) * 10000) / 10000;
}

export function computeWer(reference: string, hypothesis: string): number {
  const refWords = normalizeForMetric(reference).split(' ').filter(Boolean);
  const hypWords = normalizeForMetric(hypothesis).split(' ').filter(Boolean);
  if (!refWords.length) return hypWords.length === 0 ? 0 : 1;
  return Math.round((levenshtein(refWords, hypWords) / refWords.length) * 10000) / 10000;
}

function readRecords(): OcrEvaluationRecord[] {
  try {
    if (!fs.existsSync(STORE_PATH)) return [];
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OcrEvaluationRecord[]) : [];
  } catch {
    return [];
  }
}

function writeRecords(records: OcrEvaluationRecord[]): void {
  const dir = path.dirname(STORE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(STORE_PATH, JSON.stringify(records, null, 2), 'utf8');
}

export function buildEvaluationSummary(records?: OcrEvaluationRecord[]): OcrEvaluationSummary {
  const list = records ?? readRecords();
  if (list.length === 0) {
    return {
      total_runs: 0,
      avg_cer: 0,
      avg_wer: 0,
      avg_medicine_name_accuracy: null,
      avg_dosage_accuracy: null,
      avg_strength_accuracy: null,
      results: [],
    };
  }

  const avgCer = list.reduce((sum, r) => sum + r.cer, 0) / list.length;
  const avgWer = list.reduce((sum, r) => sum + r.wer, 0) / list.length;

  const medVals = list.map((r) => r.medicine_name_accuracy).filter((v): v is number => typeof v === 'number');
  const doseVals = list.map((r) => r.dosage_accuracy).filter((v): v is number => typeof v === 'number');
  const strengthVals = list.map((r) => r.strength_accuracy).filter((v): v is number => typeof v === 'number');

  return {
    total_runs: list.length,
    avg_cer: Math.round(avgCer * 10000) / 10000,
    avg_wer: Math.round(avgWer * 10000) / 10000,
    avg_medicine_name_accuracy:
      medVals.length > 0 ? Math.round((medVals.reduce((s, v) => s + v, 0) / medVals.length) * 10000) / 10000 : null,
    avg_dosage_accuracy:
      doseVals.length > 0 ? Math.round((doseVals.reduce((s, v) => s + v, 0) / doseVals.length) * 10000) / 10000 : null,
    avg_strength_accuracy:
      strengthVals.length > 0
        ? Math.round((strengthVals.reduce((s, v) => s + v, 0) / strengthVals.length) * 10000) / 10000
        : null,
    results: list.slice().reverse(),
  };
}

export function recordEvaluation(input: {
  reference_text: string;
  hypothesis_text: string;
  reference_medicines?: OcrEvaluationMedicinePair[];
  hypothesis_medicines?: OcrEvaluationMedicinePair[];
  pipeline_used?: 'opencv_trocr' | 'opencv_only' | 'gemini_vision_only';
  note?: string;
}): OcrEvaluationRecord {
  const cer = computeCer(input.reference_text, input.hypothesis_text);
  const wer = computeWer(input.reference_text, input.hypothesis_text);

  const refMeds = input.reference_medicines ?? [];
  const hypMeds = input.hypothesis_medicines ?? [];

  let medAcc: number | null = null;
  let doseAcc: number | null = null;
  let strengthAcc: number | null = null;

  if (refMeds.length > 0) {
    let nameHits = 0;
    let doseHits = 0;
    let strengthCompared = 0;
    let strengthHits = 0;
    for (let i = 0; i < refMeds.length; i++) {
      const refItem = refMeds[i];
      const hypItem = hypMeds[i] ?? { name: '', dosage: '' };
      if (normalizeForMetric(refItem.name) === normalizeForMetric(hypItem.name)) {
        nameHits++;
      }
      if (normalizeForMetric(refItem.dosage) === normalizeForMetric(hypItem.dosage)) {
        doseHits++;
      }
      if (typeof refItem.strength === 'string' && refItem.strength.trim().length > 0) {
        strengthCompared++;
        if (normalizeForMetric(refItem.strength) === normalizeForMetric(hypItem.strength || '')) {
          strengthHits++;
        }
      }
    }
    medAcc = Math.round((nameHits / refMeds.length) * 10000) / 10000;
    doseAcc = Math.round((doseHits / refMeds.length) * 10000) / 10000;
    if (strengthCompared > 0) {
      strengthAcc = Math.round((strengthHits / strengthCompared) * 10000) / 10000;
    }
  }

  const record: OcrEvaluationRecord = {
    id: `eval_${crypto.randomUUID().slice(0, 8)}`,
    recorded_at: new Date().toISOString(),
    reference_text: input.reference_text,
    hypothesis_text: input.hypothesis_text,
    cer,
    wer,
    medicine_name_accuracy: medAcc,
    dosage_accuracy: doseAcc,
    strength_accuracy: strengthAcc,
    items_compared: refMeds.length,
    pipeline_used: input.pipeline_used,
    note: input.note?.trim() || undefined,
  };

  const existing = readRecords();
  existing.push(record);
  writeRecords(existing.slice(-200)); // Cap stored history cleanly
  return record;
}

export function deleteEvaluation(id: string): boolean {
  const existing = readRecords();
  const next = existing.filter((r) => r.id !== id);
  if (next.length === existing.length) return false;
  writeRecords(next);
  return true;
}
