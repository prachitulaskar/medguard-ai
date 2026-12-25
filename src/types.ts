export type ConfidenceLevel = 'GREEN' | 'YELLOW' | 'RED';

export type VerificationSource =
  | 'drugdb'
  | 'local_catalog'
  | 'ai_fallback'
  | 'unverified';

export type DataSourceKey =
  | 'drugdb'
  | 'local_catalog'
  | 'ai_fallback';

export type MatchStage =
  | 'drugdb'
  | 'exact'
  | 'fuzzy'
  | 'ingredient'
  | 'ai_fallback'
  | 'none';

export type WarningSeverity = 'HIGH' | 'MODERATE';

export type WarningCategory =
  | 'DUPLICATE_INGREDIENT'
  | 'DRUG_INTERACTION'
  | 'THERAPEUTIC_CLASS_DUPLICATE';

export interface MedicineCatalogItem {
  id: number;
  brand_name: string;
  brand_name_lower: string;
  generic_name: string;
  active_ingredients: string; // pipe-separated lowercase normalized molecules
  dosage_form: string;
  pack_size: string;
  manufacturer: string;
  therapeutic_class: string;
  strength?: string;
  is_discontinued?: boolean;
  source_name?: string;
  source_url?: string;
  registry_id?: string;
  last_updated?: string;
}

export interface CroppedTextLine {
  line_id: number;
  bbox: { x: number; y: number; w: number; h: number };
  ink_ratio?: number;
  original_crop_data_url: string;
  processed_crop_data_url?: string;
  trocr_text: string;
  trocr_confidence: number; // Technical token-score estimate (0..1), NOT medical proof
  device?: string;
  truncated?: boolean;
  error?: string | null;
}

export interface PreprocessingReport {
  pipeline_used: 'opencv_trocr' | 'opencv_only' | 'gemini_vision_only';
  steps_applied: string[];
  warnings?: string[];
  skew_angle_deg: number;
  line_count: number;
  trocr_status: 'ready' | 'unavailable' | 'not_configured';
  trocr_device?: string;
  trocr_error?: string | null;
  preprocessed_preview_data_url?: string;
  overlay_preview_data_url?: string;
  lines: CroppedTextLine[];
}

export type VerificationCheckStatus = 'match' | 'mismatch' | 'unknown';

export interface MedicineVerificationChecks {
  strength_match: VerificationCheckStatus;
  dosage_form_match: VerificationCheckStatus;
  release_suffix_match: VerificationCheckStatus;
}

export type UncertainFieldName = 'brand_name' | 'strength' | 'dosage' | 'frequency' | 'duration';

export type MedicineUserStatus =
  | 'Verified by user'
  | 'Needs confirmation'
  | 'Uncertain OCR'
  | 'Catalogue match suggested'
  | 'Medicine not identified'
  | 'Strength mismatch'
  | 'Dosage information missing';

export interface OriginalOcrSnapshot {
  brand_name: string;
  strength?: string;
  dosage: string;
  frequency: string;
  duration?: string;
  total_quantity?: string;
  dosage_form?: string | null;
}

export interface ExtractedMedicine {
  brand_name_raw: string;
  brand_name_original?: string;
  alternative_brands?: string[];
  strength?: string;
  dosage_form_raw?: string;
  dosage: string;
  frequency: string;
  duration?: string;
  total_quantity?: string;
  ocr_confidence: number | null; // Null when reliable OCR confidence is unavailable
  ocr_confidence_source?: 'trocr' | 'vision_estimate' | 'unavailable';
  uncertain_fields?: UncertainFieldName[];
  matched_region_index?: number | null;
}

export interface PrescriptionExtractionResult {
  document_type: string;
  detected_language?: string;
  doctor_notes: string;
  doctor_notes_original?: string;
  ocr_model_used?: string;
  medicines: ExtractedMedicine[];
}

export interface MatchTraceCandidate {
  brand_name: string;
  generic_name: string;
  match_score: number;
  matched_on?: 'brand' | 'ingredient';
}

export interface MatchTraceInfo {
  raw_ocr_name: string;
  normalized_query: string;
  sources_checked: DataSourceKey[];
  matched_source: VerificationSource;
  top_candidates: MatchTraceCandidate[];
}

