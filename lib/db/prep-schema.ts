// Drizzle schema for the SEPARATE `prep` Neon database (the data prep pipeline).
// This is NOT the platform database — it has its own DATABASE URL
// (PREP_DATABASE_URL), its own migrations folder (drizzle-prep/) and its own
// client (prep-client.ts). The Python worker reads/writes these tables but never
// runs migrations; this repo's Drizzle migrations are the single source of truth.
//
// There are no cross-database foreign keys: distributor_id, owner_id and
// source_program_id reference platform rows by id only (plain uuid columns).
// FKs between prep tables use thunks so declaration order doesn't matter.
//
// Tables mirror docs/PRD-data-prep.md "Data model". Piece 6 defines the schema;
// later pieces populate and drive it (settings/reference seed loader is Piece 8).

import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  doublePrecision,
  boolean,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ── Enums ──────────────────────────────────────────────────────────────────
export const prepToolEnum = pgEnum("prep_tool", ["client", "local_search", "vio", "merge"]);
export const prepRunStatusEnum = pgEnum("prep_run_status", ["pending", "running", "review", "complete", "failed", "canceled"]);
export const prepCompanyStateEnum = pgEnum("prep_company_state", ["in_progress", "ready", "exported", "held"]);
export const prepJobStatusEnum = pgEnum("prep_job_status", ["pending", "claimed", "running", "done", "failed"]);
export const prepSourceFileKindEnum = pgEnum("prep_source_file_kind", ["client", "vio", "platform_export", "import_ready"]);
export const prepInputLabelEnum = pgEnum("prep_input_label", ["platform", "client", "local_search", "vio"]);
export const prepFieldSourceEnum = pgEnum("prep_field_source", ["platform", "client", "vio", "places", "address_check", "website", "website_ai", "manual"]);
export const prepReviewQueueEnum = pgEnum("prep_review_queue", ["M1", "M2", "M3", "M4", "M5", "M6"]);
export const prepReviewStatusEnum = pgEnum("prep_review_status", ["open", "resolved", "skipped"]);
export const prepDecisionTypeEnum = pgEnum("prep_decision_type", ["match", "no_match", "correction", "exclude", "same_as"]);

const now = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ── 1. Runs and uploads ──────────────────────────────────────────────────────
export const prepRuns = pgTable(
  "prep_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id").notNull(),
    tool: prepToolEnum("tool").notNull(),
    name: text("name"), // operator-given label, e.g. "PTC customer data" / "PTC Discovery"
    status: prepRunStatusEnum("status").notNull().default("pending"),
    selectedIndustries: jsonb("selected_industries"), // string[]
    targetStates: jsonb("target_states"), // string[] of 1-2 state codes; Places hits outside them are never used
    centerCity: text("center_city"), // local search: operator-entered city; worker geocodes it
    centerLat: doublePrecision("center_lat"), // filled by the worker from center_city (or set directly)
    centerLng: doublePrecision("center_lng"),
    radiusMeters: integer("radius_meters"),
    settingsVersionId: uuid("settings_version_id"),
    startedBy: uuid("started_by"), // platform user id
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: now(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_runs_distributor_idx").on(t.distributorId), index("prep_runs_status_idx").on(t.status)],
);

export const prepSourceFiles = pgTable(
  "prep_source_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").references(() => prepRuns.id),
    distributorId: uuid("distributor_id").notNull(),
    kind: prepSourceFileKindEnum("kind").notNull(),
    storagePath: text("storage_path"),
    content: text("content"), // dev: raw upload bytes, base64 (VIO xlsx); blob backend later
    filename: text("filename"),
    headers: jsonb("headers"), // ordered column headers as uploaded (string[])
    rowCount: integer("row_count"),
    mappingTemplateId: uuid("mapping_template_id"),
    createdAt: now(),
  },
  (t) => [index("prep_source_files_run_idx").on(t.runId)],
);

export const prepMergeInputs = pgTable("prep_merge_inputs", {
  id: uuid("id").primaryKey().defaultRandom(),
  mergeRunId: uuid("merge_run_id").notNull().references(() => prepRuns.id),
  inputRunId: uuid("input_run_id").references(() => prepRuns.id),
  sourceFileId: uuid("source_file_id").references(() => prepSourceFiles.id),
  label: prepInputLabelEnum("label").notNull(),
  createdAt: now(),
});

export const prepMappingTemplates = pgTable(
  "prep_mapping_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id").notNull(),
    kind: prepSourceFileKindEnum("kind").notNull(),
    version: integer("version").notNull().default(1),
    columnMap: jsonb("column_map").notNull(),
    statusMap: jsonb("status_map"),
    ownerMap: jsonb("owner_map"),
    createdAt: now(),
  },
  (t) => [index("prep_mapping_templates_distributor_idx").on(t.distributorId)],
);

