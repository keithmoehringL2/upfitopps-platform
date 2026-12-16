// SH-1 shared component: map an uploaded source file's columns to the pipeline's
// canonical source fields, map status + owner VALUES, validate, and preview.
//
// Pure (no DB, no fs). The admin action parses the file and fetches the
// distributor's reps, then calls these functions; results are stored in the prep
// DB (prep_source_files / prep_raw_rows / prep_mapping_templates). This is the
// PIPELINE's source mapping (messy client columns → canonical), separate from the
// platform importer's own CSV mapping in lib/import/engine.ts.

export interface SourceField {
  key: string;
  label: string;
  /** value-mapped on the mapping screen (status → customer/prospect, owner → rep). */
  valueMapped?: boolean;
}

// Marker a column can be mapped to meaning "don't import this column".
export const DONT_IMPORT = "__dont_import__";
export const OWNER_UNASSIGNED = "__unassigned__";

// Canonical source fields, aligned to prep_source_records + the standard output
// format. company_name is required; address OR phone must also be mapped (SH-1).
export const SOURCE_FIELDS: SourceField[] = [
  { key: "company_name", label: "Company name" },
  { key: "address", label: "Street address" },
  { key: "unit", label: "Unit / suite" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "zip", label: "ZIP code" },
  { key: "phone", label: "Phone" },
  { key: "website", label: "Website" },
  { key: "status", label: "Status", valueMapped: true },
  { key: "owner", label: "Owner", valueMapped: true },
  { key: "industry", label: "Industry" },
  { key: "total_vehicles", label: "Total vehicles" },
  { key: "truck_count", label: "Truck count" },
  { key: "van_count", label: "Van count" },
  { key: "program_code", label: "Program / source code" },
  { key: "notes", label: "Notes" },
  // One contact per row (client CRM exports usually carry a primary contact).
  // Source contacts always beat website contacts (SH-9).
  { key: "contact_first_name", label: "Contact first name" },
  { key: "contact_last_name", label: "Contact last name" },
  { key: "contact_name", label: "Contact full name" },
  { key: "contact_title", label: "Contact title" },
  { key: "contact_email", label: "Contact email" },
  { key: "contact_phone", label: "Contact phone" },
];

const SOURCE_FIELD_KEYS = new Set(SOURCE_FIELDS.map((f) => f.key));

export function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

// Built-in synonyms (merged with the versioned header_synonyms reference list,
// which is empty until seeded). Normalized header → canonical field key.
const BUILTIN_SYNONYMS: Record<string, string> = {
  "company name": "company_name", company: "company_name", name: "company_name", "business name": "company_name", account: "company_name", "account name": "company_name",
  address: "address", "street address": "address", street: "address", "address 1": "address", "address line 1": "address",
  unit: "unit", suite: "unit", ste: "unit", "address 2": "unit", "address line 2": "unit", apt: "unit",
  city: "city", town: "city",
  state: "state", st: "state", province: "state", region: "state",
  zip: "zip", "zip code": "zip", "postal code": "zip", zipcode: "zip", postal: "zip",
  phone: "phone", "phone number": "phone", telephone: "phone", tel: "phone",
  website: "website", url: "website", "web site": "website", domain: "website",
  status: "status", "customer status": "status", "lifecycle": "status", type: "status",
  owner: "owner", "owner name": "owner", rep: "owner", "sales rep": "owner", "account owner": "owner", salesperson: "owner",
  industry: "industry", "primary industry": "industry", vertical: "industry", sic: "industry",
  "total vehicles": "total_vehicles", vehicles: "total_vehicles", fleet: "total_vehicles", "fleet size": "total_vehicles",
  "truck count": "truck_count", trucks: "truck_count",
  "van count": "van_count", vans: "van_count",
  "program code": "program_code", program: "program_code", "source code": "program_code", source: "program_code",
  notes: "notes", note: "notes", comments: "notes",
  "first name": "contact_first_name", firstname: "contact_first_name", "contact first name": "contact_first_name",
  "last name": "contact_last_name", lastname: "contact_last_name", surname: "contact_last_name", "contact last name": "contact_last_name",
  contact: "contact_name", "contact name": "contact_name", "primary contact": "contact_name", "full name": "contact_name",
  title: "contact_title", "job title": "contact_title", "contact title": "contact_title", position: "contact_title",
  email: "contact_email", "e mail": "contact_email", "email address": "contact_email", "contact email": "contact_email",
  "contact phone": "contact_phone", mobile: "contact_phone", "cell phone": "contact_phone", "direct phone": "contact_phone",
};

export type ColumnMap = Record<string, string>; // header → field key | DONT_IMPORT | ""

/**
 * Guess a column→field map from headers. Exact/normalized name, then synonyms
 * (built-in + any provided from the versioned header_synonyms list). Unknown
 * columns map to "" (operator must map or mark don't-import).
 */
export function autoMapHeaders(headers: string[], extraSynonyms: Record<string, string> = {}): ColumnMap {
  const synonyms = { ...BUILTIN_SYNONYMS, ...extraSynonyms };
  const map: ColumnMap = {};
  const used = new Set<string>();
  for (const h of headers) {
    const n = normalizeHeader(h);
    const asKey = n.replace(/ /g, "_");
    let field = synonyms[n] ?? (SOURCE_FIELD_KEYS.has(asKey) ? asKey : "");
    // Don't map two columns to the same field automatically; leave the later one blank.
    if (field && used.has(field)) field = "";
    if (field) used.add(field);
    map[h] = field;
  }
  return map;
}

