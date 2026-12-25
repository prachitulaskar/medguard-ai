import { GoogleGenAI } from '@google/genai';
import { createInteractionWithFallback, FAST_FAIL_HTTP_OPTIONS } from './geminiRetry.ts';
import type { PrescriptionAnalysisResponse } from '../../src/types.ts';
import { LANGUAGE_MAP, type SupportedLanguageCode } from '../../src/i18n/languages.ts';

let translateAi: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!translateAi) {
    translateAi = new GoogleGenAI({
      apiKey,
      httpOptions: FAST_FAIL_HTTP_OPTIONS,
    });
  }
  return translateAi;
}

const TRANSLATION_SCHEMA = {
  type: 'object',
  properties: {
    document_type: { type: 'string' },
    doctor_notes: { type: 'string' },
    disclaimer: { type: 'string' },
    medicines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dosage: { type: 'string' },
          frequency: { type: 'string' },
          safety_note: { type: 'string' },
          used_for: { type: 'array', items: { type: 'string' } },
          how_it_works: { type: 'string' },
          common_side_effects: { type: 'array', items: { type: 'string' } },
          when_to_seek_help: { type: 'string' },
        },
        required: [
          'dosage',
          'frequency',
          'safety_note',
          'used_for',
          'how_it_works',
          'common_side_effects',
          'when_to_seek_help',
        ],
      },
    },
    safety_warnings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          recommendation: { type: 'string' },
        },
        required: ['title', 'description', 'recommendation'],
      },
    },
  },
  required: ['document_type', 'doctor_notes', 'disclaimer', 'medicines', 'safety_warnings'],
};

/**
 * Translates human-readable report fields into the target language while
 * keeping medicine brand names, product IDs, scores, and active molecule keys untouched.
 */
export async function translateAnalysisReport(
  analysis: PrescriptionAnalysisResponse,
  targetLanguage: SupportedLanguageCode,
): Promise<PrescriptionAnalysisResponse> {
  if (targetLanguage === 'en') {
    return { ...analysis, active_language: 'en' };
  }

  const lang = LANGUAGE_MAP[targetLanguage];
  const ai = getClient();

  const sourcePayload = {
    document_type: analysis.document_type,
    doctor_notes: analysis.doctor_notes,
    disclaimer: analysis.disclaimer,
    medicines: analysis.medicines.map((m) => ({
      brand_reference: m.matched_brand_name ?? m.brand_name_raw,
      dosage: m.dosage,
      frequency: m.frequency,
      safety_note: m.safety_note,
      used_for: m.used_for ?? [],
      how_it_works: m.how_it_works ?? '',
      common_side_effects: m.common_side_effects ?? [],
      when_to_seek_help: m.when_to_seek_help ?? '',
    })),
    safety_warnings: analysis.safety_warnings.map((w) => ({
      title: w.title,
      description: w.description,
      recommendation: w.recommendation,
    })),
  };

  const interaction = await createInteractionWithFallback(
    ai,
    {
      system_instruction: `You are a careful medical translator helping patients and older adults read prescription verification reports in ${lang.name} (${lang.nativeName}, ${lang.scriptName} script).

Rules:
- Translate document_type, doctor_notes, disclaimer, every medicine's dosage, frequency, safety_note, used_for, how_it_works, common_side_effects, and when_to_seek_help, and every warning's title, description, and recommendation into natural, simple, easy-to-read ${lang.name} (${lang.nativeName}).
- Expand common medical abbreviations (OD = once a day, BD = twice a day, TDS = three times a day, HS = at bedtime, SOS = when needed) into clear everyday ${lang.name} phrases.
- If a medicine's used_for/common_side_effects arrays are empty or how_it_works/when_to_seek_help are empty strings, keep them empty.
- Keep brand names (like Dolo 650, Combiflam, Warf 5, Augmentin 625 Duo) accurate and unchanged or clearly recognizable in English letters.
- Preserve the EXACT array lengths and order for medicines and safety_warnings.
- Do NOT alter, invent, or remove any clinical fact or dosage number.`,
      input: JSON.stringify(sourcePayload),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: TRANSLATION_SCHEMA,
      },
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    },
    { label: 'translator', perAttemptTimeoutMs: 20000 },
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error(`Could not translate report into ${lang.name}.`);
  }

  let translated: {
    document_type?: string;
    doctor_notes?: string;
    disclaimer?: string;
    medicines?: Array<{
      dosage: string;
      frequency: string;
      safety_note: string;
      used_for?: string[];
      how_it_works?: string;
      common_side_effects?: string[];
      when_to_seek_help?: string;
    }>;
    safety_warnings?: Array<{ title: string; description: string; recommendation: string }>;
  };

  try {
    translated = JSON.parse(rawText);
  } catch {
    throw new Error(`Translation returned malformed data for ${lang.name}.`);
  }

  const nextMedicines = analysis.medicines.map((med, i) => {
    const tr = translated.medicines?.[i];
    if (!tr) return med;
    return {
      ...med,
      dosage: tr.dosage?.trim() || med.dosage,
      frequency: tr.frequency?.trim() || med.frequency,
      safety_note: tr.safety_note?.trim() || med.safety_note,
      used_for:
        med.confidence_level === 'RED'
          ? []
          : tr.used_for && tr.used_for.length > 0
            ? tr.used_for.map((s) => s.trim()).filter(Boolean)
            : med.used_for,
      how_it_works:
        med.confidence_level === 'RED'
          ? null
          : tr.how_it_works?.trim() || med.how_it_works,
      common_side_effects:
        med.confidence_level === 'RED'
          ? []
          : tr.common_side_effects && tr.common_side_effects.length > 0
            ? tr.common_side_effects.map((s) => s.trim()).filter(Boolean)
            : med.common_side_effects,
      when_to_seek_help:
        med.confidence_level === 'RED'
          ? null
          : tr.when_to_seek_help?.trim() || med.when_to_seek_help,
    };
  });

  const nextWarnings = analysis.safety_warnings.map((w, i) => {
    const tr = translated.safety_warnings?.[i];
    if (!tr) return w;
    return {
      ...w,
      title: tr.title?.trim() || w.title,
      description: tr.description?.trim() || w.description,
      recommendation: tr.recommendation?.trim() || w.recommendation,
    };
  });

  return {
    ...analysis,
    active_language: targetLanguage,
    document_type: translated.document_type?.trim() || analysis.document_type,
    doctor_notes:
      analysis.doctor_notes && translated.doctor_notes?.trim()
        ? translated.doctor_notes.trim()
        : analysis.doctor_notes,
    disclaimer: translated.disclaimer?.trim() || analysis.disclaimer,
    medicines: nextMedicines,
    safety_warnings: nextWarnings,
  };
}