export const prepRawRows = pgTable(
  "prep_raw_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceFileId: uuid("source_file_id").notNull().references(() => prepSourceFiles.id),
    rowNumber: integer("row_number").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [index("prep_raw_rows_file_idx").on(t.sourceFileId)],
);

// ── 2. Records and companies ─────────────────────────────────────────────────
export const prepSourceRecords = pgTable(
  "prep_source_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    distributorId: uuid("distributor_id").notNull(),
    label: prepInputLabelEnum("label"),
    companyIdIn: text("company_id_in"), // platform or earlier id, if any
    name: text("name"),
    street: text("street"),
    unit: text("unit"),
    city: text("city"),
    state: text("state"),
    zip5: text("zip5"),
    phone: text("phone"),
    website: text("website"),
    rootDomain: text("root_domain"),
    websiteStatus: text("website_status"),
    placeId: text("place_id"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    industry: text("industry"),
    rdi: text("rdi"), // residential/commercial delivery indicator
    multiUnit: boolean("multi_unit"),
    addressStatus: text("address_status"), // SH-3 check: valid / undeliverable / no_match
    // Website-as-source-of-truth for address/phone: where the final values came
    // from (google / website / website_nearest), and the original Google listing
    // values kept as a guide + audit trail.
    contactSource: text("contact_source"),
    googleContact: jsonb("google_contact"),
    status: text("status"),
    ownerId: uuid("owner_id"),
    totalVehicles: integer("total_vehicles"),
    truckCount: integer("truck_count"),
    vanCount: integer("van_count"),
    fleetText: text("fleet_text"), // VIO fleet description (VP-5)
    nameTruncated: boolean("name_truncated").notNull().default(false), // VP-6 30-char cutoff
    entityFlag: text("entity_flag"), // VIO entity check (VP-4/M3): person/holding_company/lessor_or_dealer/null
    industryStatus: text("industry_status"), // VP-3: '' processed, 'industry not selected' set aside
    sourceProgramId: uuid("source_program_id"),
    // Client data processor (CP): the rep's email resolved at mapping time (the
    // worker has no platform DB) and the client's program code, both carried to
    // the export. secondary_values keeps CP-2 provenance: which fields the client
    // supplied ("client_fields") and the Google/website values seen for them.
    ownerEmail: text("owner_email"),
    programCode: text("program_code"),
    secondaryValues: jsonb("secondary_values"),
    sic: text("sic"),
    reviewCount: integer("review_count").notNull().default(0),
    createdAt: now(),
  },
  (t) => [index("prep_source_records_run_idx").on(t.runId), index("prep_source_records_distributor_idx").on(t.distributorId)],
);

export const prepCompanies = pgTable(
  "prep_companies",
  {
    id: uuid("id").primaryKey().defaultRandom(), // the pipeline's company ID
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    distributorId: uuid("distributor_id").notNull(),
    name: text("name"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    zip5: text("zip5"),
    phone: text("phone"),
    email: text("email"),
    website: text("website"),
    rootDomain: text("root_domain"),
    placeId: text("place_id"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    industry: text("industry"),
    totalVehicles: integer("total_vehicles"),
    truckCount: integer("truck_count"),
    vanCount: integer("van_count"),
    fleetText: text("fleet_text"), // VIO fleet description → output fleet_mix (VP-5)
    status: text("status"), // customer / prospect (import status)
    ownerId: uuid("owner_id"),
    ownerEmail: text("owner_email"), // CP: export owner_email (resolved from the client file)
    programCode: text("program_code"), // CP: export program_code (client file)
    sourceProgramId: uuid("source_program_id"),
    excludedFromCohort: boolean("excluded_from_cohort").notNull().default(false),
    identityStatus: text("identity_status"),
    priorityScore: integer("priority_score"), // 1–5
    prioritySignals: jsonb("priority_signals"),
    priorityExplanation: text("priority_explanation"),
    // Pipeline lifecycle; DB column "pipeline_state" so it never collides with
    // the address "state" (2-letter US state) column above.
    pipelineState: prepCompanyStateEnum("pipeline_state").notNull().default("in_progress"),
    holdReason: text("hold_reason"),
    settingsVersionId: uuid("settings_version_id"),
    locked: boolean("locked").notNull().default(false),
    createdAt: now(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_companies_run_idx").on(t.runId), index("prep_companies_distributor_idx").on(t.distributorId)],
);

export const prepCompanyLinks = pgTable(
  "prep_company_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => prepCompanies.id),
    sourceRecordId: uuid("source_record_id").notNull().references(() => prepSourceRecords.id),
    score: doublePrecision("score"),
    signals: jsonb("signals"),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: now(),
  },
  (t) => [index("prep_company_links_company_idx").on(t.companyId)],
);

export const prepFieldValues = pgTable(
  "prep_field_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => prepCompanies.id),
    field: text("field").notNull(),
    value: text("value"),
    source: prepFieldSourceEnum("source").notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }),
    selected: boolean("selected").notNull().default(false),
    createdAt: now(),
  },
  (t) => [index("prep_field_values_company_idx").on(t.companyId)],
);

