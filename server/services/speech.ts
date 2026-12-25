import { GoogleGenAI } from '@google/genai';
import { createInteractionWithFallback, FAST_FAIL_HTTP_OPTIONS } from './geminiRetry.ts';
import type { SafetyWarning, VerifiedMedicine } from '../../src/types.ts';
import { LANGUAGE_MAP, type SupportedLanguageCode } from '../../src/i18n/languages.ts';

export type SpeechLanguage = SupportedLanguageCode;
export type SpeechScope = 'full' | 'medicine' | 'warnings';

// Module-scope client for text simplification
let textAi: GoogleGenAI | null = null;
// Module-scope client for Gemini TTS (must use v1beta)
let audioAi: GoogleGenAI | null = null;

function getTextClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!textAi) {
    textAi = new GoogleGenAI({
      apiKey,
      httpOptions: FAST_FAIL_HTTP_OPTIONS,
    });
  }
  return textAi;
}

function getAudioClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!audioAi) {
    audioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return audioAi;
}

function getLanguageSpeechMeta(code: SpeechLanguage) {
  const lang = LANGUAGE_MAP[code];
  if (code === 'en') {
    return {
      label: lang.name,
      bcp47: lang.bcp47,
      scriptInstruction: 'Write in warm, simple, everyday English suitable for an older adult.',
      styleNote:
        'Warm, calm, patient, and very clear voice speaking slowly to an elderly listener. Pause briefly between each medicine and before any warning.',
    };
  }
  return {
    label: lang.name,
    bcp47: lang.bcp47,
    scriptInstruction: `Write in warm, simple, natural ${lang.name} (${lang.nativeName}, ${lang.scriptName} script) that an elderly ${lang.name} speaker can easily understand. Keep medicine brand names clear and recognizable.`,
    styleNote: `Warm, gentle, respectful, and very clear ${lang.name} voice speaking slowly to an older adult. Pause gently between each medicine and before warnings.`,
  };
}

