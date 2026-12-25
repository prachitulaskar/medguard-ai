import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import type {
  AnalysisSummary,
  CatalogSearchResponse,
  CatalogStatsResponse,
  ConfidenceLevel,
  DataQualityReport,
  DataSourceKey,
  ExtractedMedicine,
  InteractionEvidenceLevel,
  MatchTraceCandidate,
  MatchTraceInfo,
  MedicineCatalogItem,
  MedicineUserStatus,
  MedicineVerificationChecks,
  PrescriptionAnalysisResponse,
  SafetyWarning,
  UncertainFieldName,
  VerificationSource,
  VerifiedMedicine,
} from '../../src/types.ts';
import { INITIAL_MEDICINE_CATALOG } from '../data/indiaMedicines.ts';
import {
  compareDosageForms,
  compareStrengths,
  extractNormalizedStrengths,
  extractReleaseSuffixes,
  findExtraComboSuffixes,
  formatComboSuffixWarning,
  normalizeBrandQuery,
  normalizeVitaminDStrength,
  splitAlternativeBrands,
  stripDosageUnits,
  tokenSetRatio,
  wRatio,
} from './fuzzyMatch.ts';
import { lookupMedicineViaAiFallback } from './aiMedicineFallback.ts';
import { getDrugDbProduct, searchDrugDb } from './drugDb.ts';
import { enrichMedicinesWithPatientInfo } from './patientInfo.ts';

interface InteractionRule {
  pair: [string, string];
  severity: 'HIGH' | 'MODERATE';
  title: string;
  description: string;
  recommendation: string;
  evidence_level: InteractionEvidenceLevel;
  source_reference: string;
}

const KNOWN_INTERACTION_RULES: InteractionRule[] = [
  {
    pair: ['aspirin', 'ibuprofen'],
    severity: 'HIGH',
    title: 'NSAID + Aspirin interaction',
    description:
      'Ibuprofen can competitively block aspirin from binding to platelets, reducing cardioprotection, and together both medicines significantly increase gastrointestinal bleeding risk.',
    recommendation: 'Confirm timing or an alternative pain reliever with the prescribing doctor or pharmacist.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'US FDA Drug Safety Information (Ibuprofen/Aspirin); BNF',
  },
  {
    pair: ['aspirin', 'diclofenac'],
    severity: 'HIGH',
    title: 'NSAID + Aspirin GI bleeding risk',
    description:
      'Combining diclofenac and aspirin increases the risk of stomach ulcers, gastrointestinal bleeding, and kidney strain.',
    recommendation: 'Avoid taking both concurrently unless explicitly directed with gastric protection.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Prescribing Information (Diclofenac); BNF',
  },
  {
    pair: ['ibuprofen', 'diclofenac'],
    severity: 'HIGH',
    title: 'Dual NSAID combination',
    description:
      'Taking ibuprofen and diclofenac together multiplies the risk of stomach bleeding, renal injury, and blood pressure elevation without extra pain relief.',
    recommendation: 'Do not combine two NSAIDs. Verify with your physician which single medicine to continue.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA NSAID Class Labeling; BNF',
  },
  {
    pair: ['aceclofenac', 'ibuprofen'],
    severity: 'HIGH',
    title: 'Dual NSAID combination',
    description:
      'Combining aceclofenac with ibuprofen increases gastrointestinal ulceration, bleeding, and acute kidney risk.',
    recommendation: 'Ask your pharmacist or doctor to confirm whether only one NSAID should be taken.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'BNF / EMA NSAID Class Warnings',
  },
  {
    pair: ['aceclofenac', 'aspirin'],
    severity: 'HIGH',
    title: 'NSAID + Aspirin interaction',
    description:
      'Aceclofenac and aspirin together elevate gastrointestinal bleeding risk and can impair aspirin platelet inhibition.',
    recommendation: 'Consult the prescriber before co-administration.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'BNF / EMA NSAID Class Warnings',
  },
  {
    pair: ['mefenamic acid', 'ibuprofen'],
    severity: 'HIGH',
    title: 'Dual NSAID combination',
    description:
      'Mefenamic acid and ibuprofen are both NSAIDs; combining them increases GI irritation, ulceration, and renal toxicity.',
    recommendation: 'Confirm with a doctor or pharmacist before taking together.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA NSAID Class Labeling; BNF',
  },
  {
    pair: ['paracetamol', 'warfarin'],
    severity: 'HIGH',
    title: 'Paracetamol + Warfarin INR elevation risk',
    description:
      'Regular or high-dose paracetamol (especially ≥2 g/day over several days) can potentiate warfarin and raise INR, increasing the risk of bleeding.',
    recommendation: 'Monitor INR closely and consult the prescribing clinician before prolonged paracetamol use.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Warfarin Prescribing Information; BNF',
  },
  {
    pair: ['aspirin', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Aspirin + Warfarin)',
    description:
      'Combining antiplatelet aspirin with anticoagulant warfarin sharply increases the risk of severe internal or gastrointestinal bleeding.',
    recommendation: 'Seek immediate pharmacist or cardiologist verification before taking both together.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Warfarin Boxed/Label Warnings; BNF',
  },
  {
    pair: ['ibuprofen', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Ibuprofen + Warfarin)',
    description:
      'Ibuprofen irritates the stomach lining and inhibits platelet function, compounding warfarin bleeding risk.',
    recommendation: 'Avoid OTC ibuprofen while on warfarin unless cleared by your physician.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Warfarin Prescribing Information; BNF',
  },
  {
    pair: ['diclofenac', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Diclofenac + Warfarin)',
    description:
      'Diclofenac combined with warfarin markedly elevates the risk of serious gastrointestinal hemorrhage.',
    recommendation: 'Consult the prescriber immediately for a safer analgesic option.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Warfarin Prescribing Information; BNF',
  },
  {
    pair: ['clopidogrel', 'omeprazole'],
    severity: 'HIGH',
    title: 'Reduced Clopidogrel activation',
    description:
      'Omeprazole inhibits CYP2C19, which converts clopidogrel to its active form, potentially reducing heart-attack and stent protection.',
    recommendation: 'Doctors often switch omeprazole to pantoprazole when clopidogrel is required—confirm with your cardiologist.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Clopidogrel Prescribing Information (CYP2C19)',
  },
  {
    pair: ['clopidogrel', 'esomeprazole'],
    severity: 'HIGH',
    title: 'Reduced Clopidogrel activation',
    description:
      'Esomeprazole inhibits CYP2C19 and can weaken the antiplatelet effect of clopidogrel.',
    recommendation: 'Ask your prescriber whether pantoprazole is a safer stomach-protection alternative.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Clopidogrel Prescribing Information (CYP2C19)',
  },
  {
    pair: ['clopidogrel', 'warfarin'],
    severity: 'HIGH',
    title: 'Elevated bleeding risk (Anticoagulant + Antiplatelet)',
    description:
      'Co-prescribing clopidogrel and warfarin significantly elevates bleeding risk and requires strict physician oversight.',
    recommendation: 'Verify duration and target INR monitoring plan with your doctor.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Warfarin & Clopidogrel Prescribing Information',
  },
  {
    pair: ['atorvastatin', 'azithromycin'],
    severity: 'MODERATE',
    title: 'Statin + Macrolide interaction risk',
    description:
      'Macrolide antibiotics can modestly raise statin exposure in some patients, increasing risk of muscle aches or weakness.',
    recommendation: 'Report any unexplained muscle pain or dark urine to your doctor during antibiotic therapy.',
    evidence_level: 'RESEARCH_ASSOCIATION',
    source_reference: 'Observational / Case Reports (weaker than clarithromycin/erythromycin)',
  },
  {
    pair: ['tramadol', 'alprazolam'],
    severity: 'HIGH',
    title: 'CNS & respiratory depression risk',
    description:
      'Combining an opioid analgesic (tramadol) with a benzodiazepine (alprazolam) can cause excessive sedation, slowed breathing, or dizziness.',
    recommendation: 'Do not drive or operate machinery; verify exact dose and necessity with your doctor.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Boxed Warning (Opioids + Benzodiazepines)',
  },
  {
    pair: ['tramadol', 'clonazepam'],
    severity: 'HIGH',
    title: 'CNS & respiratory depression risk',
    description:
      'Opioid and benzodiazepine co-therapy increases sedation and respiratory suppression risk.',
    recommendation: 'Confirm directly with the prescribing physician and monitor carefully.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Boxed Warning (Opioids + Benzodiazepines)',
  },
  {
    pair: ['ciprofloxacin', 'aluminium hydroxide'],
    severity: 'MODERATE',
    title: 'Reduced antibiotic absorption',
    description:
      'Antacids containing aluminium or magnesium bind ciprofloxacin in the gut, sharply lowering antibiotic effectiveness.',
    recommendation: 'Space ciprofloxacin at least 2 hours before or 6 hours after taking antacids.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Ciprofloxacin Prescribing Information; BNF',
  },
  {
    pair: ['ciprofloxacin', 'magnesium hydroxide'],
    severity: 'MODERATE',
    title: 'Reduced antibiotic absorption',
    description:
      'Magnesium-containing antacids chelate fluoroquinolones and reduce absorption.',
    recommendation: 'Separate dosing by at least 2 hours before or 6 hours after the antacid.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Ciprofloxacin Prescribing Information; BNF',
  },
  {
    pair: ['levothyroxine', 'calcium'],
    severity: 'MODERATE',
    title: 'Reduced thyroid hormone absorption',
    description:
      'Calcium supplements bind levothyroxine in the digestive tract and reduce thyroid medication absorption.',
    recommendation: 'Take levothyroxine on an empty stomach and separate calcium supplements by at least 4 hours.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Levothyroxine Prescribing Information; BNF',
  },
  {
    pair: ['levothyroxine', 'iron'],
    severity: 'MODERATE',
    title: 'Reduced thyroid hormone absorption',
    description:
      'Iron supplements reduce gastrointestinal absorption of levothyroxine.',
    recommendation: 'Separate levothyroxine and iron dosing by at least 4 hours.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Levothyroxine Prescribing Information; BNF',
  },
  {
    pair: ['nimesulide', 'paracetamol'],
    severity: 'MODERATE',
    title: 'Combined hepatic stress risk',
    description:
      'Both nimesulide and high-dose paracetamol are metabolized by the liver; avoid adding extra OTC paracetamol products.',
    recommendation: 'Track total daily paracetamol carefully and stay within prescribed limits.',
    evidence_level: 'MODERATE_CLINICAL',
    source_reference: 'EMA Nimesulide Safety Review / Hepatotoxicity Guidance',
  },
  {
    pair: ['sildenafil', 'nitroglycerin'],
    severity: 'HIGH',
    title: 'Severe blood pressure drop risk',
    description:
      'Combining PDE5 inhibitors (sildenafil) with nitrates (nitroglycerin) can trigger a dangerous, sudden drop in blood pressure.',
    recommendation: 'Strictly avoid taking together; confirm immediately with a doctor or emergency care if co-prescribed.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Sildenafil Contraindication Label; BNF',
  },
  {
    pair: ['fluconazole', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Fluconazole + Warfarin)',
    description:
      'Fluconazole strongly inhibits CYP2C9 metabolism of warfarin, substantially raising INR and bleeding risk.',
    recommendation: 'Monitor INR closely and consult the prescribing clinician before combining.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Fluconazole & Warfarin Prescribing Information',
  },
  {
    pair: ['metronidazole', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Metronidazole + Warfarin)',
    description:
      'Metronidazole slows warfarin clearance and can significantly elevate INR and bleeding risk.',
    recommendation: 'Check INR and verify dose adjustment with the prescribing doctor.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Metronidazole & Warfarin Prescribing Information',
  },
  {
    pair: ['amiodarone', 'warfarin'],
    severity: 'HIGH',
    title: 'Major bleeding risk (Amiodarone + Warfarin)',
    description:
      'Amiodarone markedly increases warfarin effect and may require a major warfarin dose reduction with close INR monitoring.',
    recommendation: 'Confirm warfarin dose and INR monitoring schedule with your cardiologist.',
    evidence_level: 'ESTABLISHED_CLINICAL',
    source_reference: 'FDA Amiodarone Prescribing Information; BNF',
  },
];

// Therapeutic classes where distinct molecules can still duplicate mechanism
const DUPLICATE_CLASS_CHECKS: Array<{ classMatch: string; label: string; recommendation: string }> = [
  {
    classMatch: 'proton pump inhibitor',
    label: 'Multiple acid-reducing PPIs',
    recommendation: 'Taking two different proton pump inhibitors (e.g., pantoprazole + omeprazole) is usually redundant—confirm with your doctor.',
  },
  {
    classMatch: 'nsaid',
    label: 'Multiple NSAID pain relievers',
    recommendation: 'Verify with your pharmacist whether both anti-inflammatory medicines are meant to be taken together.',
  },
];

