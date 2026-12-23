import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  boolean,
  numeric,
  doublePrecision,
  date,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

/**
 * Phase 1 foundation schema. Tenancy, users, sessions, companies and the audit
 * log — enough to enforce and prove tenant + manufacturer isolation. Later
 * phases add activity events, queues, opportunities/quotes, candidates, the
 * confirmed decision-maker, and import batches (see
 * BUILD_PLAN_architecture_and_security.md §4).
 *
 * Every tenant-owned table carries distributor_id. Manufacturer attribution
 * flows through company.source_program_id (immutable) so a VIO prospect that
 * later becomes a customer never widens manufacturer visibility (§8).
 */

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export const roleEnum = pgEnum("role", [
  "l2_admin",
  "manager",
  "rep",
  "mfr_regional",
  "mfr_leadership",
]);

export const accountStatusEnum = pgEnum("account_status", [
  "active",
  "paused",
  "disabled",
  // Distributor lifecycle: a newly provisioned distributor starts here until
  // its first import / go-live. (Not used for users.)
  "onboarding",
]);

export const companyStateEnum = pgEnum("company_state", [
  "prospect",
  "customer",
  "opp",
]);

export const suppressionEnum = pgEnum("suppression_kind", ["remove", "dnc"]);

// Where a company's record came from. Ranked local_search < vio < customer_data:
// a higher source takes a record over (the distributor's own customer data owns
// a company VIO also found), never the reverse. Manual entries are customer_data.
export const addressTypeEnum = pgEnum("address_type", ["residential", "commercial"]);

export const leadSourceEnum = pgEnum("lead_source", ["local_search", "vio", "customer_data"]);

// Who set a company's current follow-up date: the rep chose it, or the system
// assigned the outcome's default cadence. Both now live on followUpDate, so the
// source can't be inferred from which column is set.
export const followUpSourceEnum = pgEnum("follow_up_source", ["rep", "system"]);

export const verifyPurposeEnum = pgEnum("verify_purpose", [
  "rep_device_verify",
  "password_reset",
]);

export const importStatusEnum = pgEnum("import_status", ["committed", "rolled_back"]);

// How a rep touched a prospect, and what came of it. Outcomes drive the cadence
// engine (next-eligible date) and some lifecycle/suppression transitions; see
// lib/rep/outcomes.ts.
export const interactionChannelEnum = pgEnum("interaction_channel", [
  "call",
  "email",
  "text",
  "visit",
]);

export const interactionOutcomeEnum = pgEnum("interaction_outcome", [
  // Original placeholder set (kept so the enum change is purely additive).
  "connected",
  "left_message",
  "no_answer",
  "callback",
  "meeting_set",
  "not_interested",
  "do_not_contact",
  "bad_contact",
  // Canonical call outcomes from the design handoff (see lib/rep/outcomes.ts).
  "voicemail",
  "gatekeeper",
  "decision_maker",
  "wrong_number",
  "texted",
  "emailed",
]);

// ---------------------------------------------------------------------------
// Tenancy
// ---------------------------------------------------------------------------
export const distributor = pgTable(
  "distributor",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    primaryColor: text("primary_color").notNull().default("#c8102e"),
    // Secondary brand color (opportunity flags / warnings). Captured in
    // Branding; the app's accent-2 still uses the fixed design-system magenta
    // until wired, so this stores the admin's choice for later use.
    secondaryColor: text("secondary_color"),
    logoUrl: text("logo_url"),
    status: accountStatusEnum("status").notNull().default("active"),
    // cadence intervals, email schedule, leaderboard on/off, default targets
    settings: jsonb("settings").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("distributor_slug_uq").on(t.slug)],
);

