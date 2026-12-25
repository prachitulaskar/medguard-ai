import { GoogleGenAI } from '@google/genai';
import { createInteractionWithFallback, FAST_FAIL_HTTP_OPTIONS } from './geminiRetry.ts';
import type { VerifiedMedicine } from '../../src/types.ts';

export interface PatientMedicineInfo {
  used_for: string[];
  how_it_works: string | null;
  common_side_effects: string[];
  when_to_seek_help: string | null;
}

const infoCache = new Map<string, PatientMedicineInfo>();
let patientInfoClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!patientInfoClient) {
    patientInfoClient = new GoogleGenAI({
      apiKey,
      httpOptions: FAST_FAIL_HTTP_OPTIONS,
    });
  }
  return patientInfoClient;
}

function makeCacheKey(med: VerifiedMedicine): string {
  if (med.active_ingredients.length > 0) {
    return [...med.active_ingredients].sort().join('|').toLowerCase();
  }
  return (med.generic_name || med.matched_brand_name || '').trim().toLowerCase();
}

const BATCH_INFO_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          used_for: {
            type: 'array',
            items: { type: 'string' },
            description: '2 to 4 concise plain-language conditions this medicine is commonly used for.',
          },
          how_it_works: {
            type: 'string',
            description: '1 short plain-language sentence explaining its effect without jargon.',
          },
          common_side_effects: {
            type: 'array',
            items: { type: 'string' },
            description: '2 to 4 common mild side effects patients may notice.',
          },
          when_to_seek_help: {
            type: 'string',
            description: '1 short sentence for rare serious warning signs (empty string if none notable).',
          },
        },
        required: ['key', 'used_for', 'how_it_works', 'common_side_effects', 'when_to_seek_help'],
      },
    },
  },
  required: ['items'],
};

/**
 * Enriches verified (GREEN / YELLOW) medicines with concise, plain-language
 * "Commonly used for", effect, common side effects, and warning signs.
 *
 * Safety rule: RED (unverified) medicines are NEVER enriched.
 * Runs ONE batched Gemini call only for uncached ingredient combinations.
 */
export async function enrichMedicinesWithPatientInfo(
  medicines: VerifiedMedicine[],
): Promise<VerifiedMedicine[]> {
  const uncachedRequests = new Map<
    string,
    { key: string; name: string; generic_name: string; active_ingredients: string[] }
  >();

  for (const med of medicines) {
    if (med.confidence_level === 'RED' || !med.matched_brand_name) continue;
    const key = makeCacheKey(med);
    if (!key || infoCache.has(key) || uncachedRequests.has(key)) continue;

    uncachedRequests.set(key, {
      key,
      name: med.matched_brand_name,
      generic_name: med.generic_name || med.matched_brand_name,
      active_ingredients: med.active_ingredients,
    });
  }

  if (uncachedRequests.size > 0) {
    const ai = getClient();
    if (ai) {
      const requestList = Array.from(uncachedRequests.values());
      try {
        const aiPromise = createInteractionWithFallback(
          ai,
          {
            system_instruction: `You write clear, accurate, plain-language patient medicine summaries for non-medical readers and older adults.

Rules:
- For each medicine entry, return:
  * "used_for": 2–4 short everyday condition tags (e.g., ["Fever", "Headache", "Body ache"]). NEVER claim or guess why a specific doctor prescribed it—stick strictly to common, established medical uses.
  * "how_it_works": 1 short sentence in everyday English explaining its effect (e.g., "Reduces pain signals and lowers body temperature.").
  * "common_side_effects": 2–4 short mild side effects (e.g., ["Nausea", "Stomach upset", "Drowsiness"]).
  * "when_to_seek_help": 1 short plain sentence noting important serious warning signs to stop and seek medical care.
- Avoid heavy medical jargon (no terms like "cyclooxygenase inhibitor" or "CYP2C19").
- Be conservative and clinically accurate based ONLY on the verified generic name and active ingredients.
- Preserve the EXACT "key" string for each item in the response.`,
            input: JSON.stringify(requestList),
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: BATCH_INFO_SCHEMA,
            },
            generation_config: {
              thinking_level: 'low',
            },
            store: false,
          },
          { label: 'patient-info', perAttemptTimeoutMs: 8000 },
        );

        const timeoutPromise = new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), 9000),
        );
        const interaction = await Promise.race([aiPromise, timeoutPromise]);

        if (interaction?.output_text) {
          const cleanedJson = interaction.output_text
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
          const parsed = JSON.parse(cleanedJson) as {
            items?: Array<{
              key?: string;
              used_for?: string[];
              how_it_works?: string;
              common_side_effects?: string[];
              when_to_seek_help?: string;
            }>;
          };

          for (const item of parsed.items ?? []) {
            if (!item.key) continue;
            const usedFor = Array.isArray(item.used_for)
              ? item.used_for
                  .map((s) => (typeof s === 'string' ? s.trim() : ''))
                  .filter(Boolean)
                  .slice(0, 4)
              : [];
            const sideEffects = Array.isArray(item.common_side_effects)
              ? item.common_side_effects
                  .map((s) => (typeof s === 'string' ? s.trim() : ''))
                  .filter(Boolean)
                  .slice(0, 4)
              : [];
            const info: PatientMedicineInfo = {
              used_for: usedFor,
              how_it_works: item.how_it_works?.trim() || null,
              common_side_effects: sideEffects,
              when_to_seek_help: item.when_to_seek_help?.trim() || null,
            };
            if (usedFor.length > 0 || info.how_it_works) {
              infoCache.set(item.key, info);
            }
          }
        }
      } catch {
        // Non-fatal: report still returns cleanly without patient info enrichment
      }
    }
  }

  return medicines.map((med) => {
    if (med.confidence_level === 'RED' || !med.matched_brand_name) {
      return {
        ...med,
        used_for: [],
        how_it_works: null,
        common_side_effects: [],
        when_to_seek_help: null,
      };
    }

    const key = makeCacheKey(med);
    const info = infoCache.get(key);
    if (!info) return med;

    return {
      ...med,
      used_for: info.used_for,
      how_it_works: info.how_it_works,
      common_side_effects: info.common_side_effects,
      when_to_seek_help: info.when_to_seek_help,
    };
  });
}
