/**
 * Stage 1 normalization, strength/release-form extraction & RapidFuzz WRatio-equivalent matching.
 */

const NOISE_WORDS_REGEX =
  /\b(tab|tablet|tablets|cap|capsule|capsules|syp|syrup|inj|injection|drop|drops|oint|ointment|gel|cream|susp|suspension|inh|inhaler|sachet|soln|solution|lotion|spray|powder|respules|mg|mcg|ml|gm|g|iu|ip|bp|rx|sr|xr|er|dr|mr|cr|dt|md|pr|la|od)\b/gi;

const RELEASE_SUFFIX_REGEX = /\b(sr|xr|er|dr|mr|cr|dt|md|pr|la|xl|tr|ec|ir)\b/gi;

/**
 * Common Indian brand spelling / transliteration normalizations (conservative, non-destructive).
 */
const BRAND_SPELLING_EQUIVALENTS: Array<[RegExp, string]> = [
  [/\bamoxycillin\b/gi, 'amoxicillin'],
  [/\bparacetmol\b/gi, 'paracetamol'],
  [/\bacetaminophen\b/gi, 'paracetamol'],
  [/\bparacetomol\b/gi, 'paracetamol'],
  [/\bomeprazol\b/gi, 'omeprazole'],
  [/\bpantoprazol\b/gi, 'pantoprazole'],
  [/\bazithromycine\b/gi, 'azithromycin'],
  [/\bciprofloxacine\b/gi, 'ciprofloxacin'],
  [/\bclopidogril\b/gi, 'clopidogrel'],
  [/\batorvastatine\b/gi, 'atorvastatin'],
  [/\brosuvastatine\b/gi, 'rosuvastatin'],
  [/\baugmentine\b/gi, 'augmentin'],
];

/**
 * Stage 1 — Name Normalization (Before Matching)
 * Strips dosage forms, units, punctuation (dots, hyphens, slashes), and extra spaces.
 * Example: "Tab. Augmentin-625 Duo" -> "augmentin 625 duo"
 *          "Tab. Dolo-650 mg IP" -> "dolo 650"
 */
