import { GoogleGenAI } from '@google/genai';
import { createInteractionWithFallback, FAST_FAIL_HTTP_OPTIONS } from './geminiRetry.ts';
import { normalizeVitaminDStrength, splitAlternativeBrands } from './fuzzyMatch.ts';
import type {
  CroppedTextLine,
  PrescriptionExtractionResult,
  UncertainFieldName,
} from '../../src/types.ts';

const VALID_UNCERTAIN_FIELDS = new Set<UncertainFieldName>([
  'brand_name',
  'strength',
  'dosage',
  'frequency',
  'duration',
]);

const SYSTEM_PROMPT = `You are a multilingual clinical prescription analysis engine working as Stage 3 after OpenCV preprocessing and optional Microsoft TrOCR handwritten line extraction.

Prescriptions may be written in ANY language or mixed script (Marathi, Hindi, Bengali, Tamil, Telugu, Gujarati, Kannada, Malayalam, Punjabi, Urdu, Arabic, English, or mixed script).

Strict Safety & Accuracy Rules:
1. Identify detected_language accurately (e.g., "English", "Marathi", "Hindi", "English + Marathi (mixed)").
2. For each visible medication (reading top to bottom line by line without merging or skipping):
   - Compare the prescription image directly against any provided TrOCR line text hints. Treat TrOCR text as a secondary clue — trust clear visible handwriting over a TrOCR typo, and NEVER invent letters not present in the image.
   - Do NOT auto-correct unreadable medicine names into a guess! If any letter or digit is unclear, keep your literal reading (or mark it "[unclear]" if unreadable) AND list the uncertain field name(s) in uncertain_fields.
   - Do NOT invent or recommend starting, stopping, or changing any medicine.
   - Watch carefully for handwritten look-alike characters (n/u/r, l/t/i, a/o, c/e, m/rn, P/D, 5/6, 2/3, 0/6) and preserve exact suffixes written (-D, -LS, -CV, -OZ, Plus, Duo, Forte, SR, XR, DT, MD).
   - brand_name_raw: Keep the FULL brand name EXACTLY as scanned (every word, prefix, suffix, strength token, and slash alternative). NEVER shorten or truncate a brand name. Transliterate/read into English Latin characters only when written in a non-English script (e.g., "डोलो 650" -> "Dolo 650", "पॅन-डी" -> "Pan-D"). Do NOT add brand words that are not visibly written.
   - brand_name_original: Copy the exact non-English script if present (else "").
   - alternative_brands: When "/" appears BETWEEN medicine/brand names on the same prescription line (e.g., "Dolo 650 / Calpol 650" or "Uprise D3 60k / Arachitol 60k"), keep it as ONE prescription item, preserve the full text in brand_name_raw, and list each alternative brand separately in alternative_brands. Do NOT treat "/" inside numeric strength ratios (e.g., "250/5", "500mg/125mg", "200mg/5ml") as alternative brands.
   - strength: Exact written strength (e.g., "650 mg", "500 mg / 125 mg", or "" if not written). If "60k" / "60K" appears next to a Vitamin D brand (e.g., D3, Uprise-D3, Arachitol, Calcirol, Cholecalciferol, D-Rise, Tayo, Lumia), set strength to "60,000 IU" while keeping "60k" untouched in brand_name_raw.
   - dosage_form_raw: Exact written form (e.g., "Tablet", "Capsule", "Syrup", "Injection", or "" if not written).
   - dosage: Exact dose per intake (e.g., "1 tablet", "5 ml", "650 mg", or "Not specified").
   - frequency: Schedule and meal instructions in clear English (e.g., "Twice daily after food", "OD before breakfast", "Not specified"). Convert regional numerals to standard digits.
   - duration: Course TIME period ONLY if written (e.g., "5 days", "8 weeks", "1 month", or "Not specified"). NEVER put a tablet/capsule/bottle count here.
   - total_quantity: Total units/quantity to dispense ONLY if written (e.g., "10 tablets", "8 capsules", "1 bottle", "30 tabs", or "Not specified"). Extract this separately from duration; NEVER put days/weeks/months here.
   - ocr_confidence: Technical text-extraction legibility estimate from 0.0 to 1.0 (NOT catalog match certainty). Return null if you cannot reliably estimate legibility. Use < 0.7 if ANY character is ambiguous.
   - uncertain_fields: Array containing any field that is unclear, ambiguous, or missing from handwriting. Allowed values: "brand_name", "strength", "dosage", "frequency", "duration".
   - matched_region_index: If TrOCR cropped lines were supplied, return the 1-based line_id that best matches this medicine (or null if none).
3. doctor_notes: Translate general instructions or follow-up notes into clear English.
4. doctor_notes_original: Preserve original non-English script notes (else "").
5. document_type: Short English description (e.g., "Handwritten Outpatient Prescription", "Printed Hospital Prescription").`;