export interface MappingValidation {
  ok: boolean;
  missing: string[]; // human-readable missing requirements
}

/** SH-1 required mapping: company name, plus address OR phone. */
export function validateMapping(columnMap: ColumnMap): MappingValidation {
  const mapped = new Set(Object.values(columnMap).filter((v) => v && v !== DONT_IMPORT));
  const missing: string[] = [];
  if (!mapped.has("company_name")) missing.push("Company name");
  if (!mapped.has("address") && !mapped.has("phone")) missing.push("Address or phone");
  return { ok: missing.length === 0, missing };
}

export type ImportStatus = "customer" | "prospect";
export type StatusMap = Record<string, ImportStatus>; // raw value → status

// Suggest a status mapping from the distinct raw values. "Current and past
// customers = customer" (SH-1); leads/prospects/opportunities = prospect.
const CUSTOMER_TOKENS = ["customer", "client", "active", "current", "past", "existing", "won", "closed won"];
const PROSPECT_TOKENS = ["prospect", "lead", "cold", "opportunity", "opp", "target", "new", "pipeline"];

export function suggestStatusMap(values: string[]): StatusMap {
  const map: StatusMap = {};
  for (const v of values) {
    const n = v.trim().toLowerCase();
    if (!n) continue;
    if (CUSTOMER_TOKENS.some((t) => n.includes(t))) map[v] = "customer";
    else if (PROSPECT_TOKENS.some((t) => n.includes(t))) map[v] = "prospect";
  }
  return map;
}

export interface Rep {
  id: string;
  name: string;
  email: string;
}

export type OwnerMap = Record<string, string>; // raw value → rep id | OWNER_UNASSIGNED

// Suggest owner mapping by matching raw values to reps on email, then full name
// (case-insensitive). Unmatched values are left for the operator to map.
export function suggestOwnerMap(values: string[], reps: Rep[]): OwnerMap {
  const byEmail = new Map(reps.map((r) => [r.email.trim().toLowerCase(), r.id]));
  const byName = new Map(reps.map((r) => [r.name.trim().toLowerCase(), r.id]));
  const map: OwnerMap = {};
  for (const v of values) {
    const n = v.trim().toLowerCase();
    if (!n) continue;
    const id = byEmail.get(n) ?? byName.get(n);
    if (id) map[v] = id;
  }
  return map;
}

export interface MappingSpec {
  columnMap: ColumnMap;
  statusMap: StatusMap;
  ownerMap: OwnerMap;
}

export interface CanonicalRow {
  rowNumber: number;
  values: Record<string, string>; // canonical field key → value (status/owner excluded)
  status: ImportStatus | null;
  ownerUserId: string | null; // resolved rep id, or null (unassigned / unmapped)
  ownerEmail: string | null;
  issues: RowIssue[];
}

export interface RowIssue {
  code: "unmapped_status" | "unknown_owner";
  detail: string;
}

/** Apply a mapping to raw rows → canonical rows with per-row issues. */
export function applyMapping(
  headers: string[],
  rows: Record<string, string>[],
  spec: MappingSpec,
  reps: Rep[],
): CanonicalRow[] {
  const repById = new Map(reps.map((r) => [r.id, r]));
  // field key → source header (first column mapped to it)
  const fieldToHeader: Record<string, string> = {};
  for (const h of headers) {
    const f = spec.columnMap[h];
    if (f && f !== DONT_IMPORT && !(f in fieldToHeader)) fieldToHeader[f] = h;
  }

  return rows.map((raw, i) => {
    const values: Record<string, string> = {};
    for (const field of Object.keys(fieldToHeader)) {
      if (field === "status" || field === "owner") continue;
      const v = (raw[fieldToHeader[field]] ?? "").trim();
      if (v) values[field] = v;
    }

    const issues: RowIssue[] = [];

    // Status value → customer/prospect.
    let status: ImportStatus | null = null;
    if (fieldToHeader.status) {
      const rawStatus = (raw[fieldToHeader.status] ?? "").trim();
      if (rawStatus) {
        const mapped = spec.statusMap[rawStatus];
        if (mapped) status = mapped;
        else issues.push({ code: "unmapped_status", detail: `Status "${rawStatus}" is not mapped` });
      }
    }

    // Owner value → rep (or unassigned).
    let ownerUserId: string | null = null;
    let ownerEmail: string | null = null;
    if (fieldToHeader.owner) {
      const rawOwner = (raw[fieldToHeader.owner] ?? "").trim();
      if (rawOwner) {
        const mapped = spec.ownerMap[rawOwner];
        if (mapped === OWNER_UNASSIGNED) {
          ownerUserId = null;
        } else if (mapped && repById.has(mapped)) {
          ownerUserId = mapped;
          ownerEmail = repById.get(mapped)!.email;
        } else {
          issues.push({ code: "unknown_owner", detail: `Owner "${rawOwner}" is not mapped to a rep` });
        }
      }
    }

    return { rowNumber: i + 1, values, status, ownerUserId, ownerEmail, issues };
  });
}

/** Distinct non-empty values for a mapped field, for building status/owner maps. */
export function distinctValues(headers: string[], rows: Record<string, string>[], columnMap: ColumnMap, fieldKey: string): string[] {
  const header = headers.find((h) => columnMap[h] === fieldKey);
  if (!header) return [];
  const seen = new Set<string>();
  for (const r of rows) {
    const v = (r[header] ?? "").trim();
    if (v) seen.add(v);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}