export const prepContacts = pgTable(
  "prep_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null until company assembly (SH-10/LS): SH-9 extracts per source record and
    // links to a company later. One of companyId / sourceRecordId is always set.
    companyId: uuid("company_id").references(() => prepCompanies.id),
    sourceRecordId: uuid("source_record_id").references(() => prepSourceRecords.id),
    firstName: text("first_name"),
    lastName: text("last_name"),
    title: text("title"),
    email: text("email"),
    phone: text("phone"),
    roleCategory: text("role_category"),
    currentStatus: text("current_status"),
    source: text("source"),
    isSuggestedDecisionMaker: boolean("is_suggested_decision_maker").notNull().default(false),
    evidenceUrl: text("evidence_url"),
    createdAt: now(),
  },
  (t) => [
    index("prep_contacts_company_idx").on(t.companyId),
    index("prep_contacts_source_record_idx").on(t.sourceRecordId),
  ],
);

// ── 3. Review and decisions ──────────────────────────────────────────────────
export const prepReviewItems = pgTable(
  "prep_review_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    distributorId: uuid("distributor_id").notNull(),
    queue: prepReviewQueueEnum("queue").notNull(),
    companyIds: jsonb("company_ids"), // uuid[]
    payload: jsonb("payload"),
    status: prepReviewStatusEnum("status").notNull().default("open"),
    resolvedBy: uuid("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: now(),
  },
  (t) => [index("prep_review_items_run_queue_idx").on(t.runId, t.queue), index("prep_review_items_status_idx").on(t.status)],
);

export const prepDecisions = pgTable(
  "prep_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id").notNull(),
    type: prepDecisionTypeEnum("type").notNull(),
    subjectIds: jsonb("subject_ids"),
    field: text("field"),
    value: text("value"),
    reasonCode: text("reason_code"),
    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_decisions_distributor_idx").on(t.distributorId)],
);

// ── 4. Google and web ────────────────────────────────────────────────────────
export const prepSearchLog = pgTable(
  "prep_search_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    keyword: text("keyword"),
    area: text("area"),
    round: integer("round"),
    resultsCount: integer("results_count"),
    newPlaceIds: integer("new_place_ids"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_search_log_run_idx").on(t.runId)],
);

export const prepWebPages = pgTable(
  "prep_web_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rootDomain: text("root_domain").notNull(),
    url: text("url").notNull(),
    pageType: text("page_type"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    contentHash: text("content_hash"),
    storagePath: text("storage_path"),
    // Extracted visible text (dev store; a blob backend can replace this later,
    // with storage_path pointing to the object and content left null).
    content: text("content"),
    rendered: boolean("rendered").notNull().default(false),
    createdAt: now(),
  },
  (t) => [uniqueIndex("prep_web_pages_url_uq").on(t.url), index("prep_web_pages_domain_idx").on(t.rootDomain)],
);

export const prepAiCalls = pgTable(
  "prep_ai_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").references(() => prepRuns.id),
    companyId: uuid("company_id").references(() => prepCompanies.id),
    purpose: text("purpose"),
    model: text("model"),
    tokens: integer("tokens"),
    cost: doublePrecision("cost"),
    result: jsonb("result"),
    calledAt: timestamp("called_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_ai_calls_run_idx").on(t.runId)],
);

// ── 5. Settings and reference lists (versioned) ──────────────────────────────
// Headers here; the seed loader that populates them is Piece 8.
export const prepSettingsVersions = pgTable("prep_settings_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  version: integer("version").notNull(),
  label: text("label"),
  data: jsonb("data").notNull(), // thresholds, bands, cut-offs, intervals
  createdBy: uuid("created_by"),
  createdAt: now(),
});

// Each reference row belongs to a settings version (ST-1) so lists are versioned.
const refVersion = () => uuid("settings_version_id").notNull().references(() => prepSettingsVersions.id);