export function normalizeBrandQuery(raw: string): string {
  let cleaned = raw
    .toLowerCase()
    .replace(/(\d)(mg|mcg|µg|ug|ml|gm|g|iu)\b/gi, '$1 $2')
    // Replace dots only when NOT between two digits, so "Tab. Dolo 0.5 g" keeps "0.5"
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/[,\-_/\\()[\]{}:;"'+]+/g, ' ');

  for (const [pattern, replacement] of BRAND_SPELLING_EQUIVALENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  cleaned = cleaned
    .replace(NOISE_WORDS_REGEX, ' ')
    .replace(/[^a-z0-9.\s]/g, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Extracts explicit release/formulation suffixes (e.g., SR, XR, ER, DT, MD, CR, DR)
 * so "Metformin 500 SR" is NOT treated as identical to plain "Metformin 500".
 */
export function extractReleaseSuffixes(raw: string): string[] {
  const spaced = raw
    .toLowerCase()
    .replace(/[.,\-_/\\()[\]{}:;"'+]+/g, ' ');
  const matches = spaced.match(RELEASE_SUFFIX_REGEX) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase()))).sort();
}

export type NormalizedDosageForm =
  | 'Nasal Spray'
  | 'Nasal Drops'
  | 'Eye Drops'
  | 'Ear Drops'
  | 'Spray'
  | 'Tablet'
  | 'Capsule'
  | 'Syrup'
  | 'Suspension'
  | 'Injection'
  | 'Drops'
  | 'Inhaler'
  | 'Cream'
  | 'Ointment'
  | 'Gel'
  | 'Lotion'
  | 'Solution'
  | 'Sachet'
  | 'Powder';

/**
 * Extracts a normalized dosage form from a brand/prescription string or catalog dosage_form field.
 * Distinguishes specific routes like "Nasal Spray" vs "Nasal Drops" vs "Tablet" vs "Injection".
 */
export function extractNormalizedDosageForm(raw: string): NormalizedDosageForm | null {
  const t = (raw || '')
    .toLowerCase()
    .replace(/[.,\-_/\\()[\]{}:;"'+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return null;

  // Dual-labeled catalog entries like "Nasal spray/drops" are handled in compareDosageForms
  if (/\bnasal\s+sprays?\b/.test(t)) return 'Nasal Spray';
  if (/\bnasal\s+drops?\b/.test(t)) return 'Nasal Drops';
  if (/\b(eye|ophthalmic)\s+drops?\b/.test(t)) return 'Eye Drops';
  if (/\b(ear|otic)\s+drops?\b/.test(t)) return 'Ear Drops';
  if (/\b(tab|tabs|tablet|tablets)\b/.test(t)) return 'Tablet';
  if (/\b(cap|caps|capsule|capsules)\b/.test(t)) return 'Capsule';
  if (/\b(syp|syrup|syrups)\b/.test(t)) return 'Syrup';
  if (/\b(susp|suspension)\b/.test(t)) return 'Suspension';
  if (/\b(inj|injection|injections|infusion|ampoule|vial)\b/.test(t)) return 'Injection';
  if (/\b(inh|inhaler|respules|rotacap|nebulizer|nebuliser)\b/.test(t)) return 'Inhaler';
  if (/\bsprays?\b/.test(t)) return 'Spray';
  if (/\b(drop|drops)\b/.test(t)) return 'Drops';
  if (/\bcream\b/.test(t)) return 'Cream';
  if (/\b(oint|ointment)\b/.test(t)) return 'Ointment';
  if (/\bgel\b/.test(t)) return 'Gel';
  if (/\blotion\b/.test(t)) return 'Lotion';
  if (/\b(soln|solution|elixir)\b/.test(t)) return 'Solution';
  if (/\bsachet\b/.test(t)) return 'Sachet';
  if (/\bpowder\b/.test(t)) return 'Powder';
  return null;
}

/**
 * Compares normalized dosage forms between the prescription query and a catalog candidate.
 * Returns: 'match' (+8 bonus), 'compatible' (+5 bonus), 'mismatch' (-20 penalty), or 'unknown' (0).
 */
export function compareDosageForms(
  queryText: string,
  candidateText: string,
): 'match' | 'compatible' | 'mismatch' | 'unknown' {
  const qForm = extractNormalizedDosageForm(queryText);
  if (!qForm) return 'unknown';

  const cLower = (candidateText || '').toLowerCase();
  const cHasSpray = /\bsprays?\b/.test(cLower);
  const cHasDrops = /\bdrops?\b/.test(cLower);
  if ((qForm === 'Nasal Spray' || qForm === 'Spray' || qForm === 'Nasal Drops' || qForm === 'Drops') && cHasSpray && cHasDrops) {
    return 'compatible';
  }

  const cForm = extractNormalizedDosageForm(candidateText);
  if (!cForm) return 'unknown';
  if (qForm === cForm) return 'match';

  // Generic vs route-specific compatibility (e.g., "Nasal Spray" query vs catalog dosage_form="Spray")
  if (
    (qForm === 'Nasal Spray' && cForm === 'Spray') ||
    (qForm === 'Spray' && cForm === 'Nasal Spray') ||
    (qForm === 'Nasal Drops' && cForm === 'Drops') ||
    (qForm === 'Drops' && cForm === 'Nasal Drops') ||
    (qForm === 'Eye Drops' && cForm === 'Drops') ||
    (qForm === 'Ear Drops' && cForm === 'Drops') ||
    (qForm === 'Syrup' && cForm === 'Suspension') ||
    (qForm === 'Suspension' && cForm === 'Syrup')
  ) {
    return 'compatible';
  }

  return 'mismatch';
}

const COMBO_SUFFIX_CANONICAL: Record<string, string> = {
  p: 'P',
  d: 'D',
  m: 'M',
  plus: 'Plus',
  lc: 'LC',
  forte: 'Forte',
  cv: 'CV',
};

const FORM_LEADING_WORDS = new Set([
  'tab',
  'tabs',
  'tablet',
  'tablets',
  'cap',
  'caps',
  'capsule',
  'capsules',
  'syp',
  'syrup',
  'inj',
  'injection',
  'drop',
  'drops',
  'oint',
  'ointment',
  'gel',
  'cream',
  'susp',
  'suspension',
  'inh',
  'inhaler',
  'nasal',
  'spray',
  'eye',
  'ear',
  'oral',
  'soln',
  'solution',
]);

/**
 * Extracts explicit combination variant suffixes (-P, -D, -M, -Plus, -LC, -Forte, -CV)
 * ignoring the leading brand stem word (so "D-Rise" or "P-500" are not misflagged).
 */
export function extractComboSuffixes(raw: string): string[] {
  const tokens = (raw || '')
    .toLowerCase()
    .replace(/[.,\-_/\\()[\]{}:;"'+]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Drop leading dosage form words like "Tab" / "Cap" so the brand stem is always index 0
  let startIdx = 0;
  while (startIdx < tokens.length && FORM_LEADING_WORDS.has(tokens[startIdx])) {
    startIdx++;
  }
  const brandTokens = tokens.slice(startIdx);
  if (brandTokens.length <= 1) return [];

  const found: string[] = [];
  for (let i = 1; i < brandTokens.length; i++) {
    const canon = COMBO_SUFFIX_CANONICAL[brandTokens[i]];
    if (canon && !found.includes(canon)) {
      found.push(canon);
    }
  }
  return found;
}

/**
 * Returns combo suffixes added by the catalog candidate that were NOT present in the OCR query.
 * Example: query="Upcyte", candidate="Upcyte-P Tablet" -> ["P"]
 */
export function findExtraComboSuffixes(queryRaw: string, candidateRaw: string): string[] {
  const qSet = new Set(extractComboSuffixes(queryRaw));
  return extractComboSuffixes(candidateRaw).filter((s) => !qSet.has(s));
}

export function formatComboSuffixWarning(extraSuffixes: string[]): string | undefined {
  if (!extraSuffixes || extraSuffixes.length === 0) return undefined;
  const formatted = extraSuffixes.map((s) => `-${s}`).join(', ');
  return `Check variant suffix (${formatted})`;
}


export interface NormalizedStrength {
  /** Primary numeric value converted to canonical unit (mg for mass, ml for volume, % for percent, raw otherwise). */
  value: number;
  unit: 'mg' | 'ml' | 'percent' | 'iu' | 'raw';
  display: string;
}

const VITAMIN_D_HINT_REGEX =
  /\b(d\s*3|vit(?:amin)?\s*d\d*|cholecalciferol|colecalciferol|uprise|arachitol|calcirol|d-?rise|drise|tayo|lumia|d-?sol|dsol|depura|nanod|d\s*shot|d-?60|d60|max\s*d3|zy\s*d3|nu\s*d3)\b/i;

const UNIT_ONLY_TOKEN_REGEX =
  /^(?:mg|mcg|µg|ug|gm|g|ml|l|iu|dl|kg|tabs?|caps?|drops?|d|wk|day|hr|hrs?|%)$/i;

/**
 * Splits "/" between medicine names into alternative brands within one prescription item
 * (e.g., "Uprise D3 60k / Arachitol 60k" -> ["Uprise D3 60k", "Arachitol 60k"]),
 * while preserving strength ratios (e.g., "CALPOL 250/5", "Augmentin 500mg/125mg", "200mg/5ml").
 */
export function splitAlternativeBrands(raw: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed.includes('/')) return trimmed ? [trimmed] : [];

  const segments = trimmed
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length <= 1) return [trimmed];

  const isBrandSegment = (seg: string): boolean => {
    const words = seg.match(/[a-zA-Z]+/g) ?? [];
    const nonUnitWords = words.filter((w) => !UNIT_ONLY_TOKEN_REGEX.test(w));
    return nonUnitWords.some((w) => w.length >= 2);
  };

  const merged: string[] = [segments[0]];
  for (let i = 1; i < segments.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = segments[i];
    // Never split strength ratios like "250/5", "500mg/125mg", or "mg/ml"
    const rightStartsWithDigit = /^\d/.test(curr);
    const rightIsUnitOnly = UNIT_ONLY_TOKEN_REGEX.test(curr.split(/\s+/)[0] || '') && !isBrandSegment(curr);
    const leftLooksLikeStrengthOnly = /\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|gm|g|ml|iu)?$/i.test(prev) && !isBrandSegment(curr);
    if (rightStartsWithDigit || rightIsUnitOnly || leftLooksLikeStrengthOnly || !isBrandSegment(prev)) {
      merged[merged.length - 1] = `${prev}/${curr}`;
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/**
 * Parses "60k" (or "60K") next to a vitamin D brand into "60,000 IU".
 * Returns undefined if no vitamin D shorthand strength is present.
 */
export function normalizeVitaminDStrength(
  brandText: string,
  strengthText?: string,
): string | undefined {
  const combined = [brandText || '', strengthText || ''].join(' ').trim();
  if (!combined) return undefined;
  const kMatch = combined.match(/\b(\d+(?:\.\d+)?)\s*k(?:\s*iu)?\b/i);
  if (!kMatch) return undefined;
  if (!VITAMIN_D_HINT_REGEX.test(combined)) return undefined;
  const num = Number.parseFloat(kMatch[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const iuVal = Math.round(num * 1000);
  return `${iuVal.toLocaleString('en-US')} IU`;
}

/**
 * Extracts and unit-normalizes strength tokens so "0.5 g" matches "500 mg",
 * "500 mcg" matches "0.5 mg", and "60,000 IU" / "60k IU" normalize to 60000 iu.
 */
export function extractNormalizedStrengths(raw: string): NormalizedStrength[] {
  if (!raw) return [];
  const normalizedCommas = raw.replace(/(\d),(\d{3})\b/g, '$1$2');
  const results: NormalizedStrength[] = [];
  const regex = /(\d+(?:\.\d+)?)\s*(k\s*iu|mcg|µg|ug|mg|gm|g|ml|iu|%)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(normalizedCommas)) !== null) {
    const num = Number.parseFloat(match[1]);
    if (!Number.isFinite(num) || num <= 0) continue;
    const rawUnit = match[2].toLowerCase().replace(/\s+/g, '');
    if (rawUnit === 'kiu') {
      results.push({ value: roundNum(num * 1000), unit: 'iu', display: `${Math.round(num * 1000).toLocaleString('en-US')} IU` });
    } else if (rawUnit === 'mcg' || rawUnit === 'µg' || rawUnit === 'ug') {
      results.push({ value: roundNum(num / 1000), unit: 'mg', display: `${num} mcg` });
    } else if (rawUnit === 'mg') {
      results.push({ value: roundNum(num), unit: 'mg', display: `${num} mg` });
    } else if (rawUnit === 'g' || rawUnit === 'gm') {
      results.push({ value: roundNum(num * 1000), unit: 'mg', display: `${num} g` });
    } else if (rawUnit === 'ml') {
      results.push({ value: roundNum(num), unit: 'ml', display: `${num} ml` });
    } else if (rawUnit === 'iu') {
      results.push({ value: roundNum(num), unit: 'iu', display: `${num} IU` });
    } else if (rawUnit === '%') {
      results.push({ value: roundNum(num), unit: 'percent', display: `${num}%` });
    }
  }
  return results;
}

function roundNum(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Compares two strength lists accounting for unit conversion (e.g., 0.5 g == 500 mg).
 * Returns: 'match' | 'mismatch' | 'unknown'.
 */
export function compareStrengths(
  queryRaw: string,
  candidateRaw: string,
): 'match' | 'mismatch' | 'unknown' {
  const qNorm = extractNormalizedStrengths(queryRaw);
  const cNorm = extractNormalizedStrengths(candidateRaw);

  if (qNorm.length > 0 && cNorm.length > 0) {
    const overlap = qNorm.some((q) =>
      cNorm.some((c) => q.unit === c.unit && Math.abs(q.value - c.value) < 0.001),
    );
    return overlap ? 'match' : 'mismatch';
  }

  // If only one side specifies a unit (e.g., "500 mcg" vs "500"), never drop the unit
  // and compare raw numbers (500 mcg != 500 mg). Treat as unknown so a human must confirm.
  if (qNorm.length > 0 || cNorm.length > 0) {
    return 'unknown';
  }

  // Fallback to raw numbers only when NEITHER side includes a unit (e.g., "Dolo 650" vs "Dolo 500")
  const qNums = (queryRaw.toLowerCase().match(/\b\d+(?:\.\d+)?\b/g) ?? []).map(Number);
  const cNums = (candidateRaw.toLowerCase().match(/\b\d+(?:\.\d+)?\b/g) ?? []).map(Number);
  if (qNums.length > 0 && cNums.length > 0) {
    const overlap = qNums.some((qn) => cNums.some((cn) => Math.abs(qn - cn) < 0.001));
    return overlap ? 'match' : 'mismatch';
  }

  return 'unknown';
}

/**
 * Strips numbers/strengths from a normalized name for generic/active-ingredient matching.
 * Example: "paracetamol 500" -> "paracetamol"
 *          "pantoprazole 40" -> "pantoprazole"
 */
export function stripDosageUnits(raw: string): string {
  return normalizeBrandQuery(raw)
    .replace(/\b\d+(\.\d+)?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 100;
  if (!a.length || !b.length) return 0;

  const lenA = a.length;
  const lenB = b.length;

  const dp: number[] = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j++) dp[j] = j;

  for (let i = 1; i <= lenA; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= lenB; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }

  const dist = dp[lenB];
  return Math.max(0, Math.round((1 - dist / Math.max(lenA, lenB)) * 1000) / 10);
}

function partialRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.includes(shorter)) return 100;

  let best = 0;
  const win = shorter.length;
  const step = Math.max(1, Math.floor(win / 8));
  for (let i = 0; i <= longer.length - win; i += step) {
    const score = levenshteinSimilarity(shorter, longer.slice(i, i + win));
    if (score > best) best = score;
  }
  return best;
}

function tokenSortRatio(a: string, b: string): number {
  const sortTokens = (s: string) =>
    s
      .split(/\s+/)
      .filter(Boolean)
      .sort()
      .join(' ');
  return levenshteinSimilarity(sortTokens(a), sortTokens(b));
}

export function tokenSetRatio(a: string, b: string): number {
  const setA = new Set(a.split(/\s+/).filter(Boolean));
  const setB = new Set(b.split(/\s+/).filter(Boolean));
  if (!setA.size || !setB.size) return 0;

  const intersection: string[] = [];
  const diffA: string[] = [];
  const diffB: string[] = [];

  for (const t of setA) {
    if (setB.has(t)) intersection.push(t);
    else diffA.push(t);
  }
  for (const t of setB) {
    if (!setA.has(t)) diffB.push(t);
  }

  intersection.sort();
  diffA.sort();
  diffB.sort();

  const interStr = intersection.join(' ');
  const combinedA = [interStr, ...diffA].filter(Boolean).join(' ');
  const combinedB = [interStr, ...diffB].filter(Boolean).join(' ');

  if (!interStr) {
    return levenshteinSimilarity(combinedA, combinedB);
  }

  return Math.max(
    levenshteinSimilarity(interStr, combinedA),
    levenshteinSimilarity(interStr, combinedB),
    levenshteinSimilarity(combinedA, combinedB),
  );
}

/**
 * RapidFuzz-equivalent WRatio (0..100)
 */
export function wRatio(query: string, candidate: string): number {
  const a = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const b = candidate.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!a || !b) return 0;
  if (a === b) return 100;

  const base = levenshteinSimilarity(a, b);
  const shorterLen = Math.min(a.length, b.length);
  if (shorterLen < 3) {
    return base;
  }

  const lenRatio = Math.max(a.length, b.length) / shorterLen;
  const unbaseScale = 0.95;

  let best = base;
  if (lenRatio >= 1.5) {
    const partialScale = lenRatio > 8 ? 0.6 : 0.9;
    const pRatio = partialRatio(a, b) * partialScale;
    const tSort = tokenSortRatio(a, b) * unbaseScale * partialScale;
    const tSet = tokenSetRatio(a, b) * unbaseScale * partialScale;
    best = Math.max(best, pRatio, tSort, tSet);
  } else {
    const tSort = tokenSortRatio(a, b) * unbaseScale;
    const tSet = tokenSetRatio(a, b) * unbaseScale;
    best = Math.max(best, tSort, tSet);
  }

  return Math.min(100, Math.round(best * 10) / 10);
}