const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    document_type: { type: 'string' },
    detected_language: { type: 'string' },
    doctor_notes: { type: 'string' },
    doctor_notes_original: { type: 'string' },
    medicines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          brand_name_raw: { type: 'string' },
          brand_name_original: { type: 'string' },
          alternative_brands: {
            type: 'array',
            items: { type: 'string' },
          },
          strength: { type: 'string' },
          dosage_form_raw: { type: 'string' },
          dosage: { type: 'string' },
          frequency: { type: 'string' },
          duration: { type: 'string' },
          total_quantity: { type: 'string' },
          ocr_confidence: { type: 'number', nullable: true },
          uncertain_fields: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['brand_name', 'strength', 'dosage', 'frequency', 'duration'],
            },
          },
          matched_region_index: { type: 'integer', nullable: true },
        },
        required: ['brand_name_raw', 'dosage', 'frequency'],
      },
    },
  },
  required: ['document_type', 'detected_language', 'doctor_notes', 'medicines'],
};

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: FAST_FAIL_HTTP_OPTIONS,
  });
}

function parseDataUrl(dataUrl?: string): { mimeType: string; data: string } | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(5, commaIdx);
  const semiIdx = header.indexOf(';');
  const mimeType = semiIdx === -1 ? header : header.slice(0, semiIdx);
  const data = dataUrl.slice(commaIdx + 1).trim();
  if (!data || !mimeType.startsWith('image/')) return null;
  return { mimeType, data };
}

