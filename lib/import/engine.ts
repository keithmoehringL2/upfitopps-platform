// CSV import engine for the L2 admin. Pure (no DB): the gateway fetches the
// distributor's existing companies, reps and programs and passes them in. The
// engine maps columns to canonical fields, validates each row, and produces the
// dry-run result and the records to commit.
//
// Dedupe identity (net-new records, Phase 1):
//   Two records are the SAME company only when they share the same standardized
//   STREET (addrKey) AND match on domain OR name. Different street ⇒ different
//   companies — so franchises sharing one domain across locations stay separate.
//   A shared domain alone never merges (shared marketing domains / answering
//   services). company.id (a UUID) is the permanent internal identity.
//
//   Display naming: when a company collides with a DISTINCT company (same name
//   or domain, different street), its city is appended to the name ("Roto Rooter
//   Cleveland"), across both the import file and the distributor's existing
//   companies, renaming BOTH sides so no bare name sits beside a city-specific
//   one. A row with no street falls back to look-alike review (phone/name/addr).
//
//   Company-ID resync: a row whose company_id names one of this distributor's
//   companies updates that company directly, ahead of the street/name matcher.
//   An id that isn't found here falls through to the normal matcher.

import { rootDomain } from "@/lib/util/domain";
import { PREP_ONLY_COMPANY_COLUMNS } from "@/lib/prep/of-columns";
import { parseAddressType, type AddressType } from "@/lib/address-type";
import { suggestMatches, nameKey, addrKey, type MatchTarget, type ScoredMatch } from "@/lib/match/suggest";

export interface ImportField {
  key: string;
  label: string;
  required: boolean;
}

// Canonical target fields. Required = company name + ZIP only. Phone is optional
// (not every source has it) and priority_score is pipeline-CALCULATED (SH-11), so
// the importer never requires it — it is validated to 1–5 only when present.
export const IMPORT_FIELDS: ImportField[] = [
  { key: "company_name", label: "Company name", required: true },
  // Stable per-company key from the pipeline; not stored — used only to link
  // contacts.csv rows to their company during a combined import.
  { key: "company_ref", label: "Company ref (links contacts)", required: false },
  { key: "address", label: "Street address", required: false },
  { key: "city", label: "City", required: false },
  { key: "state", label: "State", required: false },
  { key: "zip", label: "ZIP code", required: true },
  { key: "address_type", label: "Address type (residential / commercial)", required: false },
  { key: "phone", label: "Phone", required: false },
  { key: "website", label: "Website", required: false },
  { key: "vio_industry", label: "Industry (VIO primary)", required: false },
  { key: "total_vehicles", label: "Total vehicles", required: false },
  { key: "truck_count", label: "Truck count", required: false },
  { key: "van_count", label: "Van count", required: false },
  { key: "model_mix", label: "Model / type mix", required: false },
  { key: "priority_score", label: "Priority score (1–5)", required: false },
  { key: "priority_note", label: "Priority explanation", required: false },
  { key: "owner_email", label: "Owner (rep email)", required: false },
  // Optional: ties the row to a manufacturer program. Blank = the distributor's
  // own lead (any non-manufacturer source), outside all manufacturer reporting.
  { key: "program_code", label: "Program / source code", required: false },
  { key: "touch_interval_days", label: "Touch-base interval (days)", required: false },
  // Set by the data-prep export (OF-1). company_id re-links a resynced record to
  // its platform company; status is the company type (prospect / customer);
  // place_id + latitude/longitude drop map pins without re-geocoding.
  { key: "company_id", label: "Company ID (update existing)", required: false },
  { key: "status", label: "Type (prospect / customer)", required: false },
  { key: "place_id", label: "Google Place ID", required: false },
  { key: "latitude", label: "Latitude", required: false },
  { key: "longitude", label: "Longitude", required: false },
  { key: "source", label: "Lead source (VIO / Local search / Customer data)", required: false },
];