function expandFrequencyAbbreviations(freq: string): string {
  if (!freq || freq.toLowerCase() === 'not specified') {
    return 'timing is not written, so please ask your pharmacist';
  }
  return freq
    .replace(/\bTDS\b/gi, 'three times a day')
    .replace(/\bTID\b/gi, 'three times a day')
    .replace(/\bBD\b/gi, 'twice a day')
    .replace(/\bBID\b/gi, 'twice a day')
    .replace(/\bOD\b/gi, 'once a day')
    .replace(/\bQID\b/gi, 'four times a day')
    .replace(/\bHS\b/gi, 'at bedtime')
    .replace(/\bSOS\b/gi, 'only when needed')
    .replace(/\bPRN\b/gi, 'only when needed')
    .replace(/\bAC\b/gi, 'before food')
    .replace(/\bPC\b/gi, 'after food')
    .replace(/\bx\s*(\d+)\s*d(?:ays?)?\b/gi, 'for $1 days')
    .replace(/\btab\.?\b/gi, 'tablet')
    .replace(/\bcap\.?\b/gi, 'capsule')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildPlainEnglishScript(params: {
  scope: SpeechScope;
  medicines: VerifiedMedicine[];
  warnings: SafetyWarning[];
  doctorNotes: string;
  medicineIndex?: number;
}): string {
  if (params.scope === 'medicine') {
    const idx = params.medicineIndex ?? 0;
    const med = params.medicines[idx];
    if (!med) return 'No medicine selected.';

    const name = med.matched_brand_name ?? med.brand_name_raw;
    const freqText = expandFrequencyAbbreviations(med.frequency);
    const dosageText =
      med.dosage && med.dosage.toLowerCase() !== 'not specified'
        ? `Dose: ${med.dosage}.`
        : 'The dose is not written clearly, so please confirm with your pharmacist.';

    if (med.confidence_level === 'RED') {
      return `Medicine number ${idx + 1}. The name written looks like ${med.brand_name_raw}, but we could not verify it safely. Please do not guess. Ask your doctor or pharmacist to confirm this medicine before taking it.`;
    }

    const activeList =
      med.active_ingredients.length > 0
        ? `It contains ${med.active_ingredients.join(' and ')}.`
        : '';

    const caution =
      med.confidence_level === 'YELLOW'
        ? 'Please double-check this medicine name with your pharmacist, as the handwriting match was only partial.'
        : '';

    return `Medicine number ${idx + 1}: ${name}. ${activeList} ${dosageText} Take it ${freqText}. ${caution}`.trim();
  }

  if (params.scope === 'warnings') {
    if (params.warnings.length === 0) {
      return 'Good news. No duplicate ingredients or known medicine interactions were flagged on this prescription. Still, please check with your pharmacist before starting your medicines.';
    }
    const parts = [
      `Attention. There ${params.warnings.length === 1 ? 'is 1 important safety warning' : `are ${params.warnings.length} important safety warnings`} to check with your doctor or pharmacist.`,
    ];
    params.warnings.forEach((w, idx) => {
      parts.push(
        `Warning ${idx + 1}. ${w.title}. ${w.involved_medicines.join(' and ')}. ${w.recommendation}`,
      );
    });
    return parts.join(' ');
  }

  // Full prescription guide
  const lines: string[] = [];
  if (params.medicines.length === 0) {
    lines.push('No medicines were found on this prescription.');
  } else {
    lines.push(
      `Here is a simple spoken guide to your ${params.medicines.length} ${params.medicines.length === 1 ? 'medicine' : 'medicines'}.`,
    );

    if (params.warnings.length > 0) {
      lines.push(
        `First, an important safety note. We found ${params.warnings.length} ${params.warnings.length === 1 ? 'warning' : 'warnings'} you should check with your doctor or pharmacist before taking these together.`,
      );
      params.warnings.forEach((w, i) => {
        lines.push(`Warning ${i + 1}: ${w.title}. ${w.recommendation}`);
      });
    }

    params.medicines.forEach((med, i) => {
      const name = med.matched_brand_name ?? med.brand_name_raw;
      const freq = expandFrequencyAbbreviations(med.frequency);
      if (med.confidence_level === 'RED') {
        lines.push(
          `Medicine ${i + 1} could not be verified safely. It looks like ${med.brand_name_raw}. Please ask your pharmacist before taking it.`,
        );
      } else {
        const confirmLine =
          med.confidence_level === 'YELLOW' ? 'Please confirm the exact name with your pharmacist.' : '';
        const ingLine =
          med.active_ingredients.length > 0 ? `Contains ${med.active_ingredients.join(' and ')}.` : '';
        const doseLine =
          med.dosage && med.dosage.toLowerCase() !== 'not specified' ? `${med.dosage}, ` : '';
        lines.push(`Medicine ${i + 1}: ${name}. ${ingLine} ${doseLine}${freq}. ${confirmLine}`.trim());
      }
    });
  }

  if (params.doctorNotes.trim()) {
    lines.push(`Doctor's note: ${params.doctorNotes.trim()}.`);
  }

  lines.push(
    'Please always confirm your medicines and doses with your pharmacist or doctor before taking them.',
  );

  return lines.join(' ');
}

export async function generateAccessibleScript(params: {
  language: SpeechLanguage;
  scope: SpeechScope;
  medicines: VerifiedMedicine[];
  warnings: SafetyWarning[];
  doctorNotes: string;
  medicineIndex?: number;
}): Promise<string> {
  const baseEnglish = buildPlainEnglishScript(params);

  // For English, our deterministic plain-language script is already warm, accurate, and zero-hallucination.
  if (params.language === 'en') {
    return baseEnglish;
  }

  const langCfg = getLanguageSpeechMeta(params.language);
  const ai = getTextClient();

  const interaction = await createInteractionWithFallback(
    ai,
    {
      system_instruction: `You translate medical verification scripts for elderly patients into clear, warm spoken language.
Rules:
- ${langCfg.scriptInstruction}
- Translate strictly what is in the source text. Do NOT add new diagnoses, dosages, or medical claims.
- Keep brand names (like Dolo 650, Combiflam, Warf 5, Augmentin 625 Duo) clear and easy to pronounce.
- Expand numbers and times naturally for speech (no markdown, no bullet points, no symbols like *, -, /).
- Output ONLY the final spoken paragraph ready to be read aloud.`,
      input: baseEnglish,
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    },
    { label: 'speech-script', perAttemptTimeoutMs: 20000 },
  );

  const translated = interaction.output_text?.trim();
  if (!translated) {
    throw new Error(`Could not prepare the ${langCfg.label} spoken guide.`);
  }
  return translated;
}

export async function synthesizeElderFriendlyAudio(params: {
  language: SpeechLanguage;
  scope: SpeechScope;
  medicines: VerifiedMedicine[];
  warnings: SafetyWarning[];
  doctorNotes: string;
  medicineIndex?: number;
  voice?: 'Kore' | 'Charon' | 'Zephyr';
}): Promise<{
  audioBase64: string;
  mimeType: string;
  script: string;
  language: SpeechLanguage;
}> {
  const script = await generateAccessibleScript(params);
  const langCfg = getLanguageSpeechMeta(params.language);
  const ttsClient = getAudioClient();
  const chosenVoice = params.voice ?? 'Kore';

  // Cap script length defensively for reliable TTS latency
  const safeScript = script.slice(0, 2600);

  const interaction = await ttsClient.interactions.create({
    model: 'gemini-3.8-flash-lite-tts',
    input: [
      {
        type: 'text',
        text: safeScript,
        annotations: [
          {
            type: 'speech_metadata',
            style: langCfg.styleNote,
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: langCfg.bcp47,
          voice: chosenVoice,
        },
      ],
    },
    store: false,
  });

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Voice synthesis did not return audio data. Please try again.');
  }

  return {
    audioBase64: audio.data,
    mimeType: audio.mime_type || 'audio/wav',
    script: safeScript,
    language: params.language,
  };
}