export const manufacturer = pgTable("manufacturer", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  status: accountStatusEnum("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const manufacturerProgram = pgTable("manufacturer_program", {
  id: uuid("id").primaryKey().defaultRandom(),
  manufacturerId: uuid("manufacturer_id")
    .notNull()
    .references(() => manufacturer.id),
  name: text("name").notNull(),
  // Source/program code used in import files (CSV program_code) to attribute a
  // company to this program's VIO cohort (company.source_program_id).
  code: text("code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Users, sessions, verification tokens
// ---------------------------------------------------------------------------
export const user = pgTable(
  "app_user",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    // Display name (manager/rep/portal user). Reps imported before this was
    // added may be null; the UI falls back to the email.
    name: text("name"),
    role: roleEnum("role").notNull(),
    // null for L2 admins and manufacturer users
    distributorId: uuid("distributor_id").references(() => distributor.id),
    // null for L2 admins and distributor users
    manufacturerId: uuid("manufacturer_id").references(() => manufacturer.id),
    // reps and managers set a password from an emailed setup link; null until then
    passwordHash: text("password_hash"),
    status: accountStatusEnum("status").notNull().default("active"),
    dailyTarget: integer("daily_target"),
    dailyEmailEnabled: boolean("daily_email_enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // email is unique within a distributor; manufacturer/L2 users are scoped
    // separately in app logic. Partial-uniqueness is refined in a later phase.
    uniqueIndex("user_distributor_email_uq").on(t.distributorId, t.email),
    index("user_email_idx").on(t.email),
  ],
);

export const session = pgTable(
  "session",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    tokenHash: text("token_hash").notNull(),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("session_token_hash_uq").on(t.tokenHash),
    index("session_user_idx").on(t.userId),
  ],
);

export const emailVerificationToken = pgTable(
  "email_verification_token",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    tokenHash: text("token_hash").notNull(),
    purpose: verifyPurposeEnum("purpose").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("verify_token_hash_uq").on(t.tokenHash)],
);

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------
export const company = pgTable(
  "company",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    // Normalized registrable domain of `website` (e.g. "joesroofing.com"), the
    // dedupe identity for a company. Computed via lib/util/domain.ts on every
    // write; null when the company has no usable website. See the matcher in
    // lib/import/engine.ts for how imports resolve against it.
    rootDomain: text("root_domain"),

    name: text("name").notNull(),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    zip: text("zip"),
    // Residential / commercial for the street address: USPS (data prep) or set on
    // the company record. Null = unknown.
    addressType: addressTypeEnum("address_type"),
    website: text("website"),
    phone: text("phone"),
    email: text("email"), // company (general) email, e.g. info@
    industryPrimary: text("industry_primary"),
    description: text("description"),
    // Free-text notes a rep keeps on the company (shown at the top of the record).
    // Separate from `description` (which import/data-prep manages) so a re-import
    // never overwrites a rep's notes.
    notes: text("notes"),

    totalVehicles: integer("total_vehicles"),
    truckCount: integer("truck_count"),
    vanCount: integer("van_count"),
    fleetMix: jsonb("fleet_mix"),
    priorityScore: numeric("priority_score", { precision: 2, scale: 1 }),
    priorityExplanation: text("priority_explanation"),

    // IMMUTABLE manufacturer attribution — the VIO program this company came
    // from (null for distributor-sourced). Reporting scopes to this. Never
    // overwritten after insert.
    sourceProgramId: uuid("source_program_id").references(
      () => manufacturerProgram.id,
    ),
    // Lead source (see leadSourceEnum). Only ever moves up the ranking.
    leadSource: leadSourceEnum("lead_source").notNull().default("customer_data"),

    lifecycleState: companyStateEnum("lifecycle_state").notNull().default("prospect"),
    suppressed: suppressionEnum("suppressed"),
    nextEligibleDate: date("next_eligible_date"),
    touchIntervalDays: integer("touch_interval_days"),
    lastTouchDate: date("last_touch_date"),
    // The company's current follow-up date. Set on every non-terminal outcome —
    // either the rep's chosen date or the outcome's default cadence (see
    // followUpSource). While set, the company sits in the Follow-up Queue, not
    // the Prospects queue; the note is shown italicized on the reminder row.
    followUpDate: date("follow_up_date"),
    followUpNote: text("follow_up_note"),
    followUpSource: followUpSourceEnum("follow_up_source"),
    // DEPRECATED: the old No-Contact Retry date. Folded into followUpDate
    // (source "system") by the unified follow-up model; kept as a column so the
    // migration stays additive. No longer read or written.
    retryDate: date("retry_date"),
    // Running count of non-terminal outreach attempts this cycle. When a
    // system-default log pushes it to the manager's "attempts before parking",
    // the company parks instead of getting another follow-up; reset on park.
    // (DB column kept as no_contact_attempts from its earlier, narrower use.)
    attemptCount: integer("no_contact_attempts").notNull().default(0),
    // Stable cold-queue position. Set on entry (import/creation, via the
    // default) and reset to now() whenever the company is parked/rested, so
    // re-entrants go to the back of their priority level. The cold queue orders
    // by priority first, then this.
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    ownerUserId: uuid("owner_user_id").references(() => user.id),

    // Confirmed primary decision-maker (jsonb: name/title/phone/email/notes) and
    // number of quotes recorded — captured on the rep Company Detail screen.
    decisionMaker: jsonb("decision_maker"),
    decisionMakerAt: timestamp("decision_maker_at", { withTimezone: true }),
    // When a prospect (or open opp) became a customer through a won opportunity.
    // Null for companies that were never converted — including past customers
    // brought in by import, which start as customers. Drives the manager
    // "Prospects converted" report; set once, never cleared.
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    quoteCount: integer("quote_count").notNull().default(0),

    // Geocoding resolved during data prep (Google Place ID + coordinates) so the
    // ZIP map can drop pins without the app geocoding messy addresses.
    placeId: text("place_id"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("company_distributor_idx").on(t.distributorId),
    index("company_owner_idx").on(t.ownerUserId),
    index("company_zip_idx").on(t.distributorId, t.zip),
    // Lookup for domain-based dedupe. Non-unique for now: existing data may hold
    // duplicate domains; the import path enforces single-match on write. A
    // partial unique index is deferred until the data is known clean.
    index("company_distributor_domain_idx").on(t.distributorId, t.rootDomain),
  ],
);

// ---------------------------------------------------------------------------
// Interactions (logged rep activity)
// ---------------------------------------------------------------------------
export const interaction = pgTable(
  "interaction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id),
    repUserId: uuid("rep_user_id")
      .notNull()
      .references(() => user.id),
    channel: interactionChannelEnum("channel").notNull().default("call"),
    outcome: interactionOutcomeEnum("outcome").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("interaction_company_idx").on(t.companyId),
    index("interaction_rep_idx").on(t.repUserId),
    index("interaction_distributor_created_idx").on(t.distributorId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Contacts — people at a company. A child record of `company`: companyId is
// NOT NULL (no orphan contacts — everything runs through the company record).
// A company can have MANY contacts and many decision-makers (isDecisionMaker
// per contact). Supersedes the single company.decision_maker jsonb.
// ---------------------------------------------------------------------------
export const contact = pgTable(
  "contact",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    email: text("email"),
    phone: text("phone"),
    title: text("title"),
    isDecisionMaker: boolean("is_decision_maker").notNull().default(false),
    // Optional free-text; also preserves the old decision-maker's notes on migration.
    notes: text("notes"),
    // Who vouches for this contact: the user who added, edited or confirmed it, or
    // who imported it after it was reviewed. Null = imported and not checked by
    // anyone, shown as "Possible contact"; only those are changed by a re-import.
    createdByUserId: uuid("created_by_user_id").references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("contact_company_idx").on(t.companyId),
    index("contact_distributor_idx").on(t.distributorId),
  ],
);

// ---------------------------------------------------------------------------
// Opportunities — sales opportunities at a company. A child record of
// `company` (companyId NOT NULL — no orphans; many per company, one company
// each). Deliberately simple: three statuses, no stages. An open opportunity
// drives the company out of the Prospects queue; a won one makes it a customer.
// `amount` is internal and MUST NEVER be exposed in the manufacturer aggregate
// read model.
// ---------------------------------------------------------------------------
export const opportunityStatusEnum = pgEnum("opportunity_status", ["open", "won", "lost"]);

export const opportunity = pgTable(
  "opportunity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id),
    ownerUserId: uuid("owner_user_id").references(() => user.id),
    name: text("name"),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    status: opportunityStatusEnum("status").notNull().default("open"),
    // Set when status moves to won/lost; cleared if reopened to open.
    closeDate: date("close_date"),
    notes: text("notes"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("opportunity_company_idx").on(t.companyId),
    index("opportunity_distributor_status_idx").on(t.distributorId, t.status),
  ],
);

// ---------------------------------------------------------------------------
// Manager → rep messages (F-3). A manager broadcasts talking points / a campaign
// to the whole team; reps see active messages as a dismissible bubble. Time-bound
// via start/end dates; `active` is a manual end switch. Dismissals are per-rep.
// ---------------------------------------------------------------------------
export const managerMessage = pgTable(
  "manager_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    createdByUserId: uuid("created_by_user_id").references(() => user.id),
    title: text("title"),
    body: text("body").notNull(),
    startDate: date("start_date"), // null ⇒ shows immediately
    endDate: date("end_date"), // null ⇒ until ended
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("manager_message_distributor_active_idx").on(t.distributorId, t.active)],
);

export const managerMessageDismissal = pgTable(
  "manager_message_dismissal",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => managerMessage.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_dismissal_uq").on(t.messageId, t.userId),
    index("message_dismissal_user_idx").on(t.userId),
  ],
);