// Normalized ingredient aliases so spelling variations unify cleanly
const INGREDIENT_ALIASES: Record<string, string> = {
  acetaminophen: 'paracetamol',
  amoxycillin: 'amoxicillin',
  clavulanate: 'clavulanic acid',
  'potassium clavulanate': 'clavulanic acid',
  'levocetirizine dihydrochloride': 'levocetirizine',
  'pantoprazole sodium': 'pantoprazole',
  'diclofenac sodium': 'diclofenac',
  'diclofenac potassium': 'diclofenac',
  'aspirin / acetylsalicylic acid': 'aspirin',
  'acetylsalicylic acid': 'aspirin',
  'vitamin d3': 'cholecalciferol',
  'vitamin c': 'ascorbic acid',
  'sodium warfarin': 'warfarin',
  'warfarin sodium': 'warfarin',
  'clopidogrel bisulfate': 'clopidogrel',
  'atorvastatin calcium': 'atorvastatin',
  'omeprazole magnesium': 'omeprazole',
  'amoxicillin trihydrate': 'amoxicillin',
  'naproxen sodium': 'naproxen',
  'ibuprofen lysine': 'ibuprofen',
};

const SALT_SUFFIX_REGEX =
  /\s+(sodium|potassium|calcium|magnesium|hydrochloride|hcl|dihydrochloride|besylate|tartrate|succinate|mesylate|maleate|fumarate|bisulfate|sulfate|phosphate|citrate|acetate|trihydrate|dihydrate|monohydrate|anhydrous|lysine)$/i;