export interface VerifiedMedicine {
  brand_name_raw: string;
  brand_name_original?: string;
  alternative_brands?: string[];
  normalized_name?: string;
  matched_brand_name: string | null;
  generic_name: string | null;
  manufacturer: string | null;
  dosage_form: string | null;
  pack_size: string | null;
  therapeutic_class: string | null;
  active_ingredients: string[];
  verification_source: VerificationSource;
  sources_checked?: DataSourceKey[];
  dosage: string;
  dosage_form_raw?: string;
  strength?: string;
  frequency: string;
  duration?: string;
  total_quantity?: string;
  ocr_confidence: number | null; // Separate from match_score; null displays "Confidence unavailable"
  ocr_confidence_source?: 'trocr' | 'vision_estimate' | 'unavailable';
  uncertain_fields?: UncertainFieldName[];
  user_confirmed?: boolean;
  user_corrected?: boolean;
  audit_corrected_at?: string;
  original_ocr_snapshot?: OriginalOcrSnapshot;
  user_status?: MedicineUserStatus;
  matched_region_index?: number | null;
  verification_checks?: MedicineVerificationChecks;
  match_score: number; // 0 to 100
  match_stage: MatchStage;
  confidence_level: ConfidenceLevel;
  safety_note: string;
  review_required?: boolean;
  review_reasons?: string;
  is_discontinued?: boolean;
  extra_combo_suffixes?: string[];
  variant_suffix_warning?: string;
  match_trace?: MatchTraceInfo;
  used_for?: string[];
  how_it_works?: string | null;
  common_side_effects?: string[];
  when_to_seek_help?: string | null;
  image_url?: string | null;
  about_medicine?: string | null;
  drugdb_product_id?: string | null;
  mrp?: number | null;
  rx_required?: boolean | null;
  essential_medicine?: string | null;
  ceiling_price?: DrugDbCeilingPrice | null;
  drugdb_flags?: {
    fuzzy?: boolean;
    searched_as?: string | null;
    unit_ignored?: boolean;
    ignored?: string[];
  } | null;
  alternatives: Array<{
    brand_name: string;
    match_score: number;
    generic_name: string;
  }>;
}

export type InteractionEvidenceLevel =
  | 'ESTABLISHED_CLINICAL'
  | 'MODERATE_CLINICAL'
  | 'RESEARCH_ASSOCIATION';

export interface SafetyWarning {
  id: string;
  category: WarningCategory;
  severity: WarningSeverity;
  title: string;
  description: string;
  involved_medicines: string[];
  active_ingredients: string[];
  recommendation: string;
  evidence_level?: InteractionEvidenceLevel;
  source_reference?: string;
}

export interface AnalysisSummary {
  total: number;
  green_count: number;
  yellow_count: number;
  red_count: number;
  high_warning_count: number;
  moderate_warning_count: number;
}

export interface PrescriptionAnalysisResponse {
  analysis_id: string;
  created_at: string;
  source_mode: 'image_ocr' | 'manual';
  source_filename?: string;
  document_type: string;
  detected_language?: string;
  active_language?: string;
  doctor_notes: string;
  doctor_notes_original?: string;
  medicines: VerifiedMedicine[];
  safety_warnings: SafetyWarning[];
  safety_coverage?: {
    checked_medicines: string[];
    unchecked_medicines: string[];
  };
  summary: AnalysisSummary;
  data_sources_checked?: DataSourceKey[];
  ocr_model_used?: string;
  preprocessing?: PreprocessingReport;
  processing_ms: number;
  catalog_size: number;
  disclaimer: string;
}

export interface OcrEvaluationMedicinePair {
  name: string;
  dosage: string;
  strength?: string;
}

export interface OcrEvaluationRecord {
  id: string;
  recorded_at: string;
  reference_text: string;
  hypothesis_text: string;
  cer: number; // 0..1 (lower is better)
  wer: number; // 0..1 (lower is better)
  medicine_name_accuracy: number | null; // 0..1
  dosage_accuracy: number | null; // 0..1
  strength_accuracy?: number | null; // 0..1
  items_compared: number;
  pipeline_used?: 'opencv_trocr' | 'opencv_only' | 'gemini_vision_only';
  note?: string;
}

export interface OcrEvaluationSummary {
  total_runs: number;
  avg_cer: number;
  avg_wer: number;
  avg_medicine_name_accuracy: number | null;
  avg_dosage_accuracy: number | null;
  avg_strength_accuracy?: number | null;
  results: OcrEvaluationRecord[];
}

export interface CatalogStatsResponse {
  total_medicines: number;
  indexed_prefixes: number;
  interaction_rules: number;
  custom_imported: number;
  discontinued_count?: number;
  unique_manufacturers?: number;
  unique_ingredients?: number;
  source_counts?: Record<string, number>;
}