// ---------------------------------------------------------------------------
// Program ↔ distributor assignment (manufacturer scoping)
// ---------------------------------------------------------------------------
export const programDistributor = pgTable(
  "program_distributor",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    programId: uuid("program_id")
      .notNull()
      .references(() => manufacturerProgram.id),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    // the manufacturer regional rep allowed to view this program-distributor
    regionalRepUserId: uuid("regional_rep_user_id").references(() => user.id),
    // descriptive cohort label for this program↔distributor (e.g. "Fall 2026")
    cohort: text("cohort"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("program_distributor_uq").on(t.programId, t.distributorId),
  ],
);

// ---------------------------------------------------------------------------
// CSV import batches (L2 admin) — enable rollback + import history
// ---------------------------------------------------------------------------
export const importBatch = pgTable(
  "import_batch",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id")
      .notNull()
      .references(() => distributor.id),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => user.id),
    filename: text("filename").notNull(),
    columnMap: jsonb("column_map").notNull(), // {csvHeader: fieldKey}
    counts: jsonb("counts").notNull(), // {rows, created, updated, skipped}
    overrides: jsonb("overrides"), // {owner: bool}
    status: importStatusEnum("status").notNull().default("committed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("import_batch_distributor_idx").on(t.distributorId)],
);

// One row per company an import inserted or updated, with the pre-import state
// of overwritten fields, so a committed batch can be rolled back.
export const importChange = pgTable(
  "import_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    importBatchId: uuid("import_batch_id")
      .notNull()
      .references(() => importBatch.id),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id),
    // Set when this change is to a CONTACT (imported alongside the company file);
    // null for company-level changes. companyId is then the contact's company.
    contactId: uuid("contact_id").references(() => contact.id),
    wasInsert: boolean("was_insert").notNull(),
    before: jsonb("before"), // prior fields for updates; null for inserts
  },
  (t) => [index("import_change_batch_idx").on(t.importBatchId)],
);

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    distributorId: uuid("distributor_id").references(() => distributor.id),
    actorUserId: uuid("actor_user_id").references(() => user.id),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_distributor_idx").on(t.distributorId)],
);