function canonicalizeIngredient(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (INGREDIENT_ALIASES[cleaned]) return INGREDIENT_ALIASES[cleaned];
  const desalted = cleaned.replace(SALT_SUFFIX_REGEX, '').trim();
  return INGREDIENT_ALIASES[desalted] ?? desalted;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PPI_INGREDIENTS = new Set([
  'pantoprazole',
  'omeprazole',
  'esomeprazole',
  'rabeprazole',
  'lansoprazole',
  'dexlansoprazole',
]);

const NSAID_INGREDIENTS = new Set([
  'ibuprofen',
  'diclofenac',
  'aceclofenac',
  'naproxen',
  'mefenamic acid',
  'ketorolac',
  'piroxicam',
  'meloxicam',
  'celecoxib',
  'etoricoxib',
  'indomethacin',
  'nimesulide',
]);

function inferDosageForm(name: string, packLabel: string): { form: string; wasFallback: boolean } {
  const combined = `${name} ${packLabel}`.toLowerCase();
  if (combined.includes('tablet')) return { form: 'Tablet', wasFallback: false };
  if (combined.includes('capsule')) return { form: 'Capsule', wasFallback: false };
  if (combined.includes('syrup')) return { form: 'Syrup', wasFallback: false };
  if (combined.includes('suspension')) return { form: 'Suspension', wasFallback: false };
  if (combined.includes('injection') || combined.includes('vial') || combined.includes('ampoule')) return { form: 'Injection', wasFallback: false };
  if (combined.includes('drop')) return { form: 'Drops', wasFallback: false };
  if (combined.includes('ointment')) return { form: 'Ointment', wasFallback: false };
  if (combined.includes('cream')) return { form: 'Cream', wasFallback: false };
  if (combined.includes('gel')) return { form: 'Gel', wasFallback: false };
  if (combined.includes('inhaler') || combined.includes('rotacap') || combined.includes('respule')) return { form: 'Inhaler', wasFallback: false };
  if (combined.includes('spray')) return { form: 'Spray', wasFallback: false };
  if (combined.includes('lotion')) return { form: 'Lotion', wasFallback: false };
  if (combined.includes('sachet') || combined.includes('powder')) return { form: 'Powder / Sachet', wasFallback: false };
  if (combined.includes('solution') || combined.includes('liquid')) return { form: 'Solution', wasFallback: false };
  if (combined.includes('infusion')) return { form: 'Infusion', wasFallback: false };
  return { form: 'Tablet', wasFallback: true };
}

function parseCsvLineFast(line: string): string[] {
  if (!line.includes('"')) {
    return line.split(',');
  }
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

const CUSTOM_IMPORTS_FILE = path.resolve(__dirname, '../data/custom_imports.json');

interface PersistedCustomRecord {
  brand_name: string;
  generic_name: string;
  active_ingredients: string;
  dosage_form: string;
  pack_size: string;
  manufacturer: string;
  therapeutic_class: string;
  strength?: string;
  is_discontinued?: boolean;
  source_name: string;
  last_updated: string;
}

class MedicineCatalogEngine {
  private items: MedicineCatalogItem[] = [];
  private exactMap = new Map<string, MedicineCatalogItem>();
  private normalizedExactMap = new Map<string, MedicineCatalogItem>();
  private singleIngredientMap = new Map<string, MedicineCatalogItem[]>();
  private prefixMap = new Map<string, number[]>();
  private nextId = 1;
  private customImportedCount = 0;
  private bundledLoadedCount = 0;
  private medicineNutriLoadedCount = 0;
  private seedLoadedCount = 0;
  private duplicateRowsSkippedOnLoad = 0;
  private duplicateCompositionConflicts = 0;
  private duplicateDiscontinuedConflicts = 0;
  private fallbackDosageFormCount = 0;
  private sourceLastUpdated = new Map<string, string>();

  constructor() {
    this.seed(INITIAL_MEDICINE_CATALOG);
    this.loadBundledIndianDataset();
    this.loadMedicineNutriExpansion();
    this.loadPersistedCustomImports();
  }

  private resolveDataPath(filename: string): string | undefined {
    const candidates = [
      path.resolve(__dirname, '../data', filename),
      path.resolve(process.cwd(), 'server/data', filename),
    ];
    return candidates.find((p) => fs.existsSync(p));
  }

  private getFileIsoDate(filePath: string): string {
    try {
      return fs.statSync(filePath).mtime.toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  private seed(records: MedicineCatalogItem[]) {
    this.items = [];
    this.exactMap.clear();
    this.normalizedExactMap.clear();
    this.singleIngredientMap.clear();
    this.prefixMap.clear();
    this.nextId = 1;
    this.bundledLoadedCount = 0;
    this.medicineNutriLoadedCount = 0;
    this.customImportedCount = 0;
    this.duplicateRowsSkippedOnLoad = 0;
    this.duplicateCompositionConflicts = 0;
    this.duplicateDiscontinuedConflicts = 0;
    this.fallbackDosageFormCount = 0;
    const seedDate = new Date().toISOString().slice(0, 10);
    this.sourceLastUpdated.set('MedGuard Curated Seed Catalog', seedDate);
    for (const r of records) {
      const strengths = extractNormalizedStrengths(`${r.brand_name} ${r.generic_name}`);
      this.indexItem({
        ...r,
        id: this.nextId++,
        strength: r.strength || (strengths.length > 0 ? strengths.map((s) => s.display).join(' / ') : undefined),
        is_discontinued: r.is_discontinued ?? false,
        source_name: r.source_name || 'MedGuard Curated Seed Catalog',
        last_updated: r.last_updated || seedDate,
      });
    }
    this.seedLoadedCount = this.items.length;
  }

  /**
   * Loads all 253,973 Indian medicines from bundled server/data/indian_medicine_data.csv.gz
   * (Source: github.com/junioralive/Indian-Medicine-Dataset)
   */
  private loadBundledIndianDataset() {
    const gzPath = this.resolveDataPath('indian_medicine_data.csv.gz');
    if (!gzPath) {
      console.warn('Bundled Indian Medicine Dataset not found; using seeded catalog only.');
      return;
    }

    const fileDate = this.getFileIsoDate(gzPath);
    const sourceName = 'Indian Medicine Dataset (junioralive)';
    this.sourceLastUpdated.set(sourceName, fileDate);
    const started = Date.now();
    try {
      const text = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
      const lines = text.split(/\r?\n/);
      let loaded = 0;

      const rawSeen = new Map<string, { compKey: string; disc: boolean }>();

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const cols = parseCsvLineFast(line);
        const brandName = (cols[1] ?? '').trim();
        if (!brandName) continue;
        const brandLower = brandName.toLowerCase();
        const isDiscontinued = (cols[3] ?? '').trim().toUpperCase() === 'TRUE';
        const comp1 = (cols[7] ?? '').trim();
        const comp2 = (cols[8] ?? '').trim();
        const compKey = `${comp1}|${comp2}`.toLowerCase();

        const prevRaw = rawSeen.get(brandLower);
        if (prevRaw) {
          this.duplicateRowsSkippedOnLoad++;
          if (prevRaw.compKey !== compKey) this.duplicateCompositionConflicts++;
          if (prevRaw.disc !== isDiscontinued) this.duplicateDiscontinuedConflicts++;
          continue;
        }
        rawSeen.set(brandLower, { compKey, disc: isDiscontinued });

        if (this.exactMap.has(brandLower)) {
          this.duplicateRowsSkippedOnLoad++;
          continue;
        }

        const manufacturer = (cols[4] ?? '').trim();
        const rawType = (cols[5] ?? '').trim();
        const packLabel = (cols[6] ?? '').trim();

        const compParts = [comp1, comp2].filter(Boolean);
        const genericName = compParts.join(' + ') || 'Composition not listed';

        const cleanedIngredients: string[] = [];
        for (let c = 0; c < compParts.length; c++) {
          const pieces = compParts[c].split(/[+|/]/);
          for (let p = 0; p < pieces.length; p++) {
            const stripped = stripDosageUnits(pieces[p]);
            if (stripped.length >= 2) {
              const canon = canonicalizeIngredient(stripped);
              if (canon.length >= 2 && !cleanedIngredients.includes(canon)) {
                cleanedIngredients.push(canon);
              }
            }
          }
        }

        const formResult = inferDosageForm(brandName, packLabel);
        if (formResult.wasFallback) this.fallbackDosageFormCount++;

        const strengths = extractNormalizedStrengths(`${genericName} ${brandName}`);
        const baseClass = rawType
          ? rawType.charAt(0).toUpperCase() + rawType.slice(1)
          : 'Allopathy';
        const therapeuticClass = isDiscontinued ? `${baseClass} (Discontinued)` : baseClass;

        this.indexItem(
          {
            id: this.nextId++,
            brand_name: brandName,
            brand_name_lower: brandLower,
            generic_name: genericName,
            active_ingredients: cleanedIngredients.join('|') || 'unspecified',
            dosage_form: formResult.form,
            pack_size: packLabel || 'Standard pack',
            manufacturer,
            therapeutic_class: therapeuticClass,
            strength: strengths.length > 0 ? strengths.map((s) => s.display).join(' / ') : undefined,
            is_discontinued: isDiscontinued,
            source_name: sourceName,
            last_updated: fileDate,
          },
          /* compactPrefix */ true,
        );
        loaded++;
      }

      this.bundledLoadedCount = loaded;
      console.log(
        `Loaded ${loaded.toLocaleString()} medicines from ${sourceName} (skipped ${this.duplicateRowsSkippedOnLoad.toLocaleString()} exact duplicates) in ${Date.now() - started}ms`,
      );
    } catch (err) {
      console.error('Failed to load bundled Indian Medicine Dataset:', err);
    }
  }

  /**
   * Loads non-duplicate supplemental Indian brands from server/data/medicinenutri_extra.csv.gz
   * (Source: medicinenutri.com/data/medicinenutri-brand-compositions.csv)
   */
  private loadMedicineNutriExpansion() {
    const gzPath = this.resolveDataPath('medicinenutri_extra.csv.gz');
    if (!gzPath) return;

    const fileDate = this.getFileIsoDate(gzPath);
    const sourceName = 'MedicineNutri Brand Compositions India';
    this.sourceLastUpdated.set(sourceName, fileDate);

    try {
      const text = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
      const lines = text.split(/\r?\n/);
      let loaded = 0;

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const cols = parseCsvLineFast(line);
        // brand_name,dosage_form,manufacturer,composition,source_url,source_name
        const brandName = (cols[0] ?? '').trim();
        if (!brandName) continue;
        const brandLower = brandName.toLowerCase();
        if (this.exactMap.has(brandLower)) {
          this.duplicateRowsSkippedOnLoad++;
          continue;
        }

        const rawForm = (cols[1] ?? '').trim();
        const manufacturer = (cols[2] ?? '').trim();
        const composition = (cols[3] ?? '').trim();
        const sourceUrl = (cols[4] ?? '').trim();

        const cleanedIngredients = composition
          .split(/[+|/]|\band\b/i)
          .map((ing) => canonicalizeIngredient(stripDosageUnits(ing)))
          .filter((ing) => ing.length >= 2);
        const uniqueIngredients = Array.from(new Set(cleanedIngredients));
        const strengths = extractNormalizedStrengths(`${composition} ${brandName}`);

        this.indexItem(
          {
            id: this.nextId++,
            brand_name: brandName,
            brand_name_lower: brandLower,
            generic_name: composition || 'Composition not listed',
            active_ingredients: uniqueIngredients.join('|') || 'unspecified',
            dosage_form: rawForm || inferDosageForm(brandName, '').form,
            pack_size: 'Standard pack',
            manufacturer,
            therapeutic_class: 'Allopathy',
            strength: strengths.length > 0 ? strengths.map((s) => s.display).join(' / ') : undefined,
            is_discontinued: false,
            source_name: sourceName,
            source_url: sourceUrl || undefined,
            last_updated: fileDate,
          },
          /* compactPrefix */ false,
        );
        loaded++;
      }

      this.medicineNutriLoadedCount = loaded;
      console.log(`Loaded ${loaded.toLocaleString()} non-duplicate medicines from ${sourceName}`);
    } catch (err) {
      console.error('Failed to load MedicineNutri supplemental dataset:', err);
    }
  }

  private loadPersistedCustomImports() {
    const filePath = this.resolveDataPath('custom_imports.json');
    if (!filePath) return;

    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const rows = JSON.parse(raw) as PersistedCustomRecord[];
      if (!Array.isArray(rows)) return;
      let loaded = 0;
      for (const r of rows) {
        const brandName = (r.brand_name ?? '').trim();
        if (!brandName || this.exactMap.has(brandName.toLowerCase())) continue;
        const sourceName = r.source_name || 'Custom CSV Import';
        if (r.last_updated) {
          this.sourceLastUpdated.set(sourceName, r.last_updated);
        }
        this.indexItem(
          {
            id: this.nextId++,
            brand_name: brandName,
            brand_name_lower: brandName.toLowerCase(),
            generic_name: r.generic_name || 'Composition not listed',
            active_ingredients: r.active_ingredients || 'unspecified',
            dosage_form: r.dosage_form || 'Tablet',
            pack_size: r.pack_size || 'Standard pack',
            manufacturer: r.manufacturer || '',
            therapeutic_class: r.therapeutic_class || 'Imported Catalog Entry',
            strength: r.strength,
            is_discontinued: r.is_discontinued ?? false,
            source_name: sourceName,
            last_updated: r.last_updated,
          },
          /* compactPrefix */ false,
        );
        loaded++;
      }
      this.customImportedCount = loaded;
      if (loaded > 0) {
        console.log(`Restored ${loaded.toLocaleString()} persisted custom imported medicines.`);
      }
    } catch (err) {
      console.warn('Could not load persisted custom imports:', err);
    }
  }

  private savePersistedCustomImportRows(newRows: PersistedCustomRecord[]) {
    if (newRows.length === 0) return;
    try {
      const dir = path.dirname(CUSTOM_IMPORTS_FILE);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      let existing: PersistedCustomRecord[] = [];
      if (fs.existsSync(CUSTOM_IMPORTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(CUSTOM_IMPORTS_FILE, 'utf8'));
        if (Array.isArray(parsed)) existing = parsed;
      }
      const merged = [...existing, ...newRows];
      fs.writeFileSync(CUSTOM_IMPORTS_FILE, JSON.stringify(merged), 'utf8');
    } catch (err) {
      console.warn('Failed to persist custom CSV import to disk:', err);
    }
  }

  private indexItem(item: MedicineCatalogItem, compactPrefix = false) {
    const key = item.brand_name_lower;
    if (this.exactMap.has(key)) return;
    const idx = this.items.length;
    this.items.push(item);
    this.exactMap.set(key, item);

    const normBrand = normalizeBrandQuery(item.brand_name);
    if (normBrand && !this.normalizedExactMap.has(normBrand)) {
      this.normalizedExactMap.set(normBrand, item);
    }

    // Index single-ingredient medicines (cap bucket at 12 representatives to save memory)
    const ingStr = item.active_ingredients;
    if (ingStr && !ingStr.includes('|')) {
      const ing = canonicalizeIngredient(ingStr);
      if (ing && ing !== 'unspecified') {
        let bucket = this.singleIngredientMap.get(ing);
        if (!bucket) {
          bucket = [item];
          this.singleIngredientMap.set(ing, bucket);
        } else if (bucket.length < 12) {
          bucket.push(item);
        }
      }
    }

    // Prefix buckets (never cap custom/expansion records so new imports stay searchable!)
    const alphaNum = normBrand.replace(/[^a-z0-9]/g, '');
    const p3 = alphaNum.slice(0, 3);
    const p2 = alphaNum.slice(0, 2);
    if (p3.length === 3) {
      let bucket = this.prefixMap.get(p3);
      if (!bucket) {
        bucket = [idx];
        this.prefixMap.set(p3, bucket);
      } else if (!compactPrefix || bucket.length < 400) {
        bucket.push(idx);
      }
    }
    if (p2.length === 2) {
      let bucket = this.prefixMap.get(p2);
      if (!bucket) {
        bucket = [idx];
        this.prefixMap.set(p2, bucket);
      } else if (!compactPrefix || bucket.length < 250) {
        bucket.push(idx);
      }
    }
  }

  public getStats(): CatalogStatsResponse {
    const sourceCounts: Record<string, number> = {};
    let discontinuedCount = 0;
    const manufacturers = new Set<string>();
    const ingredients = new Set<string>();
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const src = it.source_name || 'Local Catalog';
      sourceCounts[src] = (sourceCounts[src] ?? 0) + 1;
      if (it.is_discontinued) discontinuedCount++;
      if (it.manufacturer?.trim()) manufacturers.add(it.manufacturer.trim().toLowerCase());
      if (it.active_ingredients && it.active_ingredients !== 'unspecified') {
        const parts = it.active_ingredients.split('|');
        for (let p = 0; p < parts.length; p++) {
          if (parts[p]) ingredients.add(parts[p]);
        }
      }
    }

    return {
      total_medicines: this.items.length,
      indexed_prefixes: this.prefixMap.size,
      interaction_rules: KNOWN_INTERACTION_RULES.length,
      custom_imported: this.customImportedCount,
      discontinued_count: discontinuedCount,
      unique_manufacturers: manufacturers.size,
      unique_ingredients: ingredients.size,
      source_counts: sourceCounts,
    };
  }

  /**
   * Live Data Quality Report (Phase 5) calculated honestly from indexed records.
   */
  public getDataQualityReport(): DataQualityReport {
    const sourceMap = new Map<string, number>();
    const manufacturers = new Set<string>();
    const ingredients = new Set<string>();
    let missingIngredient = 0;
    let missingStrength = 0;
    let missingManufacturer = 0;
    let discontinued = 0;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const src = it.source_name || 'Local Catalog';
      sourceMap.set(src, (sourceMap.get(src) ?? 0) + 1);

      if (!it.active_ingredients || it.active_ingredients === 'unspecified') {
        missingIngredient++;
      } else {
        for (const p of it.active_ingredients.split('|')) {
          if (p) ingredients.add(p);
        }
      }
      if (!it.strength) missingStrength++;
      if (!it.manufacturer?.trim()) {
        missingManufacturer++;
      } else {
        manufacturers.add(it.manufacturer.trim().toLowerCase());
      }
      if (it.is_discontinued) discontinued++;
    }

    const evidenceCounts: Record<InteractionEvidenceLevel, number> = {
      ESTABLISHED_CLINICAL: 0,
      MODERATE_CLINICAL: 0,
      RESEARCH_ASSOCIATION: 0,
    };
    for (const rule of KNOWN_INTERACTION_RULES) {
      evidenceCounts[rule.evidence_level]++;
    }

    const sourceCounts: DataQualityReport['source_counts'] = Array.from(sourceMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({
        source_name: name,
        record_count: count,
        last_updated: this.sourceLastUpdated.get(name) ?? null,
        access_type:
          name.includes('Seed') || name.includes('junioralive') || name.includes('MedicineNutri')
            ? 'bundled'
            : 'custom_import',
      }));

    return {
      generated_at: new Date().toISOString(),
      total_indexed_records: this.items.length,
      unique_brand_names: this.exactMap.size,
      unique_normalized_names: this.normalizedExactMap.size,
      duplicate_rows_skipped_on_load: this.duplicateRowsSkippedOnLoad,
      duplicate_composition_conflicts: this.duplicateCompositionConflicts,
      duplicate_discontinued_conflicts: this.duplicateDiscontinuedConflicts,
      missing_ingredient_count: missingIngredient,
      missing_strength_count: missingStrength,
      missing_manufacturer_count: missingManufacturer,
      fallback_dosage_form_count: this.fallbackDosageFormCount,
      discontinued_count: discontinued,
      unique_manufacturers: manufacturers.size,
      unique_base_ingredients: ingredients.size,
      interaction_rules_total: KNOWN_INTERACTION_RULES.length,
      interaction_rules_by_evidence: evidenceCounts,
      source_counts: sourceCounts,
      disclaimer:
        'MedGuard AI reference counts reflect imported/bundled datasets and curated interaction rules only. It is NOT a comprehensive clinical safety database; verify every prescription with a licensed pharmacist or doctor.',
    };
  }

  public getAll(limit = 60): MedicineCatalogItem[] {
    return this.items.slice(0, Math.min(Math.max(1, limit), 200));
  }

  /**
   * Parses Kaggle A_Z_medicines_dataset_of_India.csv, NRCeS CDCI exports, or custom CSVs
   * into the live index AND persists newly imported records to disk across restarts.
   */
  public importCsvText(
    csvText: string,
    maxRows = 50000,
    sourceLabel = 'Custom CSV Import',
  ): { imported: number; skipped: number; total: number } {
    const cleanText = csvText.replace(/^\uFEFF/, '');
    const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      return { imported: 0, skipped: 0, total: this.items.length };
    }

    const headers = parseCsvLineFast(lines[0]).map((h) => h.trim().toLowerCase());
    const idxName = headers.findIndex(
      (h) =>
        h === 'name' ||
        h === 'brand_name' ||
        h === 'brand' ||
        h === 'medicine_name' ||
        h === 'product_name' ||
        h === 'drug_name' ||
        h === 'display',
    );
    const idxMfg = headers.findIndex(
      (h) => h.includes('manufacturer') || h.includes('company') || h.includes('marketer') || h === 'maker',
    );
    const idxPack = headers.findIndex((h) => h.includes('pack_size') || h.includes('pack'));
    const idxComp1 = headers.findIndex(
      (h) =>
        h.includes('composition1') ||
        h.includes('salt_composition') ||
        h === 'salt' ||
        h === 'generic_name' ||
        h === 'active_ingredients' ||
        h === 'composition',
    );
    const idxComp2 = headers.findIndex((h) => h.includes('composition2'));
    const idxType = headers.findIndex(
      (h) => h === 'type' || h === 'dosage_form' || h === 'form',
    );
    const idxClass = headers.findIndex(
      (h) => h === 'therapeutic_class' || h === 'category' || h === 'system' || h === 'medicine_type',
    );
    const idxDisc = headers.findIndex((h) => h.includes('discontinued'));

    if (idxName === -1) {
      throw new Error(
        'CSV must include a "name", "brand_name", "brand", "medicine_name", or "product_name" column.',
      );
    }

    let imported = 0;
    let skipped = 0;
    const cap = Math.min(lines.length, maxRows + 1);
    const importTimestamp = new Date().toISOString();
    const persistedBatch: PersistedCustomRecord[] = [];
    this.sourceLastUpdated.set(sourceLabel, importTimestamp);

    for (let i = 1; i < cap; i++) {
      const cols = parseCsvLineFast(lines[i]);
      const brandName = (cols[idxName] ?? '').trim();
      if (!brandName || this.exactMap.has(brandName.toLowerCase())) {
        skipped++;
        continue;
      }

      const compParts = [
        idxComp1 >= 0 ? cols[idxComp1] : '',
        idxComp2 >= 0 ? cols[idxComp2] : '',
      ]
        .map((c) => (c ?? '').trim())
        .filter(Boolean);

      const genericName = compParts.join(' + ') || 'Composition not listed';
      const cleanedIngredients = compParts
        .flatMap((part) => part.split(/[+|/]/))
        .map((ing) => canonicalizeIngredient(stripDosageUnits(ing)))
        .filter((ing) => ing.length >= 2);

      const uniqueIngredients = Array.from(new Set(cleanedIngredients)).join('|') || 'unspecified';
      const rawClass = idxClass >= 0 ? (cols[idxClass] ?? '').trim() : '';
      const rawForm = idxType >= 0 ? (cols[idxType] ?? '').trim() : '';
      const isDisc =
        idxDisc >= 0 && ['TRUE', '1', 'YES'].includes((cols[idxDisc] ?? '').trim().toUpperCase());
      const strengths = extractNormalizedStrengths(`${genericName} ${brandName}`);
      const strengthStr = strengths.length > 0 ? strengths.map((s) => s.display).join(' / ') : undefined;
      const mfr = idxMfg >= 0 ? (cols[idxMfg] ?? '').trim() : '';
      const pack = idxPack >= 0 ? (cols[idxPack] ?? '').trim() : '';

      const item: MedicineCatalogItem = {
        id: this.nextId++,
        brand_name: brandName,
        brand_name_lower: brandName.toLowerCase(),
        generic_name: genericName,
        active_ingredients: uniqueIngredients,
        dosage_form: rawForm || inferDosageForm(brandName, pack).form,
        pack_size: pack || 'Standard pack',
        manufacturer: mfr,
        therapeutic_class: rawClass || (isDisc ? 'Imported (Discontinued)' : 'Imported Catalog Entry'),
        strength: strengthStr,
        is_discontinued: isDisc,
        source_name: sourceLabel,
        last_updated: importTimestamp,
      };

      this.indexItem(item, /* compactPrefix */ false);
      persistedBatch.push({
        brand_name: item.brand_name,
        generic_name: item.generic_name,
        active_ingredients: item.active_ingredients,
        dosage_form: item.dosage_form,
        pack_size: item.pack_size,
        manufacturer: item.manufacturer,
        therapeutic_class: item.therapeutic_class,
        strength: item.strength,
        is_discontinued: item.is_discontinued,
        source_name: sourceLabel,
        last_updated: importTimestamp,
      });
      imported++;
      this.customImportedCount++;
    }

    this.savePersistedCustomImportRows(persistedBatch);
    return { imported, skipped, total: this.items.length };
  }

  public search(query: string, limit = 60): CatalogSearchResponse {
    const trimmed = query.trim();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    if (!trimmed) {
      const items = this.getAll(safeLimit).map((item) => ({
        ...item,
        match_score: 100,
        match_stage: 'exact' as const,
      }));
      return { query: '', total_matches: this.items.length, items };
    }

    const qLower = trimmed.toLowerCase();
    const exactMatches: Array<MedicineCatalogItem & { match_score: number; match_stage: 'exact' | 'fuzzy' }> = [];
    const prefixMatches: Array<MedicineCatalogItem & { match_score: number; match_stage: 'exact' | 'fuzzy' }> = [];
    const otherMatches: Array<MedicineCatalogItem & { match_score: number; match_stage: 'exact' | 'fuzzy' }> = [];
    let totalMatches = 0;

    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.brand_name_lower === qLower) {
        totalMatches++;
        if (exactMatches.length < safeLimit) {
          exactMatches.push({ ...item, match_score: 100, match_stage: 'exact' });
        }
        continue;
      }
      if (item.brand_name_lower.startsWith(qLower)) {
        totalMatches++;
        if (prefixMatches.length < safeLimit) {
          prefixMatches.push({ ...item, match_score: 94, match_stage: 'fuzzy' });
        }
        continue;
      }
      if (
        item.brand_name_lower.includes(qLower) ||
        item.active_ingredients.includes(qLower) ||
        item.generic_name.toLowerCase().includes(qLower) ||
        item.manufacturer.toLowerCase().includes(qLower) ||
        item.therapeutic_class.toLowerCase().includes(qLower)
      ) {
        totalMatches++;
        if (otherMatches.length < safeLimit) {
          otherMatches.push({
            ...item,
            match_score: item.brand_name_lower.includes(qLower) ? 86 : 80,
            match_stage: 'fuzzy',
          });
        }
      }
    }

    // If direct substring search finds very few results, run fuzzy match on prefix bucket
    if (totalMatches < 10) {
      const normQ = normalizeBrandQuery(trimmed).replace(/[^a-z0-9]/g, '');
      const indices =
        this.prefixMap.get(normQ.slice(0, 3)) ?? this.prefixMap.get(normQ.slice(0, 2)) ?? [];
      const seen = new Set([
        ...exactMatches.map((x) => x.id),
        ...prefixMatches.map((x) => x.id),
        ...otherMatches.map((x) => x.id),
      ]);
      for (let i = 0; i < indices.length && otherMatches.length < safeLimit; i++) {
        const item = this.items[indices[i]];
        if (!item || seen.has(item.id)) continue;
        const fuzzy = wRatio(qLower, item.brand_name_lower);
        if (fuzzy >= 68) {
          totalMatches++;
          otherMatches.push({ ...item, match_score: fuzzy, match_stage: 'fuzzy' });
        }
      }
    }

    const combined = [...exactMatches, ...prefixMatches, ...otherMatches];
    combined.sort((a, b) => {
      if (b.match_score !== a.match_score) return b.match_score - a.match_score;
      const discA = a.is_discontinued ? 1 : 0;
      const discB = b.is_discontinued ? 1 : 0;
      return discA - discB;
    });
    return {
      query: trimmed,
      total_matches: totalMatches,
      items: combined.slice(0, safeLimit),
    };
  }

  /**
   * Stage 2 — Broad Local Catalog Lookup:
   * 1. Exact index lookup on raw / normalized brand_name
   * 2. Direct single-ingredient generic lookup (e.g., "Paracetamol 500", "Pantoprazole 40")
   * 3. Fuzzy match across prefix candidates AND active ingredients
   */
  public findBestMatch(
    rawName: string,
    extraStrength?: string,
    extraForm?: string,
  ): {
    match: MedicineCatalogItem | null;
    score: number;
    stage: 'exact' | 'fuzzy' | 'ingredient' | 'none';
    alternatives: Array<{ brand_name: string; match_score: number; generic_name: string }>;
    topCandidates: MatchTraceCandidate[];
    extraComboSuffixes: string[];
    sameBaseComboVariant: boolean;
  } {
    const normalized = normalizeBrandQuery(rawName);
    const strippedStrength = stripDosageUnits(rawName);
    const canonicalStripped = canonicalizeIngredient(strippedStrength);
    const candidatesToTry = [rawName.toLowerCase().trim(), normalized].filter(Boolean);
    const queryWithStrength = [rawName, extraStrength || ''].filter(Boolean).join(' ');
    const queryFormText = [rawName, extraForm || ''].filter(Boolean).join(' ');

    const stripComboTokens = (s: string): string => {
      const comboSet = new Set(['p', 'd', 'm', 'plus', 'lc', 'forte', 'cv']);
      return s
        .split(/\s+/)
        .filter((t, i) => i === 0 || !comboSet.has(t.toLowerCase()))
        .join(' ')
        .trim();
    };
    const queryBaseNoCombo = stripComboTokens(strippedStrength);

    const gatherExactNeighbors = (exact: MedicineCatalogItem, exactScore: number): MatchTraceCandidate[] => {
      const top: MatchTraceCandidate[] = [
        {
          brand_name: exact.brand_name,
          generic_name: exact.generic_name,
          match_score: exactScore,
          matched_on: 'brand',
        },
      ];
      const alpha = normalized.replace(/[^a-z0-9]/g, '');
      const indices =
        (alpha.length >= 3 ? this.prefixMap.get(alpha.slice(0, 3)) : undefined) ??
        (alpha.length >= 2 ? this.prefixMap.get(alpha.slice(0, 2)) : undefined) ??
        [];
      const seen = new Set<string>([exact.brand_name.toLowerCase()]);
      const scoredNeighbors: MatchTraceCandidate[] = [];
      for (let i = 0; i < indices.length && i < 120; i++) {
        const item = this.items[indices[i]];
        if (!item) continue;
        const key = item.brand_name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const nbNorm = normalizeBrandQuery(item.brand_name);
        let score = Math.max(wRatio(normalized, nbNorm), tokenSetRatio(normalized, nbNorm) * 0.96);

        const nbFormCmp = compareDosageForms(queryFormText, `${item.brand_name} ${item.dosage_form || ''}`);
        if (nbFormCmp === 'match') score += 8;
        else if (nbFormCmp === 'compatible') score += 5;
        else if (nbFormCmp === 'mismatch') score -= 20;

        const nbExtraCombo = findExtraComboSuffixes(rawName, item.brand_name);
        if (nbExtraCombo.length > 0) {
          score -= Math.min(20, 14 * nbExtraCombo.length);
          score = Math.min(score, 84);
        }
        const nbMissingCombo = findExtraComboSuffixes(item.brand_name, rawName);
        if (nbMissingCombo.length > 0) {
          score -= 12;
        }

        score = Math.max(0, Math.min(99, Math.round(score * 10) / 10));
        scoredNeighbors.push({
          brand_name: item.brand_name,
          generic_name: item.generic_name,
          match_score: score,
          matched_on: 'brand',
        });
      }
      scoredNeighbors.sort((a, b) => b.match_score - a.match_score);
      return [...top, ...scoredNeighbors.slice(0, 2)];
    };

    // Stage A: Exact normalized match (< 1ms) on raw or normalized brand name
    const queryRelease = extractReleaseSuffixes(queryWithStrength).join('|');
    for (const q of candidatesToTry) {
      const exact = this.exactMap.get(q) ?? this.normalizedExactMap.get(q);
      if (exact) {
        const candRelease = extractReleaseSuffixes(exact.brand_name).join('|');
        const strengthCmp = compareStrengths(
          queryWithStrength,
          `${exact.brand_name} ${exact.strength || ''} ${exact.generic_name}`,
        );
        const exactFormCmp = compareDosageForms(
          queryFormText,
          `${exact.brand_name} ${exact.dosage_form || ''}`,
        );
        const exactExtraCombo = findExtraComboSuffixes(rawName, exact.brand_name);
        const exactMissingCombo = findExtraComboSuffixes(exact.brand_name, rawName);

        // If exact normalized key has a mismatched dosage form or combo suffix mismatch,
        // let Stage B score all candidates so a better matching form/variant wins!
        if (exactFormCmp === 'mismatch' || exactExtraCombo.length > 0 || exactMissingCombo.length > 0) {
          break;
        }

        if (
          (queryRelease !== candRelease && (queryRelease || candRelease)) ||
          strengthCmp === 'mismatch'
        ) {
          return {
            match: exact,
            score: 88,
            stage: 'fuzzy',
            alternatives: [],
            topCandidates: gatherExactNeighbors(exact, 88),
            extraComboSuffixes: [],
            sameBaseComboVariant: false,
          };
        }
        return {
          match: exact,
          score: 100,
          stage: 'exact',
          alternatives: [],
          topCandidates: gatherExactNeighbors(exact, 100),
          extraComboSuffixes: [],
          sameBaseComboVariant: false,
        };
      }
    }

    // Stage B (direct ingredient index): generic/active-ingredient match (e.g. "Tab. Paracetamol 500 mg" -> "paracetamol")
    const strengthMatch = normalized.match(/\b(\d+(?:\.\d+)?)\b/);
    const strengthToken = strengthMatch ? strengthMatch[1] : null;
    if (canonicalStripped && this.singleIngredientMap.has(canonicalStripped)) {
      const bucket = this.singleIngredientMap.get(canonicalStripped)!;
      // Prefer an entry matching BOTH dosage form and written strength if available
      const formAndStrength = bucket.find(
        (item) =>
          (compareDosageForms(queryFormText, `${item.brand_name} ${item.dosage_form || ''}`) === 'match' ||
            compareDosageForms(queryFormText, `${item.brand_name} ${item.dosage_form || ''}`) === 'compatible') &&
          (!strengthToken || item.brand_name_lower.includes(strengthToken) || item.generic_name.includes(strengthToken)),
      );
      const strengthPreferred =
        formAndStrength ??
        (strengthToken
          ? bucket.find((item) => item.brand_name_lower.includes(strengthToken) || item.generic_name.includes(strengthToken))
          : undefined);
      const chosen = strengthPreferred ?? bucket[0];
      const score = strengthPreferred ? 95 : 90;
      const alternatives = bucket
        .filter((b) => b.id !== chosen.id)
        .slice(0, 3)
        .map((b) => ({ brand_name: b.brand_name, match_score: 90, generic_name: b.generic_name }));
      const topCandidates: MatchTraceCandidate[] = [
        {
          brand_name: chosen.brand_name,
          generic_name: chosen.generic_name,
          match_score: score,
          matched_on: 'ingredient',
        },
        ...alternatives.slice(0, 2).map((a) => ({
          brand_name: a.brand_name,
          generic_name: a.generic_name,
          match_score: a.match_score,
          matched_on: 'ingredient' as const,
        })),
      ];
      return {
        match: chosen,
        score,
        stage: 'ingredient',
        alternatives,
        topCandidates,
        extraComboSuffixes: [],
        sameBaseComboVariant: false,
      };
    }

    // Stage B (fuzzy token-based): Prefix candidates + WRatio / token_set_ratio across BOTH brand names AND base ingredients
    const alphaNum = normalized.replace(/[^a-z0-9]/g, '');
    let candidatePool: MedicineCatalogItem[] = [];
    if (alphaNum.length >= 2) {
      const p3 = this.prefixMap.get(alphaNum.slice(0, 3));
      const p2 = this.prefixMap.get(alphaNum.slice(0, 2));
      const chosenIndices = (p3 && p3.length > 0 ? p3 : p2 ?? []).slice(0, 300);
      candidatePool = chosenIndices.map((idx) => this.items[idx]).filter(Boolean);
    }

    // If prefix bucket is small (e.g. rare spelling), check the curated seed subset only (never full 250k scan)
    if (candidatePool.length === 0) {
      candidatePool = this.items.slice(0, INITIAL_MEDICINE_CATALOG.length);
    }

    const scored = candidatePool
      .map((item) => {
        const normBrand = normalizeBrandQuery(item.brand_name);
        const brandNoStrength = stripDosageUnits(item.brand_name);
        let sBrandNorm = Math.max(
          wRatio(normalized, normBrand),
          normBrand ? tokenSetRatio(normalized, normBrand) * 0.96 : 0,
        );
        let sBrandRaw = wRatio(rawName.toLowerCase().trim(), item.brand_name_lower);
        const stemSimilarity =
          strippedStrength.length > 0 && brandNoStrength.length > 0
            ? Math.max(
                wRatio(strippedStrength, brandNoStrength),
                tokenSetRatio(strippedStrength, brandNoStrength) * 0.95,
              )
            : 100;
        const sBrandNoStrength =
          strippedStrength.length >= 3 && brandNoStrength.length >= 3
            ? stemSimilarity * 0.96
            : 0;

        // Guard against false positives caused strictly by shared numeric strengths
        // (e.g., "tylenol 500" must never match "p 500" just because both contain "500")
        if (
          strippedStrength.length >= 2 &&
          brandNoStrength.length >= 1 &&
          stemSimilarity < 55
        ) {
          sBrandNorm = Math.min(sBrandNorm, stemSimilarity);
          sBrandRaw = Math.min(sBrandRaw, stemSimilarity);
        }

        // Score active/base ingredients too using both WRatio and token_set_ratio
        const ingList = item.active_ingredients.split('|').map(canonicalizeIngredient).filter(Boolean);
        let sIngredient = 0;
        let matchedViaIngredient = false;
        if (ingList.length === 1 && canonicalStripped.length >= 4) {
          const ingScore = Math.max(
            wRatio(canonicalStripped, ingList[0]),
            tokenSetRatio(canonicalStripped, ingList[0]) * 0.96,
          );
          if (ingScore >= 82) {
            sIngredient = ingScore * 0.95;
            matchedViaIngredient = true;
          }
        } else if (ingList.length > 1 && canonicalStripped.length >= 5) {
          const joined = ingList.join(' ');
          const comboScore = Math.max(
            wRatio(canonicalStripped, joined),
            tokenSetRatio(canonicalStripped, joined) * 0.95,
          );
          if (comboScore >= 86) {
            sIngredient = comboScore * 0.92;
            matchedViaIngredient = true;
          }
        }

        const brandBest = Math.max(sBrandNorm, sBrandRaw, sBrandNoStrength);
        let score = Math.max(brandBest, sIngredient);

        // Unit-normalized strength comparison (includes separately extracted strength field!)
        const strengthCmp = compareStrengths(
          queryWithStrength,
          `${item.brand_name} ${item.strength || ''} ${item.generic_name}`,
        );
        if (strengthCmp === 'mismatch') {
          if (score >= 83) score = 82;
        } else if (strengthCmp === 'unknown' && !matchedViaIngredient) {
          const queryHasNum = /\b\d+(?:\.\d+)?\b/.test(normalized);
          if (queryHasNum) {
            if (stemSimilarity < 92) {
              score = score * 0.78;
            }
            if (score >= 83) {
              score = 82;
            }
          }
        }

        // Release-formulation suffix mismatch guard (e.g., "SR"/"XR"/"DT" vs plain)
        const candRelease = extractReleaseSuffixes(item.brand_name).join('|');
        if (queryRelease !== candRelease && (queryRelease || candRelease)) {
          score = Math.min(score, 84);
        }

        // 1. Prioritize normalized dosage form (+8 match, +5 compatible, -20 mismatch)
        const formCmp = compareDosageForms(
          queryFormText,
          `${item.brand_name} ${item.dosage_form || ''}`,
        );
        if (formCmp === 'match') {
          score += 8;
        } else if (formCmp === 'compatible') {
          score += 5;
        } else if (formCmp === 'mismatch') {
          score -= 20;
        }

        // 2. Penalize extra combination suffixes (-P, -D, -M, -Plus, -LC, -Forte, -CV)
        // when plain brand matches a combo variant (e.g., "Upcyte" -> "Upcyte-P Tablet")
        const extraComboSuffixes = findExtraComboSuffixes(rawName, item.brand_name);
        const missingComboSuffixes = findExtraComboSuffixes(item.brand_name, rawName);
        const candBaseNoCombo = stripComboTokens(brandNoStrength);
        const sameBaseComboVariant =
          extraComboSuffixes.length > 0 &&
          queryBaseNoCombo.length >= 4 &&
          candBaseNoCombo === queryBaseNoCombo;

        if (extraComboSuffixes.length > 0) {
          score -= Math.min(20, 14 * extraComboSuffixes.length);
          score = Math.min(score, 84);
        }
        if (missingComboSuffixes.length > 0) {
          score -= 12;
        }

        score = Math.max(0, Math.min(99, score));

        return {
          item,
          score: Math.round(score * 10) / 10,
          viaIngredient: sIngredient > brandBest && matchedViaIngredient,
          extraComboSuffixes,
          sameBaseComboVariant,
        };
      })
      .sort((a, b) => b.score - a.score);

    const topCandidates: MatchTraceCandidate[] = scored.slice(0, 3).map((x) => ({
      brand_name: x.item.brand_name,
      generic_name: x.item.generic_name,
      match_score: x.score,
      matched_on: x.viaIngredient ? 'ingredient' : 'brand',
    }));

    const best = scored[0];
    if (!best || best.score < 35) {
      return {
        match: null,
        score: best ? best.score : 0,
        stage: 'none',
        alternatives: [],
        topCandidates,
        extraComboSuffixes: [],
        sameBaseComboVariant: false,
      };
    }

    const alternatives = scored
      .slice(1, 4)
      .filter((x) => x.score >= 55)
      .map((x) => ({
        brand_name: x.item.brand_name,
        match_score: x.score,
        generic_name: x.item.generic_name,
      }));

    return {
      match: best.item,
      score: best.score,
      stage: best.viaIngredient ? 'ingredient' : 'fuzzy',
      alternatives,
      topCandidates,
      extraComboSuffixes: best.extraComboSuffixes,
      sameBaseComboVariant: best.sameBaseComboVariant,
    };
  }

  private detectDosageFormGroup(text: string): string | null {
    const t = (text || '').toLowerCase();
    if (/\b(tab|tablet|tablets|cap|capsule|capsules)\b/.test(t)) return 'oral_solid';
    if (/\b(syp|syrup|susp|suspension|oral\s+solution|elixir)\b/.test(t)) return 'oral_liquid';
    if (/\b(inj|injection|infusion|iv|im|vial|ampoule)\b/.test(t)) return 'injectable';
    if (/\b(cream|ointment|gel|lotion|soap|shampoo|balm)\b/.test(t)) return 'topical';
    if (/\b(inh|inhaler|respules|rotacap|nebul)\b/.test(t)) return 'inhaled';
    if (/\b(drop|drops)\b/.test(t)) return 'drops';
    return null;
  }

  private evaluateVerificationChecks(
    rawMed: ExtractedMedicine,
    candidateBrand: string,
    candidateStrength: string | undefined,
    candidateGeneric: string | null,
    candidateForm: string | null,
  ): MedicineVerificationChecks {
    const queryWithStrength = [rawMed.brand_name_raw, rawMed.strength || '']
      .filter(Boolean)
      .join(' ');
    const candStrengthText = [candidateBrand, candidateStrength || '', candidateGeneric || '']
      .filter(Boolean)
      .join(' ');

    const strength_match = compareStrengths(queryWithStrength, candStrengthText);

    const qRel = extractReleaseSuffixes(queryWithStrength).join('|');
    const cRel = extractReleaseSuffixes(candidateBrand).join('|');
    let release_suffix_match: MedicineVerificationChecks['release_suffix_match'] = 'unknown';
    if (qRel || cRel) {
      release_suffix_match = qRel === cRel ? 'match' : 'mismatch';
    }

    const cmpForm = compareDosageForms(
      `${rawMed.brand_name_raw} ${rawMed.dosage_form_raw || ''} ${rawMed.dosage || ''}`,
      `${candidateBrand} ${candidateForm || ''}`,
    );
    const dosage_form_match: MedicineVerificationChecks['dosage_form_match'] =
      cmpForm === 'match' || cmpForm === 'compatible'
        ? 'match'
        : cmpForm === 'mismatch'
          ? 'mismatch'
          : 'unknown';

    return {
      strength_match,
      dosage_form_match,
      release_suffix_match,
    };
  }

  private deriveUserStatus(params: {
    userConfirmed?: boolean;
    confidenceLevel: ConfidenceLevel;
    ocrConf: number | null;
    matchStage: VerifiedMedicine['match_stage'];
    dosage: string;
    uncertainFields: UncertainFieldName[];
    checks?: MedicineVerificationChecks;
  }): MedicineUserStatus {
    if (params.userConfirmed) return 'Verified by user';
    if (params.confidenceLevel === 'RED') return 'Medicine not identified';
    if (
      params.checks?.strength_match === 'mismatch' ||
      params.checks?.release_suffix_match === 'mismatch'
    ) {
      return 'Strength mismatch';
    }
    if (
      params.uncertainFields.includes('brand_name') ||
      (params.ocrConf !== null && params.ocrConf < 0.7)
    ) {
      return 'Uncertain OCR';
    }
    if (params.dosage === 'Not specified' || !params.dosage.trim()) {
      return 'Dosage information missing';
    }
    if (
      params.matchStage === 'drugdb' ||
      params.matchStage === 'fuzzy' ||
      params.matchStage === 'ingredient' ||
      params.matchStage === 'ai_fallback'
    ) {
      return 'Needs confirmation';
    }
    // Never mark a medicine "Verified" purely from AI or automatic matching
    return 'Needs confirmation';
  }

  private async verifySingleMedicine(rawMed: ExtractedMedicine): Promise<VerifiedMedicine> {
    // Keep the FULL brand name exactly as scanned — never truncate it.
    const fullBrandRaw = rawMed.brand_name_raw.trim();
    const splitAlts = splitAlternativeBrands(fullBrandRaw);
    const providedAlts = Array.isArray(rawMed.alternative_brands)
      ? rawMed.alternative_brands.map((x) => x.trim()).filter(Boolean)
      : [];
    const altBrandsList = Array.from(
      new Set(providedAlts.length > 1 ? providedAlts : splitAlts),
    );
    const hasAltBrands = altBrandsList.length > 1;
    const altBrandsField = hasAltBrands ? altBrandsList : undefined;

    // Parse "60k" next to a vitamin D brand as "60,000 IU" (leaving brand_name_raw intact).
    const vitDStrength = normalizeVitaminDStrength(fullBrandRaw, rawMed.strength);
    const effectiveStrength = vitDStrength ?? (rawMed.strength?.trim() || undefined);
    const totalQuantityVal = rawMed.total_quantity?.trim() || 'Not specified';
    const matchTargetBrand = hasAltBrands ? altBrandsList[0] : fullBrandRaw;
    const effectiveRawForMatch: ExtractedMedicine = {
      ...rawMed,
      brand_name_raw: matchTargetBrand,
      strength: effectiveStrength,
    };

    // Stage 1 — Name Normalization (before matching)
    const normalized = normalizeBrandQuery(matchTargetBrand);
    const hasOcrConf =
      typeof rawMed.ocr_confidence === 'number' &&
      Number.isFinite(rawMed.ocr_confidence) &&
      rawMed.ocr_confidence >= 0 &&
      rawMed.ocr_confidence <= 1;
    const ocrConf: number | null = hasOcrConf ? rawMed.ocr_confidence : null;
    const ocrConfSource = rawMed.ocr_confidence_source ?? (hasOcrConf ? 'vision_estimate' : 'unavailable');
    const sourcesChecked: DataSourceKey[] = [];
    const isUnclearPlaceholder = /\[?\bunclear\b\]?|\[?\billegible\b\]?/i.test(fullBrandRaw);
    const initialSnapshot = {
      brand_name: fullBrandRaw,
      strength: effectiveStrength,
      dosage: rawMed.dosage || 'Not specified',
      frequency: rawMed.frequency || 'Not specified',
      duration: rawMed.duration || 'Not specified',
      total_quantity: totalQuantityVal,
      dosage_form: rawMed.dosage_form_raw,
    };

    // Stage 0 (Primary) — Live DrugDB India API (product details, photo, NLEM 2022, ceiling price)
    const parseDrugDbIngredients = (comp: string | null): string[] => {
      if (!comp) return [];
      const parts = comp.split(/\s*\+\s*|\s*,\s*(?![^()]*\))/);
      const seen = new Set<string>();
      const out: string[] = [];
      for (const p of parts) {
        const cleaned = p.replace(/\([^)]*\)/g, ' ').trim();
        const canon = canonicalizeIngredient(stripDosageUnits(cleaned));
        if (canon && canon !== 'unspecified' && !seen.has(canon)) {
          seen.add(canon);
          out.push(canon);
        }
      }
      return out;
    };

    const rawStrengthToken = (effectiveStrength || '').trim();
    const rawBrandTrimmed = matchTargetBrand.trim();
    const drugDbQueries: string[] = [];
    const pushUniqueQuery = (q: string) => {
      const cleaned = q.replace(/\s+/g, ' ').trim();
      if (cleaned && !drugDbQueries.some((x) => x.toLowerCase() === cleaned.toLowerCase())) {
        drugDbQueries.push(cleaned);
      }
    };

    // For "/" alternative brands, search each alternative in order (e.g., "Uprise D3 60k", then "Arachitol 60k")
    const altQueryBases = hasAltBrands ? altBrandsList : [rawBrandTrimmed];
    for (const base of altQueryBases) {
      const baseClean = base.trim();
      if (!baseClean) continue;
      // 1. Most specific: brand + strength (or vitamin D 60000 IU / 60K expansion)
      if (vitDStrength) {
        const baseNoK = baseClean.replace(/\b\d+(?:\.\d+)?\s*k(?:\s*iu)?\b/gi, '').replace(/\s+/g, ' ').trim();
        pushUniqueQuery(`${baseNoK} ${vitDStrength.replace(/,/g, '')}`);
        pushUniqueQuery(`${baseNoK} 60K`);
      } else if (
        rawStrengthToken &&
        !baseClean.toLowerCase().includes(rawStrengthToken.toLowerCase())
      ) {
        pushUniqueQuery(`${baseClean} ${rawStrengthToken}`);
      } else {
        pushUniqueQuery(baseClean);
      }

      // 2. If strength is a ratio (e.g., "250/5", "250mg/5ml", "500/125"), retry with numerator strength ("CALPOL 250")
      const ratioMatchLoop = rawStrengthToken.match(/^(\d+(?:\.\d+)?)\s*(?:mg|mcg|µg|ug|gm|g|iu)?\s*\/\s*\d+/i);
      if (ratioMatchLoop) {
        pushUniqueQuery(`${baseClean} ${ratioMatchLoop[1]}`);
      }

      // 3. Fallback: plain brand name (e.g., "CALPOL") so strength/form scoring can still pick the right product
      pushUniqueQuery(baseClean);
    }

    const ratioMatch = rawStrengthToken.match(/^(\d+(?:\.\d+)?)\s*(?:mg|mcg|µg|ug|gm|g|iu)?\s*\/\s*\d+/i);
    let drugDbQuery = drugDbQueries[0] || rawBrandTrimmed;

    if (!isUnclearPlaceholder && (ocrConf === null || ocrConf >= 0.25) && normalized.length >= 2) {
      sourcesChecked.push('drugdb');
      try {
        let dbRes: Awaited<ReturnType<typeof searchDrugDb>> | null = null;
        for (const candidateQuery of drugDbQueries) {
          const attempt = await searchDrugDb({ q: candidateQuery, limit: 10 });
          if (attempt.results.length > 0) {
            dbRes = attempt;
            drugDbQuery = candidateQuery;
            break;
          }
        }
        if (dbRes && dbRes.results.length > 0) {
          const dosageImpliesLiquid = /\b\d+(?:\.\d+)?\s*(?:ml|mL|drops?|tsp|tbsp)\b/i.test(rawMed.dosage || '');
          const dosageImpliesSolid = /\b(?:tablet|tablets|tab|capsule|capsules|cap)\b/i.test(rawMed.dosage || '');
          const queryFormText = [matchTargetBrand, rawMed.dosage_form_raw || '']
            .filter(Boolean)
            .join(' ');
          const queryWithStrength = [matchTargetBrand, effectiveStrength || '']
            .filter(Boolean)
            .join(' ');

          const scored = dbRes.results.map((item) => {
            const candNorm = normalizeBrandQuery(item.name);
            let score = Math.max(wRatio(normalized, candNorm), tokenSetRatio(normalized, candNorm) * 0.96);

            const candFormText = `${item.name} ${item.dosage_form || ''}`;
            const formCmp = compareDosageForms(queryFormText, candFormText);
            if (formCmp === 'match') score += 8;
            else if (formCmp === 'compatible') score += 5;
            else if (formCmp === 'mismatch') score -= 20;
            else if (dosageImpliesLiquid) {
              // When no explicit form was written, dosage like "4 ml" implies liquid (prefer suspension/syrup over tablet)
              const isLiquidCand = /\b(suspension|syrup|drops?|solution|liquid|elixir)\b/i.test(candFormText);
              const isSolidCand = /\b(tablet|capsule|caplet)\b/i.test(candFormText);
              if (isLiquidCand) score += 8;
              else if (isSolidCand) score -= 20;
            } else if (dosageImpliesSolid) {
              // When dosage says "1 tablet"/"1 capsule", prefer solid form over injection/elixir/syrup
              const isSolidCand = /\b(tablet|capsule|caplet)\b/i.test(candFormText);
              const isOtherCand = /\b(injection|elixir|syrup|suspension|drops?|cream|ointment|gel)\b/i.test(candFormText);
              if (isSolidCand) score += 8;
              else if (isOtherCand) score -= 20;
            }

            // Reward ratio composition match (e.g., query "250/5" matching "Paracetamol (250mg/5ml)")
            const candCompLower = (item.composition || '').toLowerCase();
            if (ratioMatch) {
              if (/\d+\s*(?:mg|mcg|g)?\s*\/\s*\d+\s*ml/i.test(candCompLower)) score += 15;
              else score -= 8;
            }

            const sCmp = compareStrengths(queryWithStrength, `${item.name} ${item.composition || ''}`);
            if (sCmp === 'match') score += 4;
            else if (sCmp === 'mismatch') score -= 18;

            const extraCombo = findExtraComboSuffixes(rawMed.brand_name_raw, item.name);
            if (extraCombo.length > 0) {
              score = Math.min(84, score - 14 * extraCombo.length);
            }
            if (dbRes.fuzzy) {
              score = Math.min(82, score - 8);
            }
            return {
              item,
              rawScore: score,
              score: Math.max(0, Math.min(100, Math.round(score * 10) / 10)),
              extraCombo,
            };
          });
          scored.sort((a, b) => b.rawScore - a.rawScore);
          const bestEntry = scored[0];
          const best = bestEntry.item;
          const bestScore = bestEntry.score;

          const baseNoCombo = (s: string) =>
            stripDosageUnits(s)
              .split(/\s+/)
              .filter((t, i) => i === 0 || !new Set(['p', 'd', 'm', 'plus', 'lc', 'forte', 'cv']).has(t.toLowerCase()))
              .join(' ')
              .trim();
          const sameBaseCombo =
            bestEntry.extraCombo.length > 0 &&
            baseNoCombo(rawMed.brand_name_raw) !== '' &&
            baseNoCombo(rawMed.brand_name_raw) === baseNoCombo(best.name);

          // Accept DrugDB match when strong similarity OR exact same base with combo suffix warning
          if (bestScore >= 80 || (sameBaseCombo && bestScore >= 72)) {
            const checks = this.evaluateVerificationChecks(
              effectiveRawForMatch,
              best.name,
              undefined,
              best.composition,
              best.dosage_form,
            );
            const extraComboSuffixes = findExtraComboSuffixes(matchTargetBrand, best.name);
            const variantSuffixWarning = formatComboSuffixWarning(extraComboSuffixes);
            const queryHasExplicitUnit =
              extractNormalizedStrengths(queryWithStrength).length > 0;
            const hasUnverifiedUnit =
              dbRes.unit_ignored || (queryHasExplicitUnit && checks.strength_match === 'unknown');
            const ignoredFormWarning = dbRes.ignored.length > 0;

            const uncertainSet = new Set<UncertainFieldName>(rawMed.uncertain_fields ?? []);
            if (
              checks.strength_match === 'mismatch' ||
              checks.release_suffix_match === 'mismatch' ||
              hasUnverifiedUnit
            ) {
              uncertainSet.add('strength');
            }
            if (checks.dosage_form_match === 'mismatch' || ignoredFormWarning) {
              uncertainSet.add('dosage');
            }

            const hasCheckMismatch =
              checks.strength_match === 'mismatch' ||
              checks.dosage_form_match === 'mismatch' ||
              checks.release_suffix_match === 'mismatch' ||
              extraComboSuffixes.length > 0 ||
              hasUnverifiedUnit ||
              ignoredFormWarning ||
              dbRes.fuzzy ||
              hasAltBrands;
            const hasUncertainBrand =
              uncertainSet.has('brand_name') || (ocrConf !== null && ocrConf < 0.7);
            const isExactNormalizedDrugDb =
              !hasAltBrands &&
              (normalizeBrandQuery(best.name) === normalized ||
                (Boolean(dbRes.searched_as) &&
                  normalizeBrandQuery(best.name) === normalizeBrandQuery(dbRes.searched_as!)));
            const confidenceLevel: ConfidenceLevel =
              isExactNormalizedDrugDb && !hasUncertainBrand && !hasCheckMismatch && bestScore >= 92
                ? 'GREEN'
                : 'YELLOW';

            // Fetch full product details (1-hour ETag-cached on server) for photo & "About this medicine"
            let detail: Awaited<ReturnType<typeof getDrugDbProduct>> | null = null;
            try {
              detail = await getDrugDbProduct(best.product_id);
            } catch {
              detail = null;
            }

            const detailsObj = detail?.details ?? null;
            const productName = detail?.name ?? best.name;
            const pickText = (v: unknown): string | null => {
              if (typeof v !== 'string') return null;
              let s = v.trim();
              if (!s) return null;
              // DrugDB OTC info sometimes duplicates the title prefix ("Beplex Forte TabletBeplex Forte Tablet is...")
              if (productName && s.startsWith(productName + productName)) {
                s = s.slice(productName.length).trim();
              } else if (productName && s.startsWith(productName) && /^[A-Z]/.test(s.slice(productName.length))) {
                s = s.slice(productName.length).trim();
              }
              return s || null;
            };
            const cleanStringArray = (v: unknown, maxLen: number): string[] =>
              Array.isArray(v)
                ? v
                    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                    .map((x) => x.trim())
                    .slice(0, maxLen)
                : [];

            const keyIngredientsArr = cleanStringArray(detailsObj?.key_ingredients, 10);
            const highlightsArr = cleanStringArray(detailsObj?.highlights, 4);
            const keyBenefitsArr = cleanStringArray(detailsObj?.key_benefits, 3);
            const compositionText =
              detail?.composition ||
              best.composition ||
              (keyIngredientsArr.length > 0 ? keyIngredientsArr.join(', ') : null);

            const aboutText =
              pickText(detailsObj?.introduction) ||
              pickText(detailsObj?.information) ||
              pickText(detail?.primary_use) ||
              pickText(detailsObj?.benefits) ||
              (keyBenefitsArr.length > 0 ? keyBenefitsArr.join(' ') : null);
            const howItWorks =
              pickText(detailsObj?.how_it_works) ||
              pickText(detailsObj?.directions) ||
              null;
            const sideEffects = cleanStringArray(detailsObj?.side_effects, 8);
            const usedForList = detail?.primary_use
              ? [detail.primary_use]
              : highlightsArr.length > 0
                ? highlightsArr
                : undefined;
            const photoUrl = detail?.image_urls?.[0] || best.image || null;

            const ingredients = parseDrugDbIngredients(compositionText);

            const notes: string[] = [];
            if (hasAltBrands) {
              notes.push(`alternative brands written (${altBrandsList.join(' / ')}) — confirm which product to dispense`);
            }
            if (dbRes.fuzzy) notes.push('DrugDB returned a typo/fuzzy match');
            if (variantSuffixWarning) {
              notes.push(`catalog adds combination suffix (${extraComboSuffixes.map((s) => `-${s}`).join(', ')})`);
            }
            if (checks.strength_match === 'mismatch') notes.push('strength differs from DrugDB entry');
            if (dbRes.unit_ignored) {
              notes.push('DrugDB ignored the strength unit (matched number only) — verify mcg/mg/g');
            } else if (hasUnverifiedUnit) {
              notes.push('strength unit could not be confirmed against DrugDB entry');
            }
            if (checks.release_suffix_match === 'mismatch') notes.push('release suffix (e.g., SR/XR/DT) differs');
            if (checks.dosage_form_match === 'mismatch') notes.push('dosage form differs');
            if (ignoredFormWarning) {
              notes.push(`dosage-form words ignored by DrugDB (${dbRes.ignored.join(', ')})`);
            }

            const uncertainArr = Array.from(uncertainSet);
            const dosageVal = rawMed.dosage || 'Not specified';
            const rawStatus = this.deriveUserStatus({
              userConfirmed: false,
              confidenceLevel,
              ocrConf,
              matchStage: 'drugdb',
              dosage: dosageVal,
              uncertainFields: uncertainArr,
              checks,
            });
            const userStatus: MedicineUserStatus =
              !isExactNormalizedDrugDb || hasCheckMismatch || hasAltBrands
                ? rawStatus === 'Strength mismatch' || rawStatus === 'Uncertain OCR'
                  ? rawStatus
                  : 'Needs confirmation'
                : rawStatus;

            const topCandidates: MatchTraceCandidate[] = scored.slice(0, 3).map((s) => ({
              brand_name: s.item.name,
              generic_name: s.item.composition || '',
              match_score: s.score,
              matched_on: 'brand',
            }));

            return {
              brand_name_raw: fullBrandRaw,
              brand_name_original: rawMed.brand_name_original,
              alternative_brands: altBrandsField,
              normalized_name: normalized,
              matched_brand_name: productName,
              generic_name: compositionText,
              manufacturer: detail?.manufacturer ?? best.manufacturer,
              dosage_form: detail?.dosage_form ?? best.dosage_form,
              dosage_form_raw: rawMed.dosage_form_raw,
              pack_size: detail?.packaging ?? best.packaging,
              therapeutic_class: detail?.essential_medicine ? 'Essential Medicine (NLEM 2022)' : null,
              active_ingredients: ingredients,
              verification_source: 'drugdb',
              sources_checked: [...sourcesChecked],
              dosage: dosageVal,
              strength: effectiveStrength,
              frequency: rawMed.frequency || 'Not specified',
              duration: rawMed.duration || 'Not specified',
              total_quantity: totalQuantityVal,
              ocr_confidence: ocrConf,
              ocr_confidence_source: ocrConfSource,
              uncertain_fields: uncertainArr,
              user_confirmed: false,
              original_ocr_snapshot: initialSnapshot,
              user_status: userStatus,
              matched_region_index: rawMed.matched_region_index ?? null,
              verification_checks: checks,
              match_score: bestScore,
              match_stage: 'drugdb',
              confidence_level: confidenceLevel,
              safety_note:
                notes.length > 0
                  ? `Caution: ${notes.join('; ')}. Confirm the exact medicine, strength, and formulation with your pharmacist before taking.`
                  : confidenceLevel === 'GREEN'
                    ? 'Primary match found in DrugDB India. Still requires your or a pharmacist’s confirmation before relying on it.'
                    : 'Needs confirmation — partial DrugDB India match. Compare against the original scanned name and confirm with your pharmacist.',
              is_discontinued: detail?.status === 'retired',
              extra_combo_suffixes: extraComboSuffixes.length > 0 ? extraComboSuffixes : undefined,
              variant_suffix_warning: variantSuffixWarning,
              match_trace: {
                raw_ocr_name: fullBrandRaw,
                normalized_query: dbRes.searched_as || drugDbQuery,
                sources_checked: [...sourcesChecked],
                matched_source: 'drugdb',
                top_candidates: topCandidates,
              },
              used_for: usedForList,
              how_it_works: howItWorks,
              common_side_effects: sideEffects.length > 0 ? sideEffects : undefined,
              image_url: photoUrl,
              about_medicine: aboutText,
              drugdb_product_id: best.product_id,
              mrp: detail?.mrp ?? best.mrp,
              rx_required: detail?.rx_required ?? best.rx_required,
              essential_medicine: detail?.essential_medicine ?? best.essential_medicine,
              ceiling_price: detail?.ceiling_price ?? best.ceiling_price,
              drugdb_flags: {
                fuzzy: dbRes.fuzzy,
                searched_as: dbRes.searched_as,
                unit_ignored: dbRes.unit_ignored,
                ignored: dbRes.ignored,
              },
              alternatives: scored.slice(1, 4).map((s) => ({
                brand_name: s.item.name,
                match_score: s.score,
                generic_name: s.item.composition || '',
              })),
            };
          }
        }
      } catch {
        // DrugDB unavailable / rate-limited / timed out — fall back seamlessly to local 250,889 catalog
      }
    }

    sourcesChecked.push('local_catalog');

    // Stage A & B — Broad Local Catalog Lookup (exact normalized, then fuzzy token-based brand + ingredients)
    const localResult = this.findBestMatch(
      matchTargetBrand,
      effectiveStrength,
      rawMed.dosage_form_raw,
    );
    const buildTrace = (matchedSource: VerificationSource): MatchTraceInfo => ({
      raw_ocr_name: fullBrandRaw,
      normalized_query: normalized,
      sources_checked: [...sourcesChecked],
      matched_source: matchedSource,
      top_candidates: localResult.topCandidates.slice(0, 3),
    });

    // Require stronger similarity (>= 85) for pure fuzzy brand-name suggestions so unrelated
    // look-alikes stay RED. Exception: exact same base brand where catalog only adds a combo suffix
    // (e.g., "Upcyte" -> "Upcyte-P Tablet") stays YELLOW with a clear "Check variant suffix (-P)" badge.
    const acceptComboVariant =
      localResult.stage === 'fuzzy' &&
      localResult.sameBaseComboVariant &&
      localResult.extraComboSuffixes.length > 0 &&
      localResult.score >= 76;
    const minLocalScore = localResult.stage === 'fuzzy' ? 85 : 68;
    if (localResult.match && (localResult.score >= minLocalScore || acceptComboVariant)) {
      const match = localResult.match;
      const isExactBrand = !hasAltBrands && localResult.stage === 'exact';
      const checks = this.evaluateVerificationChecks(
        effectiveRawForMatch,
        match.brand_name,
        match.strength,
        match.generic_name,
        match.dosage_form,
      );
      const extraComboSuffixes = findExtraComboSuffixes(matchTargetBrand, match.brand_name);
      const variantSuffixWarning = formatComboSuffixWarning(extraComboSuffixes);
      const queryHasExplicitUnit =
        extractNormalizedStrengths([matchTargetBrand, effectiveStrength || ''].filter(Boolean).join(' ')).length > 0;
      const hasUnverifiedUnit = queryHasExplicitUnit && checks.strength_match === 'unknown';
      const hasCheckMismatch =
        checks.strength_match === 'mismatch' ||
        checks.dosage_form_match === 'mismatch' ||
        checks.release_suffix_match === 'mismatch' ||
        extraComboSuffixes.length > 0 ||
        hasUnverifiedUnit ||
        hasAltBrands;

      const uncertainSet = new Set<UncertainFieldName>(rawMed.uncertain_fields ?? []);
      if (
        checks.strength_match === 'mismatch' ||
        checks.release_suffix_match === 'mismatch' ||
        hasUnverifiedUnit
      ) {
        uncertainSet.add('strength');
      }
      if (checks.dosage_form_match === 'mismatch') {
        uncertainSet.add('dosage');
      }

      // Safety Rule #4: NEVER auto-confirm a medicine as GREEN from fuzzy similarity alone
      // or when strength / unit / dosage form / release suffix / combo suffix conflicts with the written prescription!
      const hasUncertainBrand =
        uncertainSet.has('brand_name') || (ocrConf !== null && ocrConf < 0.7);
      const confidenceLevel: ConfidenceLevel =
        isExactBrand && !hasUncertainBrand && !hasCheckMismatch ? 'GREEN' : 'YELLOW';
      const ingredients = match.active_ingredients
        .split('|')
        .map(canonicalizeIngredient)
        .filter(Boolean);

      const mismatchNotes: string[] = [];
      if (hasAltBrands) {
        mismatchNotes.push(`alternative brands written (${altBrandsList.join(' / ')}) — confirm which product to dispense`);
      }
      if (variantSuffixWarning) {
        mismatchNotes.push(`catalog adds combination suffix (${extraComboSuffixes.map((s) => `-${s}`).join(', ')})`);
      }
      if (checks.strength_match === 'mismatch') mismatchNotes.push('strength differs from catalog entry');
      if (hasUnverifiedUnit) mismatchNotes.push('strength unit could not be confirmed against catalog entry');
      if (checks.release_suffix_match === 'mismatch') mismatchNotes.push('release suffix (e.g., SR/XR/DT) differs');
      if (checks.dosage_form_match === 'mismatch') mismatchNotes.push('dosage form differs');

      const uncertainArr = Array.from(uncertainSet);
      const dosageVal = rawMed.dosage || 'Not specified';
      const rawStatus = this.deriveUserStatus({
        userConfirmed: false,
        confidenceLevel,
        ocrConf,
        matchStage: localResult.stage,
        dosage: dosageVal,
        uncertainFields: uncertainArr,
        checks,
      });
      const userStatus: MedicineUserStatus =
        !isExactBrand || hasCheckMismatch || hasAltBrands
          ? rawStatus === 'Strength mismatch' || rawStatus === 'Uncertain OCR'
            ? rawStatus
            : 'Needs confirmation'
          : rawStatus;

      const safetyNote =
        mismatchNotes.length > 0
          ? `Caution: ${mismatchNotes.join('; ')}. Confirm the exact medicine, strength, and formulation with your pharmacist before taking.`
          : confidenceLevel === 'GREEN'
            ? 'Exact match found in the local Indian medicine catalog. Still requires your or a pharmacist’s confirmation before relying on it.'
            : localResult.stage === 'fuzzy'
              ? 'Needs confirmation — partial match only. Compare against the original scanned name and confirm with your pharmacist.'
              : localResult.stage === 'ingredient'
                ? 'Needs confirmation — matched by active ingredient. Confirm the exact prescribed brand and strength with your pharmacist.'
                : 'Unclear handwriting or uncertain reading detected — confirm the exact medicine name and strength with a pharmacist before taking.';

      return {
        brand_name_raw: fullBrandRaw,
        brand_name_original: rawMed.brand_name_original,
        alternative_brands: altBrandsField,
        normalized_name: normalized,
        matched_brand_name: match.brand_name,
        generic_name: match.generic_name,
        manufacturer: match.manufacturer,
        dosage_form: match.dosage_form,
        dosage_form_raw: rawMed.dosage_form_raw,
        pack_size: match.pack_size,
        therapeutic_class: match.therapeutic_class,
        active_ingredients: ingredients,
        verification_source: 'local_catalog',
        sources_checked: [...sourcesChecked],
        dosage: dosageVal,
        strength: effectiveStrength,
        frequency: rawMed.frequency || 'Not specified',
        duration: rawMed.duration || 'Not specified',
        total_quantity: totalQuantityVal,
        ocr_confidence: ocrConf,
        ocr_confidence_source: ocrConfSource,
        uncertain_fields: uncertainArr,
        user_confirmed: false,
        original_ocr_snapshot: initialSnapshot,
        user_status: userStatus,
        matched_region_index: rawMed.matched_region_index ?? null,
        verification_checks: checks,
        match_score: localResult.score,
        match_stage: localResult.stage,
        confidence_level: confidenceLevel,
        safety_note: safetyNote,
        is_discontinued: Boolean(match.is_discontinued),
        extra_combo_suffixes: extraComboSuffixes.length > 0 ? extraComboSuffixes : undefined,
        variant_suffix_warning: variantSuffixWarning,
        match_trace: buildTrace('local_catalog'),
        alternatives:
          isExactBrand && !hasUncertainBrand && !hasCheckMismatch
            ? []
            : localResult.alternatives,
      };
    }

    // Skip fallback lookups if OCR explicitly marks handwriting illegible (< 0.25) or literal "[unclear]"
    if (!isUnclearPlaceholder && (ocrConf === null || ocrConf >= 0.25) && normalized.length >= 3) {
      // Stage C — Last-resort Gemini AI Reference (always "Needs confirmation", excluded from verified safety coverage)
      sourcesChecked.push('ai_fallback');
      const aiFallback = await lookupMedicineViaAiFallback(normalized, matchTargetBrand);
      if (aiFallback) {
        const checks = this.evaluateVerificationChecks(
          effectiveRawForMatch,
          aiFallback.canonical_name,
          undefined,
          aiFallback.generic_name,
          aiFallback.dosage_form,
        );
        const dosageVal = rawMed.dosage || 'Not specified';
        const uncertainArr = rawMed.uncertain_fields ?? [];
        return {
          brand_name_raw: fullBrandRaw,
          brand_name_original: rawMed.brand_name_original,
          alternative_brands: altBrandsField,
          normalized_name: normalized,
          matched_brand_name: aiFallback.canonical_name,
          generic_name: aiFallback.generic_name,
          manufacturer: null,
          dosage_form: aiFallback.dosage_form,
          dosage_form_raw: rawMed.dosage_form_raw,
          pack_size: null,
          therapeutic_class: aiFallback.therapeutic_class,
          active_ingredients: aiFallback.active_ingredients.map(canonicalizeIngredient),
          verification_source: 'ai_fallback',
          sources_checked: [...sourcesChecked],
          dosage: dosageVal,
          strength: effectiveStrength,
          frequency: rawMed.frequency || 'Not specified',
          duration: rawMed.duration || 'Not specified',
          total_quantity: totalQuantityVal,
          ocr_confidence: ocrConf,
          ocr_confidence_source: ocrConfSource,
          uncertain_fields: uncertainArr,
          user_confirmed: false,
          original_ocr_snapshot: initialSnapshot,
          user_status: 'Needs confirmation',
          matched_region_index: rawMed.matched_region_index ?? null,
          verification_checks: checks,
          match_score: Math.round(Math.min(82, Math.max(66, aiFallback.confidence * 85))),
          match_stage: 'ai_fallback',
          confidence_level: 'YELLOW',
          safety_note:
            'Needs confirmation: suggested via AI reference only (not found in DrugDB or local catalog). Verify the exact medicine and ingredients with your pharmacist.',
          match_trace: buildTrace('ai_fallback'),
          alternatives: localResult.alternatives,
        };
      }
    }

    // All stages failed or handwriting illegible -> RED (Unverified)
    // Preserve top fuzzy candidate as an unapproved alternative only (never as matched_brand_name).
    const redAlternatives = (() => {
      const list = [...localResult.alternatives];
      if (localResult.match && localResult.score >= 55) {
        const exists = list.some((a) => a.brand_name === localResult.match!.brand_name);
        if (!exists) {
          list.unshift({
            brand_name: localResult.match.brand_name,
            match_score: localResult.score,
            generic_name: localResult.match.generic_name,
          });
        }
      }
      return list.slice(0, 4);
    })();
    return {
      brand_name_raw: fullBrandRaw,
      brand_name_original: rawMed.brand_name_original,
      alternative_brands: altBrandsField,
      normalized_name: normalized,
      matched_brand_name: null,
      generic_name: null,
      manufacturer: null,
      dosage_form: null,
      dosage_form_raw: rawMed.dosage_form_raw,
      pack_size: null,
      therapeutic_class: null,
      active_ingredients: [],
      verification_source: 'unverified',
      sources_checked: [...sourcesChecked],
      dosage: rawMed.dosage || 'Not specified',
      strength: effectiveStrength,
      frequency: rawMed.frequency || 'Not specified',
      duration: rawMed.duration || 'Not specified',
      total_quantity: totalQuantityVal,
      ocr_confidence: ocrConf,
      ocr_confidence_source: ocrConfSource,
      uncertain_fields: rawMed.uncertain_fields,
      user_confirmed: false,
      original_ocr_snapshot: initialSnapshot,
      user_status: 'Medicine not identified',
      matched_region_index: rawMed.matched_region_index ?? null,
      match_score: localResult.score,
      match_stage: 'none',
      confidence_level: 'RED',
      safety_note:
        'Medicine could not be identified confidently across DrugDB, the local catalog, or AI reference. Ask a pharmacist or prescribing doctor to verify this line.',
      match_trace: buildTrace('unverified'),
      alternatives: redAlternatives,
    };
  }

  public async verifyAndAnalyze(params: {
    extracted: ExtractedMedicine[];
    document_type: string;
    detected_language?: string;
    doctor_notes: string;
    doctor_notes_original?: string;
    source_mode: 'image_ocr' | 'manual';
    source_filename?: string;
    ocr_model_used?: string;
    preprocessing?: PrescriptionAnalysisResponse['preprocessing'];
    startedAtMs: number;
  }): Promise<PrescriptionAnalysisResponse> {
    // Run all medicines through the multi-source pipeline in parallel
    const verified = await Promise.all(
      params.extracted.map((rawMed) => this.verifySingleMedicine(rawMed)),
    );

    // Ensure every returned medicine has honest user_status and ocr_confidence_source
    for (const m of verified) {
      if (!m.user_status) {
        m.user_status = this.deriveUserStatus({
          userConfirmed: m.user_confirmed,
          confidenceLevel: m.confidence_level,
          ocrConf: m.ocr_confidence,
          matchStage: m.match_stage,
          dosage: m.dosage,
          uncertainFields: m.uncertain_fields ?? [],
          checks: m.verification_checks,
        });
      }
      if (!m.ocr_confidence_source) {
        m.ocr_confidence_source = m.ocr_confidence !== null ? 'vision_estimate' : 'unavailable';
      }
    }

    // Deterministic safety checks + batched plain-language Uses & Effects (strictly skips RED)
    const safetyWarnings = this.runSafetyChecks(verified);
    const rawEnriched = await enrichMedicinesWithPatientInfo(verified);
    // Preserve authoritative DrugDB clinical descriptions & side effects when already loaded
    const enrichedMedicines = rawEnriched.map((m, i) => {
      const orig = verified[i];
      if (!orig || orig.verification_source !== 'drugdb') return m;
      return {
        ...m,
        about_medicine: orig.about_medicine ?? m.about_medicine,
        how_it_works: orig.how_it_works || m.how_it_works,
        common_side_effects:
          orig.common_side_effects && orig.common_side_effects.length > 0
            ? orig.common_side_effects
            : m.common_side_effects,
        used_for:
          m.used_for && m.used_for.length > 0
            ? m.used_for
            : orig.used_for,
      };
    });

    const isReliablyVerified = (m: VerifiedMedicine) =>
      m.confidence_level !== 'RED' &&
      m.verification_source !== 'ai_fallback' &&
      Boolean(m.matched_brand_name) &&
      m.active_ingredients.length > 0;

    const checkedMedicines = enrichedMedicines
      .filter(isReliablyVerified)
      .map((m) => m.matched_brand_name as string);
    const uncheckedMedicines = enrichedMedicines
      .filter((m) => !isReliablyVerified(m))
      .map((m) => m.brand_name_raw);

    // Aggregate ordered list of all data sources consulted in this analysis
    const orderedSources: DataSourceKey[] = [
      'drugdb',
      'local_catalog',
      'ai_fallback',
    ];
    const consultedSet = new Set<DataSourceKey>();
    for (const m of verified) {
      for (const s of m.sources_checked ?? []) {
        consultedSet.add(s);
      }
    }
    if (consultedSet.size === 0) consultedSet.add('drugdb');
    const dataSourcesChecked = orderedSources.filter((k) => consultedSet.has(k));

    const summary: AnalysisSummary = {
      total: verified.length,
      green_count: verified.filter((m) => m.confidence_level === 'GREEN').length,
      yellow_count: verified.filter((m) => m.confidence_level === 'YELLOW').length,
      red_count: verified.filter((m) => m.confidence_level === 'RED').length,
      high_warning_count: safetyWarnings.filter((w) => w.severity === 'HIGH').length,
      moderate_warning_count: safetyWarnings.filter((w) => w.severity === 'MODERATE').length,
    };

    return {
      analysis_id: `rx_${crypto.randomBytes(6).toString('hex')}`,
      created_at: new Date().toISOString(),
      source_mode: params.source_mode,
      source_filename: params.source_filename,
      document_type: params.document_type || 'Outpatient Prescription',
      detected_language: params.detected_language,
      active_language: 'en',
      doctor_notes: params.doctor_notes || '',
      doctor_notes_original: params.doctor_notes_original,
      medicines: enrichedMedicines,
      safety_warnings: safetyWarnings,
      safety_coverage: {
        checked_medicines: checkedMedicines,
        unchecked_medicines: uncheckedMedicines,
      },
      summary,
      data_sources_checked: dataSourcesChecked,
      ocr_model_used: params.ocr_model_used,
      preprocessing: params.preprocessing,
      processing_ms: Date.now() - params.startedAtMs,
      catalog_size: this.items.length,
      disclaimer:
        'MedGuard AI is an informational verification aid and does not replace a licensed doctor or pharmacist. Absence of a detected interaction does not guarantee safety. Never start, stop, or change medicines based solely on this tool.',
    };
  }

  private runSafetyChecks(medicines: VerifiedMedicine[]): SafetyWarning[] {
    const warnings: SafetyWarning[] = [];
    const ingredientToBrands = new Map<string, Set<string>>();
    const allPresentIngredients = new Set<string>();

    for (const med of medicines) {
      if (med.confidence_level === 'RED' || !med.matched_brand_name) continue;
      for (const ing of med.active_ingredients) {
        const canonical = canonicalizeIngredient(ing);
        allPresentIngredients.add(canonical);
        let brands = ingredientToBrands.get(canonical);
        if (!brands) {
          brands = new Set<string>();
          ingredientToBrands.set(canonical, brands);
        }
        brands.add(med.matched_brand_name);
      }
    }

    // 1. Duplicate Active Ingredient Check
    for (const [ingredient, brandSet] of ingredientToBrands.entries()) {
      if (brandSet.size > 1) {
        const brands = Array.from(brandSet);
        const displayIng = ingredient.charAt(0).toUpperCase() + ingredient.slice(1);
        const liverNote =
          ingredient === 'paracetamol'
            ? ' Exceeding 4 g/day of paracetamol across combined products risks serious liver injury.'
            : '';

        warnings.push({
          id: `dup_${ingredient.replace(/\s+/g, '_')}`,
          category: 'DUPLICATE_INGREDIENT',
          severity: 'HIGH',
          title: `Duplicate active ingredient: ${displayIng}`,
          description: `${brands.join(' and ')} both contain ${displayIng}. Taking both as prescribed could result in an accidental double dose.${liverNote}`,
          involved_medicines: brands,
          active_ingredients: [ingredient],
          recommendation: `Confirm total daily ${displayIng} dose with your pharmacist or prescribing doctor before taking both medicines.`,
          evidence_level: 'ESTABLISHED_CLINICAL',
          source_reference: 'Ingredient Composition Matching (Deterministic Rule)',
        });
      }
    }

    // 2. Drug-Drug Interaction Check
    for (const rule of KNOWN_INTERACTION_RULES) {
      const [a, b] = rule.pair;
      if (allPresentIngredients.has(a) && allPresentIngredients.has(b)) {
        const brandsA = Array.from(ingredientToBrands.get(a) ?? []);
        const brandsB = Array.from(ingredientToBrands.get(b) ?? []);
        const involved = Array.from(new Set([...brandsA, ...brandsB]));

        warnings.push({
          id: `int_${a.replace(/\s+/g, '_')}_${b.replace(/\s+/g, '_')}`,
          category: 'DRUG_INTERACTION',
          severity: rule.severity,
          title: rule.title,
          description: `${rule.description} Flagged pair: ${a} (${brandsA.join(', ')}) + ${b} (${brandsB.join(', ')}).`,
          involved_medicines: involved,
          active_ingredients: [a, b],
          recommendation: rule.recommendation,
          evidence_level: rule.evidence_level,
          source_reference: rule.source_reference,
        });
      }
    }

    // 3. Duplicate Therapeutic Class advisory (only if not already covered by an NSAID interaction rule)
    const hasNsaidInteraction = warnings.some(
      (w) => w.category === 'DRUG_INTERACTION' && w.title.toLowerCase().includes('nsaid'),
    );
    for (const check of DUPLICATE_CLASS_CHECKS) {
      if (check.classMatch === 'nsaid' && hasNsaidInteraction) continue;
      const matchingBrands = medicines
        .filter((m) => {
          if (m.confidence_level === 'RED' || !m.matched_brand_name) return false;
          if (m.therapeutic_class?.toLowerCase().includes(check.classMatch)) return true;
          if (check.classMatch === 'proton pump inhibitor') {
            return m.active_ingredients.some((ing) => PPI_INGREDIENTS.has(canonicalizeIngredient(ing)));
          }
          if (check.classMatch === 'nsaid') {
            return m.active_ingredients.some((ing) => NSAID_INGREDIENTS.has(canonicalizeIngredient(ing)));
          }
          return false;
        })
        .map((m) => m.matched_brand_name as string);
      const uniqueBrands = Array.from(new Set(matchingBrands));
      if (uniqueBrands.length > 1) {
        warnings.push({
          id: `cls_${check.classMatch.replace(/\s+/g, '_')}`,
          category: 'THERAPEUTIC_CLASS_DUPLICATE',
          severity: 'MODERATE',
          title: check.label,
          description: `${uniqueBrands.join(' and ')} belong to the same therapeutic class (${check.classMatch}).`,
          involved_medicines: uniqueBrands,
          active_ingredients: [],
          recommendation: check.recommendation,
          evidence_level: 'MODERATE_CLINICAL',
          source_reference: 'Therapeutic Class Grouping (Deterministic Rule)',
        });
      }
    }

    // Sort HIGH severity first
    warnings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'HIGH' ? -1 : 1));
    return warnings;
  }
}

export const medicineCatalogEngine = new MedicineCatalogEngine();