export interface DataQualityReport {
  generated_at: string;
  total_indexed_records: number;
  unique_brand_names: number;
  unique_normalized_names: number;
  duplicate_rows_skipped_on_load: number;
  duplicate_composition_conflicts: number;
  duplicate_discontinued_conflicts: number;
  missing_ingredient_count: number;
  missing_strength_count: number;
  missing_manufacturer_count: number;
  fallback_dosage_form_count: number;
  discontinued_count: number;
  unique_manufacturers: number;
  unique_base_ingredients: number;
  interaction_rules_total: number;
  interaction_rules_by_evidence: Record<InteractionEvidenceLevel, number>;
  source_counts: Array<{
    source_name: string;
    record_count: number;
    last_updated: string | null;
    access_type: 'bundled' | 'custom_import' | 'live_api';
  }>;
  disclaimer: string;
}

export interface CatalogSearchResponse {
  query: string;
  total_matches: number;
  items: Array<MedicineCatalogItem & { match_score: number; match_stage: 'exact' | 'fuzzy' }>;
}

export interface HistoryEntry {
  analysis: PrescriptionAnalysisResponse;
  image_preview?: string;
}

export interface AnakinStatusResponse {
  configured: boolean;
  endpoint: string;
  action: string;
  message: string;
}

export interface AnakinProductSummary {
  slug: string;
  name: string | null;
  manufacturer: string | null;
  composition: string | null;
  dosage_form: string | null;
  pack_size: string | null;
  mrp: string | number | null;
  discounted_price: string | number | null;
  discount_percent: string | number | null;
  rating: number | null;
  rating_count: number | null;
  prescription_required: boolean | null;
  description: string | null;
  images: string[];
  source_url: string | null;
  fetched_at: string;
  cached: boolean;
  raw_included: boolean;
  raw_truncated: boolean;
  raw: unknown;
}

export interface DrugDbStatusResponse {
  base_url: string;
  key_configured: boolean;
  mode: 'api_key' | 'public_no_key';
  message: string;
}

export interface DrugDbCeilingPrice {
  price: number;
  per: string;
  pack_price: number | null;
  currency: string;
  gst_included: boolean;
  medicine: string | null;
  as_listed: string | null;
  order: string | null;
  order_date: string | null;
  effective_from: string | null;
}

export interface DrugDbSearchItem {
  product_id: string;
  kind: string;
  name: string;
  composition: string | null;
  dosage_form: string | null;
  manufacturer: string | null;
  packaging: string | null;
  mrp: number | null;
  rx_required: boolean | null;
  image: string | null;
  essential_medicine: string | null;
  ceiling_price: DrugDbCeilingPrice | null;
  dosing_available: boolean | null;
}

export interface DrugDbSearchResponse {
  query: string;
  total: number;
  max_results: number | null;
  offset: number;
  limit: number;
  fuzzy: boolean;
  searched_as: string | null;
  unit_ignored: boolean;
  ignored: string[];
  limited_by_plan: string[];
  results: DrugDbSearchItem[];
}

export interface DrugDbProductDetail {
  product_id: string;
  kind: string;
  name: string;
  status: string | null;
  composition: string | null;
  dosage_form: string | null;
  manufacturer: string | null;
  packaging: string | null;
  pack_type: string | null;
  quantity: string | number | null;
  mrp: number | null;
  rx_required: boolean | null;
  country_of_origin: string | null;
  primary_use: string | null;
  essential_medicine: string | null;
  ceiling_price: DrugDbCeilingPrice | null;
  dosing_available: boolean | null;
  limited_by_plan: string[];
  image_urls: string[];
  details: Record<string, unknown> | null;
  cached: boolean;
  revalidated: boolean;
}

export interface DrugDbMatchResponse {
  [key: string]: unknown;
}

export interface DrugDbInteractionsResponse {
  [key: string]: unknown;
}

export type AuthProvider = 'email_password' | 'google' | 'both';

export type AccountStatus = 'active' | 'pending_verification' | 'suspended' | 'disabled';

export type UserGender = 'female' | 'male' | 'non_binary' | 'prefer_not_to_say';

export interface PublicUser {
  id: string | number;
  full_name: string;
  email: string;
  auth_provider: AuthProvider;
  is_email_verified: boolean;
  account_status: AccountStatus;
  created_at: string;
  updated_at: string;
}