// Lead source ranking: a higher source takes a record over, never the reverse.
export type LeadSource = "local_search" | "vio" | "customer_data";
export const LEAD_SOURCE_RANK: Record<LeadSource, number> = { local_search: 1, vio: 2, customer_data: 3 };
export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = { local_search: "Local Search", vio: "VIO", customer_data: "Customer Data" };
const LEAD_SOURCE_ALIASES: Record<string, LeadSource> = {
  vio: "vio",
  "local search": "local_search", local: "local_search",
  "customer data": "customer_data", customer: "customer_data", client: "customer_data", manual: "customer_data",
};
/** Normalize a file's source value; "" for blank, null for unrecognized. */
export function parseLeadSource(raw: string | undefined): LeadSource | "" | null {
  const n = (raw ?? "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!n) return "";
  return LEAD_SOURCE_ALIASES[n] ?? null;
}
export function higherSource(a: LeadSource | null, b: LeadSource | null): LeadSource | null {
  if (!a) return b;
  if (!b) return a;
  return LEAD_SOURCE_RANK[b] > LEAD_SOURCE_RANK[a] ? b : a;
}

// Data-prep export (OF-1) columns with no platform field: recognized so the
// mapping step can label them, but never imported.
export const PREP_ONLY_COLUMNS = new Set<string>(PREP_ONLY_COMPANY_COLUMNS);

export const REQUIRED_FIELDS = IMPORT_FIELDS.filter((f) => f.required).map((f) => f.key);

const normalize = (h: string) => h.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");

const FIELD_ALIASES: Record<string, string> = {
  "company name": "company_name", company: "company_name", name: "company_name",
  "company ref": "company_ref", company_ref: "company_ref", "company key": "company_ref", ref: "company_ref",
  address: "address", "street address": "address", street: "address",
  city: "city", state: "state",
  zip: "zip", "zip code": "zip", "postal code": "zip",
  "address type": "address_type", rdi: "address_type",
  phone: "phone",
  website: "website", url: "website",
  "vio industry": "vio_industry", industry: "vio_industry", "primary industry": "vio_industry",
  "total vehicles": "total_vehicles", vehicles: "total_vehicles",
  "truck count": "truck_count", trucks: "truck_count",
  "van count": "van_count", vans: "van_count",
  "model mix": "model_mix", "fleet mix": "model_mix",
  "priority score": "priority_score", priority: "priority_score", score: "priority_score",
  "priority note": "priority_note", "priority explanation": "priority_note", why: "priority_note",
  "owner email": "owner_email", owner: "owner_email",
  "program code": "program_code", program: "program_code", "source code": "program_code",
  "touch interval days": "touch_interval_days", "touch interval": "touch_interval_days",
  "company id": "company_id",
  status: "status", type: "status", "company type": "status", "lifecycle state": "status",
  "place id": "place_id", "google place id": "place_id",
  latitude: "latitude", lat: "latitude",
  source: "source", "lead source": "source",
  longitude: "longitude", lng: "longitude", lon: "longitude", long: "longitude",
};

/** Guess a column→field map from the header row. Unknown columns map to "". */
export function autoMap(headers: string[]): Record<string, string> {
  const valid = new Set(IMPORT_FIELDS.map((f) => f.key));
  const map: Record<string, string> = {};
  for (const h of headers) {
    const n = normalize(h);
    const asKey = n.replace(/ /g, "_");
    map[h] = FIELD_ALIASES[n] ?? (valid.has(asKey) ? asKey : "");
  }
  return map;
}

export type ErrorCode =
  | "missing_required"
  | "bad_zip"
  | "invalid_priority"
  | "unknown_owner"
  | "conflicting_program"
  | "invalid_status"
  | "invalid_source";

export interface RowError {
  row: number; // 1-based row number in the file (incl. header)
  label: string; // company name (for display, replaces the old external id)
  code: ErrorCode;
  issue: string;
  detail: string;
}

// How a row resolves: a street+name/domain match updates, a streetless row with
// look-alikes needs human review, everything else is a clean create.
export type RecordStatus = "update" | "create" | "review";

// The admin's per-review-row decision, keyed by the row number in the file.
// Absent decision ⇒ "create" (the default). "merge" updates mergeTargetId (which
// must be one of that row's suggestions); "skip" leaves the row out entirely.
export interface ImportDecision {
  action: "create" | "merge" | "skip";
  mergeTargetId?: string;
}
export type ImportDecisions = Record<number, ImportDecision>;

export interface MappedRecord {
  row: number;
  label: string; // company name, for display
  companyRef: string | null; // pipeline link key (not stored; links contacts)
  rootDomain: string | null; // normalized domain, null when no website
  matchCompanyId: string | null; // existing company id when this row updates one
  status: RecordStatus;
  isUpdate: boolean; // convenience: status === "update"
  suggestions: ScoredMatch[]; // look-alike existing companies (review rows only)
  ownerUserId: string | null;
  sourceProgramId: string | null;
  fields: {
    name: string; // final display name (city appended on a collision)
    address: string | null; city: string | null; state: string | null; zip: string | null;
    addressType: AddressType | null; // null = column absent, blank or unknown
    phone: string | null; website: string | null;
    industryPrimary: string | null;
    totalVehicles: number | null; truckCount: number | null; vanCount: number | null;
    fleetMix: string | null; priorityScore: string | null; priorityExplanation: string | null;
    touchIntervalDays: number | null;
    placeId: string | null; latitude: number | null; longitude: number | null;
  };
  lifecycleState: "prospect" | "customer" | null; // null = column absent/blank
  leadSource: LeadSource | null; // null = column absent/blank (new rows default to customer_data)
}

export interface ExistingCompany {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  domain: string | null; // rootDomain of the stored website, null when none
  ownerUserId: string | null;
  hasDm: boolean;
  hasFollowUp: boolean;
}

// An existing platform company the import must rename because it collides with a
// distinct incoming company (same name/domain, different street) and isn't itself
// being updated by a row. before→after lets the commit record it for rollback.
export interface ExistingRename {
  companyId: string;
  newName: string;
  beforeName: string;
}

export interface DryRunContext {
  existing: ExistingCompany[]; // all companies in the distributor, for identity + collision
  existingForMatch: MatchTarget[]; // all companies, for fuzzy look-alike matching (streetless rows)
  repEmailToId: Map<string, string>;
  programCodeToId: Map<string, string>;
}

export interface DryRunResult {
  records: MappedRecord[];
  errors: RowError[];
  existingRenames: ExistingRename[];
  counts: { rows: number; created: number; updated: number; review: number; skipped: number };
  protectedCounts: { owner: number; pdm: number; fu: number };
}

const toInt = (v: string): number | null => {
  const n = parseInt(v.replace(/[^0-9-]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
};

const ISSUE: Record<ErrorCode, string> = {
  missing_required: "Missing required field",
  bad_zip: "Bad ZIP format",
  invalid_priority: "Invalid priority score",
  unknown_owner: "Unknown owner email",
  conflicting_program: "Conflicting program",
  invalid_status: "Invalid type",
  invalid_source: "Invalid lead source",
};

// Company types an import may set. "opp" isn't importable: an opportunity is a
// record of its own, so a company only becomes "opp" through one.
const IMPORT_STATUSES = new Set(["prospect", "customer"]);

const toCoord = (v: string | undefined, max: number): number | null => {
  const n = parseFloat((v ?? "").trim());
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
};

// Two identities are the same company (given the same street already) when they
// share a domain (both present) OR a normalized name (both present).
const identMatch = (ad: string | null, an: string, bd: string | null, bn: string): boolean =>
  (!!ad && !!bd && ad === bd) || (!!an && !!bn && an === bn);

/** Append city to a name for collision disambiguation (idempotent). */
function appendCity(name: string, city: string | null): string {
  const n = name.trim();
  const c = (city ?? "").trim();
  if (!c) return n;
  return n.toLowerCase().endsWith(c.toLowerCase()) ? n : `${n} ${c}`;
}

interface Meta { streetKey: string; nmKey: string; domain: string | null; city: string | null; }

/** Validate + map the parsed CSV rows against the distributor's current data. */
export function runDryRun(
  rows: string[][],
  columnMap: Record<string, string>,
  ctx: DryRunContext,
): DryRunResult {
  const records: MappedRecord[] = [];
  const meta: Meta[] = []; // parallel to records; identity keys for collision pass
  const errors: RowError[] = [];
  if (rows.length < 2) {
    return { records, errors, existingRenames: [], counts: { rows: 0, created: 0, updated: 0, review: 0, skipped: 0 }, protectedCounts: { owner: 0, pdm: 0, fu: 0 } };
  }

  // Index existing companies by standardized street for identity matching.
  const existingById = new Map<string, ExistingCompany>();
  const existingByStreet = new Map<string, ExistingCompany[]>();
  for (const e of ctx.existing) {
    existingById.set(e.id, e);
    const sk = addrKey(e.address);
    if (!sk) continue;
    const arr = existingByStreet.get(sk) ?? [];
    arr.push(e);
    existingByStreet.set(sk, arr);
  }

  const headers = rows[0];
  const fieldOf = headers.map((h) => columnMap[h] ?? "");
  // In-file clustering by street: rows at the same street that match on
  // domain-or-name are the same company (last row wins its fields).
  const byStreet = new Map<string, number[]>();
  let rowCount = 0;

  for (let r = 1; r < rows.length; r++) {
    rowCount++;
    const cells = rows[r];
    const rec: Record<string, string> = {};
    fieldOf.forEach((f, c) => { if (f) rec[f] = (cells[c] ?? "").trim(); });

    const label = rec.company_name ?? "";
    const rowNum = r + 1;
    const fail = (code: ErrorCode, detail: string) => errors.push({ row: rowNum, label, code, issue: ISSUE[code], detail });

    // Required fields present? (company name + ZIP)
    const missing = REQUIRED_FIELDS.find((k) => !(rec[k] && rec[k].trim()));
    if (missing) { fail("missing_required", `${missing.replace(/_/g, " ")} is empty`); continue; }

    if (!/^\d{5}$/.test(rec.zip)) { fail("bad_zip", `"${rec.zip}" needs five digits`); continue; }

    // Priority is optional (pipeline-calculated). Validate 1–5 only when present.
    let priorityScore: string | null = null;
    const rawPriority = (rec.priority_score ?? "").trim();
    if (rawPriority) {
      const score = parseFloat(rawPriority);
      if (!Number.isFinite(score) || score < 1 || score > 5) { fail("invalid_priority", `${rec.priority_score} is outside 1–5`); continue; }
      priorityScore = score.toFixed(1);
    }

    const ownerEmail = (rec.owner_email ?? "").trim().toLowerCase();
    let ownerUserId: string | null = null;
    if (ownerEmail) {
      ownerUserId = ctx.repEmailToId.get(ownerEmail) ?? null;
      if (!ownerUserId) { fail("unknown_owner", `${rec.owner_email} is not a rep here`); continue; }
    }

    // Program code is optional. Blank → distributor-sourced (no manufacturer).
    // A code that IS given must match one of this distributor's programs, so a
    // typo is caught rather than silently becoming an unattributed lead.
    const programCode = (rec.program_code ?? "").trim();
    let sourceProgramId: string | null = null;
    if (programCode) {
      sourceProgramId = ctx.programCodeToId.get(programCode) ?? null;
      if (!sourceProgramId) { fail("conflicting_program", `${programCode} is not a program for this distributor`); continue; }
    }

    const rawStatus = (rec.status ?? "").trim().toLowerCase();
    if (rawStatus && !IMPORT_STATUSES.has(rawStatus)) { fail("invalid_status", `"${rec.status}" must be prospect or customer`); continue; }

    const src = parseLeadSource(rec.source);
    if (src === null) { fail("invalid_source", `"${rec.source}" must be VIO, Local search or Customer data`); continue; }

    const domain = rootDomain(rec.website);
    const streetKey = addrKey(rec.address);
    const nmKey = nameKey(rec.company_name);

    const record: MappedRecord = {
      row: rowNum,
      label,
      companyRef: (rec.company_ref || "").trim() || null,
      rootDomain: domain,
      matchCompanyId: null,
      status: "create",
      isUpdate: false,
      suggestions: [],
      ownerUserId,
      sourceProgramId,
      fields: {
        name: rec.company_name,
        address: rec.address || null,
        city: rec.city || null,
        state: rec.state || null,
        zip: rec.zip || null,
        addressType: parseAddressType(rec.address_type),
        phone: rec.phone || null,
        website: rec.website || null,
        industryPrimary: rec.vio_industry || null,
        totalVehicles: rec.total_vehicles ? toInt(rec.total_vehicles) : null,
        truckCount: rec.truck_count ? toInt(rec.truck_count) : null,
        vanCount: rec.van_count ? toInt(rec.van_count) : null,
        fleetMix: rec.model_mix || null,
        priorityScore,
        priorityExplanation: rec.priority_note || null,
        touchIntervalDays: rec.touch_interval_days ? toInt(rec.touch_interval_days) : null,
        placeId: (rec.place_id ?? "").trim() || null,
        latitude: toCoord(rec.latitude, 90),
        longitude: toCoord(rec.longitude, 180),
      },
      lifecycleState: rawStatus ? (rawStatus as "prospect" | "customer") : null,
      leadSource: src || null,
    };
    const m: Meta = { streetKey, nmKey, domain, city: rec.city || null };

    // Resync: an explicit platform company id wins over every other match.
    const idMatch = (rec.company_id ?? "").trim();
    if (idMatch && existingById.has(idMatch)) {
      const dupIdx = records.findIndex((x) => x.matchCompanyId === idMatch);
      record.status = "update"; record.isUpdate = true; record.matchCompanyId = idMatch;
      if (dupIdx >= 0) { record.leadSource = higherSource(records[dupIdx].leadSource, record.leadSource); records[dupIdx] = record; meta[dupIdx] = m; } // same id twice: last row wins
      else { records.push(record); meta.push(m); }
      continue;
    }

    if (streetKey) {
      // In-file dedupe: same street + domain-or-name as an earlier row ⇒ same
      // company; keep that cluster's resolution, take this row's fields.
      const sibs = byStreet.get(streetKey);
      const dupIdx = sibs?.find((i) => identMatch(meta[i].domain, meta[i].nmKey, domain, nmKey));
      if (dupIdx !== undefined) {
        record.status = records[dupIdx].status;
        record.isUpdate = records[dupIdx].isUpdate;
        record.matchCompanyId = records[dupIdx].matchCompanyId;
        record.suggestions = records[dupIdx].suggestions;
        record.leadSource = higherSource(records[dupIdx].leadSource, record.leadSource);
        records[dupIdx] = record;
        meta[dupIdx] = m;
        continue;
      }
      // Match to an existing platform company at the same street.
      const exMatch = (existingByStreet.get(streetKey) ?? []).find((e) => identMatch(e.domain, nameKey(e.name), domain, nmKey));
      if (exMatch) { record.status = "update"; record.isUpdate = true; record.matchCompanyId = exMatch.id; }
      const idx = records.length;
      records.push(record);
      meta.push(m);
      const arr = byStreet.get(streetKey) ?? [];
      arr.push(idx);
      byStreet.set(streetKey, arr);
    } else {
      // No usable street: fall back to look-alike review (phone/name/address).
      const suggestions = suggestMatches(
        { name: rec.company_name, phone: rec.phone || null, zip: rec.zip || null, address: rec.address || null },
        ctx.existingForMatch,
      );
      record.suggestions = suggestions;
      record.status = suggestions.length > 0 ? "review" : "create";
      records.push(record);
      meta.push(m);
    }
  }

  // --- City-append pass -----------------------------------------------------
  // City is appended to disambiguate records a rep couldn't otherwise tell apart,
  // i.e. the same NAME at ≥2 distinct streets, across both the import file and the
  // distributor's existing companies. A shared DOMAIN never triggers a rename on
  // its own (MG-4 guard: a shared marketing domain / answering service across
  // different-named businesses stays separate, un-renamed). Domain is an identity
  // signal only, used in matching above — not here.
  const nameStreets = new Map<string, Set<string>>();
  const addName = (nmKey: string, sk: string) => {
    if (!nmKey || !sk) return;
    const s = nameStreets.get(nmKey) ?? new Set<string>();
    s.add(sk);
    nameStreets.set(nmKey, s);
  };
  meta.forEach((mm) => addName(mm.nmKey, mm.streetKey));
  for (const e of ctx.existing) addName(nameKey(e.name), addrKey(e.address));
  const collides = (nmKey: string): boolean => (nameStreets.get(nmKey)?.size ?? 0) >= 2;

  // Incoming records: append city where their name collides with a distinct street.
  records.forEach((rec, i) => {
    const mm = meta[i];
    if (!mm.streetKey) return;
    if (collides(mm.nmKey)) rec.fields.name = appendCity(rec.fields.name, mm.city);
  });

  // Existing companies that collide but aren't updated by a row → rename them too
  // (so no bare name is left beside a city-specific one).
  const matchedExistingIds = new Set(records.filter((r) => r.matchCompanyId).map((r) => r.matchCompanyId!));
  const existingRenames: ExistingRename[] = [];
  for (const e of ctx.existing) {
    if (matchedExistingIds.has(e.id)) continue;
    if (!addrKey(e.address)) continue;
    if (!collides(nameKey(e.name))) continue;
    const newName = appendCity(e.name, e.city);
    if (newName !== e.name) existingRenames.push({ companyId: e.id, newName, beforeName: e.name });
  }

  const updates = records.filter((x) => x.isUpdate);
  const protectedCounts = { owner: 0, pdm: 0, fu: 0 };
  for (const u of updates) {
    const ex = u.matchCompanyId ? existingById.get(u.matchCompanyId) : null;
    if (!ex) continue;
    if (ex.ownerUserId) protectedCounts.owner++;
    if (ex.hasDm) protectedCounts.pdm++;
    if (ex.hasFollowUp) protectedCounts.fu++;
  }

  return {
    records,
    errors,
    existingRenames,
    counts: {
      rows: rowCount,
      created: records.filter((x) => x.status === "create").length,
      updated: updates.length,
      review: records.filter((x) => x.status === "review").length,
      skipped: errors.length,
    },
    protectedCounts,
  };
}

// ===========================================================================
// Contacts (contacts.csv) — people at a company, linked to their company row by
// company_ref (the pipeline's stable key) or, for resynced records, company_id.
// The engine only parses/validates here; the gateway resolves the link to a
// company id and writes/upserts contacts (with re-import protection).
// ===========================================================================

export const CONTACT_FIELDS: ImportField[] = [
  { key: "company_ref", label: "Company ref (link)", required: true },
  { key: "company_id", label: "Company ID (resync link)", required: false },
  { key: "first_name", label: "First name", required: true },
  { key: "last_name", label: "Last name", required: false },
  { key: "title", label: "Title", required: false },
  { key: "email", label: "Email", required: false },
  { key: "phone", label: "Phone", required: false },
  { key: "role_category", label: "Role category", required: false },
  { key: "current_status", label: "Current status", required: false },
  { key: "is_suggested_decision_maker", label: "Suggested decision-maker", required: false },
  { key: "is_possible_contact", label: "Possible contact (not checked)", required: false },
  { key: "source", label: "Source", required: false },
  { key: "evidence_url", label: "Evidence URL", required: false },
];

export const CONTACT_REQUIRED_FIELDS = CONTACT_FIELDS.filter((f) => f.required).map((f) => f.key);

const CONTACT_ALIASES: Record<string, string> = {
  "company ref": "company_ref", company_ref: "company_ref", "company key": "company_ref", ref: "company_ref",
  "company id": "company_id", company_id: "company_id",
  "first name": "first_name", firstname: "first_name", first: "first_name",
  "last name": "last_name", lastname: "last_name", last: "last_name", surname: "last_name",
  title: "title", role: "title", "job title": "title",
  email: "email", "email address": "email",
  phone: "phone", "phone number": "phone",
  "role category": "role_category",
  "current status": "current_status", status: "current_status",
  "is suggested decision maker": "is_suggested_decision_maker", "suggested decision maker": "is_suggested_decision_maker", "decision maker": "is_suggested_decision_maker",
  source: "source",
  "is possible contact": "is_possible_contact", "possible contact": "is_possible_contact",
  "evidence url": "evidence_url", evidence: "evidence_url",
};

/** Guess a contacts column→field map from the header row. */
export function autoMapContacts(headers: string[]): Record<string, string> {
  const valid = new Set(CONTACT_FIELDS.map((f) => f.key));
  const map: Record<string, string> = {};
  for (const h of headers) {
    const n = normalize(h);
    const asKey = n.replace(/ /g, "_");
    map[h] = CONTACT_ALIASES[n] ?? (valid.has(asKey) ? asKey : "");
  }
  return map;
}

export type ContactErrorCode = "contact_missing_required" | "contact_unlinked";

export interface ContactRowError {
  row: number;
  label: string; // contact name/email, for display
  code: ContactErrorCode;
  issue: string;
  detail: string;
}

export interface ContactRecord {
  row: number;
  companyRef: string | null; // link to a companies.csv row
  companyId: string | null; // explicit platform id link (resync); usually null in Phase 1
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  title: string | null;
  isSuggestedDecisionMaker: boolean; // imported as is_decision_maker = false; a rep confirms
  isPossible: boolean; // nobody has checked this person; only an explicit "false" clears it
  roleCategory: string | null;
  currentStatus: string | null;
  source: string | null;
  evidenceUrl: string | null;
}

export interface ContactsDryRunResult {
  records: ContactRecord[];
  errors: ContactRowError[];
  counts: { rows: number };
}

const CONTACT_ISSUE: Record<ContactErrorCode, string> = {
  contact_missing_required: "Missing required field",
  contact_unlinked: "No company to link to",
};

const parseBool = (v: string | undefined): boolean => ["true", "1", "yes", "y"].includes((v ?? "").trim().toLowerCase());

/** Validate + map the parsed contacts CSV. Linking to companies happens in the gateway. */
export function runContactsDryRun(rows: string[][], columnMap: Record<string, string>): ContactsDryRunResult {
  const records: ContactRecord[] = [];
  const errors: ContactRowError[] = [];
  if (rows.length < 2) return { records, errors, counts: { rows: 0 } };

  const headers = rows[0];
  const fieldOf = headers.map((h) => columnMap[h] ?? "");
  let rowCount = 0;

  for (let r = 1; r < rows.length; r++) {
    rowCount++;
    const cells = rows[r];
    const rec: Record<string, string> = {};
    fieldOf.forEach((f, c) => { if (f) rec[f] = (cells[c] ?? "").trim(); });

    const firstName = (rec.first_name ?? "").trim();
    const label = [firstName, rec.last_name].filter(Boolean).join(" ") || rec.email || "";
    const rowNum = r + 1;
    const fail = (code: ContactErrorCode, detail: string) => errors.push({ row: rowNum, label, code, issue: CONTACT_ISSUE[code], detail });

    if (!firstName) { fail("contact_missing_required", "first name is empty"); continue; }
    const companyRef = (rec.company_ref || "").trim() || null;
    const companyId = (rec.company_id || "").trim() || null;
    if (!companyRef && !companyId) { fail("contact_unlinked", "row has no company_ref or company_id"); continue; }

    records.push({
      row: rowNum,
      companyRef,
      companyId,
      firstName,
      lastName: rec.last_name || null,
      email: rec.email || null,
      phone: rec.phone || null,
      title: rec.title || null,
      isSuggestedDecisionMaker: parseBool(rec.is_suggested_decision_maker),
      isPossible: !["false", "0", "no", "n"].includes((rec.is_possible_contact ?? "").toLowerCase()),
      roleCategory: rec.role_category || null,
      currentStatus: rec.current_status || null,
      source: rec.source || null,
      evidenceUrl: rec.evidence_url || null,
    });
  }
  return { records, errors, counts: { rows: rowCount } };
}