export async function extractPrescriptionFromImage(
  imageBuffer: Buffer,
  mimeType: string,
  trocrLines?: CroppedTextLine[],
  options?: {
    preprocessedPreviewDataUrl?: string;
    skewAngleDeg?: number;
  },
): Promise<PrescriptionExtractionResult> {
  const ai = getClient();
  const base64Data = imageBuffer.toString('base64');

  const model = process.env.GEMINI_OCR_MODEL?.trim() || 'gemini-4-hydrogen';

  const trocrContext =
    Array.isArray(trocrLines) && trocrLines.length > 0
      ? `\n\nOptional Stage-2 Microsoft TrOCR handwritten line readings (verify visually against the image — do NOT blindly copy errors):\n${trocrLines
          .map(
            (l) =>
              `- Line ${l.line_id}: "${l.trocr_text || '(empty)'}" (technical est. ${(l.trocr_confidence * 100).toFixed(0)}%${l.truncated ? ', truncated' : ''})`,
          )
          .join('\n')}`
      : '';

  const enhancedParsed = parseDataUrl(options?.preprocessedPreviewDataUrl);
  const includeEnhanced = Boolean(
    enhancedParsed &&
      enhancedParsed.data.length <= 2_500_000 &&
      Math.abs(options?.skewAngleDeg ?? 0) >= 1.2,
  );

  const inputItems: Array<
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'text'; text: string }
  > = [
    {
      type: 'image',
      mime_type: mimeType,
      data: base64Data,
    },
  ];

  if (includeEnhanced && enhancedParsed) {
    inputItems.push({
      type: 'image',
      mime_type: enhancedParsed.mimeType,
      data: enhancedParsed.data,
    });
  }

  const dualImageHint = includeEnhanced
    ? ' A deskewed, contrast-enhanced OpenCV copy is attached as the second image to help clarify tilted or faint strokes.'
    : '';

  inputItems.push({
    type: 'text',
    text: `Analyze this prescription image carefully regardless of language.${dualImageHint} Extract each medicine's FULL brand name (never truncate), alternative brands separated by "/" within the same item, strength (parse "60k" next to a vitamin D brand as "60,000 IU"), dosage, frequency, duration, and total_quantity separately without inventing or guessing unreadable text. Flag every unclear field in uncertain_fields.${trocrContext}`,
  });

  const interaction = await createInteractionWithFallback(
    ai,
    {
      system_instruction: SYSTEM_PROMPT,
      input: inputItems,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: EXTRACTION_SCHEMA,
      },
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
    },
    {
      primaryModel: model,
      perAttemptTimeoutMs: 45000,
      hedgeDelayMs: 7000,
      label: 'extractor',
    },
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('No structured extraction output was returned from the vision service.');
  }

  const cleanedJson = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanedJson);
  } catch {
    throw new Error('Vision extraction returned malformed JSON. Please retry with a clearer image.');
  }

  const obj = parsed as Partial<PrescriptionExtractionResult>;
  const medicines = Array.isArray(obj.medicines)
    ? obj.medicines
        .filter((m) => m && typeof m.brand_name_raw === 'string' && m.brand_name_raw.trim().length > 0)
        .map((m) => {
          // Separate real OCR confidence from missing/unavailable values — NEVER fabricate 0.5 or 1.0
          const hasValidOcrScore =
            typeof m.ocr_confidence === 'number' &&
            Number.isFinite(m.ocr_confidence) &&
            m.ocr_confidence >= 0 &&
            m.ocr_confidence <= 1;
          const ocrConf: number | null = hasValidOcrScore ? m.ocr_confidence : null;

          // If TrOCR matched this line and returned a real token-score probability, keep it clearly tagged
          const matchedLine =
            typeof m.matched_region_index === 'number' && Array.isArray(trocrLines)
              ? trocrLines.find((l) => l.line_id === m.matched_region_index)
              : undefined;
          const trocrHasScore =
            matchedLine &&
            matchedLine.trocr_text &&
            typeof matchedLine.trocr_confidence === 'number' &&
            Number.isFinite(matchedLine.trocr_confidence) &&
            matchedLine.trocr_confidence > 0;

          const effectiveOcrConf: number | null = trocrHasScore
            ? Math.max(0, Math.min(1, matchedLine.trocr_confidence))
            : ocrConf;
          const ocrConfSource: 'trocr' | 'vision_estimate' | 'unavailable' = trocrHasScore
            ? 'trocr'
            : hasValidOcrScore
              ? 'vision_estimate'
              : 'unavailable';

          const rawUncertain = Array.isArray(m.uncertain_fields)
            ? m.uncertain_fields.filter((f): f is UncertainFieldName =>
                typeof f === 'string' && VALID_UNCERTAIN_FIELDS.has(f as UncertainFieldName),
              )
            : [];
          const uncertainSet = new Set<UncertainFieldName>(rawUncertain);
          if (
            (effectiveOcrConf !== null && effectiveOcrConf < 0.7) ||
            m.brand_name_raw.toLowerCase().includes('unclear')
          ) {
            uncertainSet.add('brand_name');
          }
          const dosageStr =
            typeof m.dosage === 'string' && m.dosage.trim() ? m.dosage.trim() : 'Not specified';
          if (dosageStr === 'Not specified' || dosageStr.toLowerCase().includes('unclear')) {
            uncertainSet.add('dosage');
          }
          const freqStr =
            typeof m.frequency === 'string' && m.frequency.trim() ? m.frequency.trim() : 'Not specified';
          if (freqStr === 'Not specified' || freqStr.toLowerCase().includes('unclear')) {
            uncertainSet.add('frequency');
          }

          const rawAltBrands = Array.isArray(m.alternative_brands)
            ? m.alternative_brands
                .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                .map((x) => x.trim())
            : [];
          const splitAlts = splitAlternativeBrands(m.brand_name_raw.trim());
          const altBrands = Array.from(
            new Set(rawAltBrands.length > 1 ? rawAltBrands : splitAlts),
          );
          const rawStrengthVal =
            typeof m.strength === 'string' && m.strength.trim() ? m.strength.trim() : undefined;
          const vitDStrength = normalizeVitaminDStrength(m.brand_name_raw.trim(), rawStrengthVal);

          return {
            brand_name_raw: m.brand_name_raw.trim(),
            brand_name_original:
              typeof m.brand_name_original === 'string' && m.brand_name_original.trim()
                ? m.brand_name_original.trim()
                : undefined,
            alternative_brands: altBrands.length > 1 ? altBrands : undefined,
            strength: vitDStrength ?? rawStrengthVal,
            dosage_form_raw:
              typeof m.dosage_form_raw === 'string' && m.dosage_form_raw.trim()
                ? m.dosage_form_raw.trim()
                : undefined,
            dosage: dosageStr,
            frequency: freqStr,
            duration:
              typeof m.duration === 'string' && m.duration.trim() ? m.duration.trim() : 'Not specified',
            total_quantity:
              typeof m.total_quantity === 'string' && m.total_quantity.trim()
                ? m.total_quantity.trim()
                : 'Not specified',
            ocr_confidence: effectiveOcrConf,
            ocr_confidence_source: ocrConfSource,
            uncertain_fields: Array.from(uncertainSet),
            matched_region_index:
              typeof m.matched_region_index === 'number' && Number.isInteger(m.matched_region_index)
                ? m.matched_region_index
                : null,
          };
        })
    : [];

  return {
    document_type:
      typeof obj.document_type === 'string' && obj.document_type.trim()
        ? obj.document_type.trim()
        : 'Outpatient Prescription',
    detected_language:
      typeof obj.detected_language === 'string' && obj.detected_language.trim()
        ? obj.detected_language.trim()
        : 'English',
    doctor_notes: typeof obj.doctor_notes === 'string' ? obj.doctor_notes.trim() : '',
    doctor_notes_original:
      typeof obj.doctor_notes_original === 'string' && obj.doctor_notes_original.trim()
        ? obj.doctor_notes_original.trim()
        : undefined,
    ocr_model_used: interaction.model_used || model,
    medicines,
  };
}