export interface UserProfile {
  user_id: string | number;
  age: number | null;
  preferred_language: string | null;
  gender: UserGender | null;
  height_cm: number | null;
  weight_kg: number | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  onboarding_step: number;
  onboarding_completed: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProfileResponse {
  user: PublicUser;
  profile: UserProfile | null;
  onboarding_completed: boolean;
  onboarding_step: number;
}

export interface RegisterResponse {
  message: string;
  user: PublicUser;
  next_step: string;
  verification_email_sent?: boolean;
  onboarding_completed?: boolean;
  onboarding_step?: number;
}

export interface LoginResponse {
  message: string;
  user: PublicUser;
  auth_method: 'email_password' | 'google';
  profile?: UserProfile | null;
  onboarding_completed?: boolean;
  onboarding_step?: number;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: PublicUser | null;
  auth_method?: 'email_password' | 'google';
  profile?: UserProfile | null;
  onboarding_completed?: boolean;
  onboarding_step?: number;
}

export interface VerifyEmailResponse {
  message: string;
  user: PublicUser;
  profile?: UserProfile | null;
  onboarding_completed?: boolean;
  onboarding_step?: number;
}

export interface AuthConfigResponse {
  registration_enabled: boolean;
  smtp: {
    configured: boolean;
    provider_ready: boolean;
  };
  login_available: boolean;
  email_verification_available: boolean;
}

// -----------------------------------------------------------------------------
// Medicine Reminder System Types
// -----------------------------------------------------------------------------
export type RawFoodRelation =
  | 'before_food'
  | 'after_food'
  | 'with_food'
  | 'empty_stomach'
  | 'bedtime'
  | 'unspecified';

export type SelectedFoodPreference =
  | RawFoodRelation
  | 'none';

export type ReminderStatus = 'active' | 'paused' | 'completed';

export type ReminderLogStatus = 'taken' | 'snoozed' | 'missed' | 'skipped';

export interface DailyRoutine {
  wakeTime: string; // HH:MM
  breakfastTime: string; // HH:MM
  lunchTime: string; // HH:MM
  dinnerTime: string; // HH:MM
  sleepTime: string; // HH:MM
}

export interface ReminderSettings extends DailyRoutine {
  userId: string;
  notificationsEnabled: boolean;
  showMedicineNamesInNotifications: boolean; // Privacy default: false
  soundEnabled: boolean;
  defaultSnoozeMinutes: number; // 5..60
  missedGraceMinutes: number; // 15..240
  timezone: string;
  createdAt: string;
  updatedAt: string;
}

export interface MedicineReminder {
  reminderId: string; // <= 100 chars
  userId: string;
  sourceAnalysisId: string | null;
  // Immutable prescription record (locked on update in firestore.rules)
  medicineName: string;
  rawDosage: string;
  rawFrequency: string;
  rawDuration: string;
  rawTimingNote: string;
  rawFoodRelation: RawFoodRelation;
  needsClinicianConfirm: boolean;
  // Patient-selected reminder preferences (editable)
  selectedFoodPreference: SelectedFoodPreference;
  times: string[]; // HH:MM, unique, max 8
  daysOfWeek: number[]; // int 0..6 (0=Sun), unique, 1..7
  startDate: string; // YYYY-MM-DD (valid Gregorian calendar date 2000-2099)
  endDate: string | null; // YYYY-MM-DD | null
  enabled: boolean;
  isAsNeeded: boolean;
  patientReportedReviewConfirmed: boolean;
  patientReportedReviewAt: string | null;
  patientConfirmedAt: string;
  status: ReminderStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderLog {
  logId: string; // Deterministic: {reminderId}_{YYYYMMDD}_{HHMM}
  userId: string;
  reminderId: string;
  medicineName: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:MM
  status: ReminderLogStatus;
  actedAt: string;
  snoozedUntil: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderProposal {
  sourceAnalysisId: string | null;
  medicineName: string;
  rawDosage: string;
  rawFrequency: string;
  rawDuration: string;
  rawTimingNote: string;
  rawFoodRelation: RawFoodRelation;
  selectedFoodPreference: SelectedFoodPreference;
  proposedTimes: string[];
  daysOfWeek: number[];
  startDate: string;
  endDate: string | null;
  isAsNeeded: boolean;
  needsClinicianConfirm: boolean;
  reasons: string[];
}

export interface ScheduledDoseInstance {
  logId: string;
  reminder: MedicineReminder;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:MM
  scheduledAtMs: number;
  status: 'upcoming' | 'due' | 'snoozed' | 'taken' | 'skipped' | 'missed';
  log: ReminderLog | null;
}