export const prepIndustries = pgTable(
  "prep_industries",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), name: text("name").notNull() },
  (t) => [index("prep_industries_version_idx").on(t.settingsVersionId)],
);

export const prepSicMappings = pgTable(
  "prep_sic_mappings",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), sic: text("sic").notNull(), industry: text("industry").notNull() },
  (t) => [index("prep_sic_mappings_version_idx").on(t.settingsVersionId)],
);

export const prepPlaceTypeMappings = pgTable(
  "prep_place_type_mappings",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), placeType: text("place_type").notNull(), industry: text("industry") }, // industry null ⇒ "exclude"
  (t) => [index("prep_place_type_mappings_version_idx").on(t.settingsVersionId)],
);

export const prepIndustryKeywords = pgTable(
  "prep_industry_keywords",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), industry: text("industry").notNull(), keyword: text("keyword").notNull() },
  (t) => [index("prep_industry_keywords_version_idx").on(t.settingsVersionId)],
);

export const prepHeaderSynonyms = pgTable(
  "prep_header_synonyms",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), field: text("field").notNull(), synonym: text("synonym").notNull() },
  (t) => [index("prep_header_synonyms_version_idx").on(t.settingsVersionId)],
);

export const prepPageKeywords = pgTable(
  "prep_page_keywords",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), pageType: text("page_type").notNull(), keyword: text("keyword").notNull() },
  (t) => [index("prep_page_keywords_version_idx").on(t.settingsVersionId)],
);

export const prepNameWords = pgTable(
  "prep_name_words",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), word: text("word").notNull(), expansion: text("expansion") }, // generic trade word / abbreviation
  (t) => [index("prep_name_words_version_idx").on(t.settingsVersionId)],
);

export const prepServiceLists = pgTable(
  "prep_service_lists",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), industry: text("industry").notNull(), service: text("service").notNull() },
  (t) => [index("prep_service_lists_version_idx").on(t.settingsVersionId)],
);

export const prepFreeMailDomains = pgTable(
  "prep_free_mail_domains",
  { id: uuid("id").primaryKey().defaultRandom(), settingsVersionId: refVersion(), domain: text("domain").notNull() },
  (t) => [index("prep_free_mail_domains_version_idx").on(t.settingsVersionId)],
);

// Shared confirmed phones/domains are decisions, not version-scoped reference.
export const prepSharedIdentifiers = pgTable(
  "prep_shared_identifiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id"),
    kind: text("kind").notNull(), // "phone" | "domain"
    value: text("value").notNull(),
    note: text("note"),
    createdAt: now(),
  },
  (t) => [index("prep_shared_identifiers_value_idx").on(t.value)],
);

// ── 6. Export ────────────────────────────────────────────────────────────────
export const prepExportBatches = pgTable(
  "prep_export_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    distributorId: uuid("distributor_id").notNull(),
    filter: jsonb("filter"),
    recordCount: integer("record_count"),
    checksResult: jsonb("checks_result"),
    files: jsonb("files"), // {companies: path, contacts: path}
    exportedBy: uuid("exported_by"),
    exportedAt: timestamp("exported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prep_export_batches_run_idx").on(t.runId)],
);

export const prepExportRows = pgTable(
  "prep_export_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id").notNull().references(() => prepExportBatches.id),
    companyId: uuid("company_id").references(() => prepCompanies.id),
    row: jsonb("row").notNull(),
  },
  (t) => [index("prep_export_rows_batch_idx").on(t.batchId)],
);

// ── Job queue + timings ──────────────────────────────────────────────────────
// Each tool run is split into stage jobs over record batches. The worker claims
// pending jobs with SELECT … FOR UPDATE SKIP LOCKED. A failed batch retries
// without redoing finished batches.
export const prepJobs = pgTable(
  "prep_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    stage: text("stage").notNull(),
    batchKey: text("batch_key"),
    status: prepJobStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    payload: jsonb("payload"),
    error: text("error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    recordCount: integer("record_count"),
    createdAt: now(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Claim order: pending jobs oldest-first. Index supports the SKIP LOCKED scan.
  (t) => [index("prep_jobs_claim_idx").on(t.status, t.createdAt), index("prep_jobs_run_idx").on(t.runId)],
);

export const prepJobTimings = pgTable(
  "prep_job_timings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull().references(() => prepRuns.id),
    jobId: uuid("job_id").references(() => prepJobs.id),
    stage: text("stage").notNull(),
    recordCount: integer("record_count"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: now(),
  },
  (t) => [index("prep_job_timings_run_idx").on(t.runId)],
);
