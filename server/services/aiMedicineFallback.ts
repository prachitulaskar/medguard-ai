import { GoogleGenAI } from '@google/genai';
import { createInteractionWithFallback, FAST_FAIL_HTTP_OPTIONS } from './geminiRetry.ts';

export interface AiFallbackResult {
  is_known_medicine: boolean;
  canonical_name: string;
  generic_name: string;
  active_ingredients: string[];
  dosage_form: string;
  therapeutic_class: string;
  confidence: number; // 0 to 1
}

let aiFallbackClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!aiFallbackClient) {
    aiFallbackClient = new GoogleGenAI({
      apiKey,
      httpOptions: FAST_FAIL_HTTP_OPTIONS,
    });
  }
  return aiFallbackClient;
}

const FALLBACK_SCHEMA = {
  type: 'object',
  properties: {
    is_known_medicine: {
      type: 'boolean',
      description: 'True only if this is a real, recognized human pharmaceutical brand or generic medicine.',
    },
    canonical_name: {
      type: 'string',
      description: 'Standard display name of the medicine if recognized, else empty string.',
    },
    generic_name: {
      type: 'string',
      description: 'Likely generic composition if known (e.g., "Levosulpiride (75mg) + Rabeprazole (20mg)"), else empty string.',
    },
    active_ingredients: {
      type: 'array',
      items: { type: 'string' },
      description: 'Lowercase generic active molecule names only (no dosage numbers), e.g. ["rabeprazole", "levosulpiride"].',
    },
    dosage_form: {
      type: 'string',
      description: 'Common form such as Tablet, Capsule, Syrup, Injection, Eye Drops, or empty string.',
    },
    therapeutic_class: {
      type: 'string',
      description: 'Short class such as Antibiotic, NSAID, Proton Pump Inhibitor, Antihypertensive, or empty string.',
    },
    confidence: {
      type: 'number',
      description: 'Confidence between 0.0 and 1.0 that the name maps to a real medicine.',
    },
  },
  required: [
    'is_known_medicine',
    'canonical_name',
    'generic_name',
    'active_ingredients',
    'dosage_form',
    'therapeutic_class',
    'confidence',
  ],
};

/**
 * AI Knowledge Fallback (only called when DrugDB and Local Catalog fail).
 * Never guesses illegible text: returns null if uncertain or API unavailable.
 */
export async function lookupMedicineViaAiFallback(
  cleanedName: string,
  rawName: string,
): Promise<AiFallbackResult | null> {
  const ai = getClient();
  if (!ai) return null;

  const trimmed = cleanedName.trim();
  // Do not ask AI to guess tiny/noisy fragments
  if (trimmed.length < 3 || !/[a-z]{3}/i.test(trimmed)) {
    return null;
  }

  try {
    const aiPromise = createInteractionWithFallback(
      ai,
      {
        system_instruction: `You are a conservative pharmaceutical reference verifier checking whether a prescription entry refers to a real, well-established human medicine.

Strict Safety Rules:
- Set is_known_medicine = true ONLY if you are highly certain this exact spelling is a real, marketed pharmaceutical brand or generic medication AND you know its exact composition.
- NEVER infer or fabricate active ingredients from suffixes or partial spellings (for example, "-P", "-D", "-SR", "-M" do NOT prove Paracetamol, Domperidone, or any specific drug).
- If the text looks unfamiliar, possibly misread by OCR, misspelled, gibberish, or you have any doubt about its exact composition, set is_known_medicine = false, canonical_name = "", generic_name = "", active_ingredients = [], and confidence = 0.
- Active ingredients must be lowercase generic molecule names ONLY (no strengths like "650mg").
- Return confidence between 0.0 and 1.0 (use >= 0.85 only when genuinely certain of exact identity and composition).`,
        input: `Cleaned name: "${trimmed}"\nOriginal text: "${rawName.slice(0, 120)}"\nIs this a known medicine?`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: FALLBACK_SCHEMA,
        },
        generation_config: {
          thinking_level: 'low',
        },
        store: false,
      },
      { label: 'ai-medicine-fallback', perAttemptTimeoutMs: 7000 },
    );

    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 8000),
    );
    const interaction = await Promise.race([aiPromise, timeoutPromise]);
    if (!interaction) return null;

    const rawText = interaction.output_text?.trim();
    if (!rawText) return null;

    const cleanedJson = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleanedJson) as Partial<AiFallbackResult>;
    if (
      !parsed.is_known_medicine ||
      typeof parsed.confidence !== 'number' ||
      parsed.confidence < 0.85 ||
      !parsed.canonical_name?.trim()
    ) {
      return null;
    }

    const activeIngredients = Array.isArray(parsed.active_ingredients)
      ? parsed.active_ingredients
          .filter((s): s is string => typeof s === 'string' && s.trim().length >= 2)
          .map((s) => s.trim().toLowerCase())
          .slice(0, 6)
      : [];

    return {
      is_known_medicine: true,
      canonical_name: parsed.canonical_name.trim(),
      generic_name: parsed.generic_name?.trim() || activeIngredients.join(' + ') || 'Generic composition unconfirmed',
      active_ingredients: activeIngredients,
      dosage_form: parsed.dosage_form?.trim() || 'Medicine',
      therapeutic_class: parsed.therapeutic_class?.trim() || 'Unclassified reference match',
      confidence: Math.max(0, Math.min(1, parsed.confidence)),
    };
  } catch {
    return null;
  }
}
