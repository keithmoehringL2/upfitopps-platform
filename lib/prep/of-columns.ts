// OF-1 export columns (mirrors prep-worker/worker/export.py and
// prep-worker/schema/*.schema.json). Shared by the export + audit surfaces so the
// operator-driven export matches the worker's. Keep in step with the schema files.

import { companyWebsite } from "./company-website";
import { stripPoBox } from "./po-box";
import { parseAddressType } from "../address-type";

export const COMPANY_COLUMNS = [
  "company_ref", "company_id", "company_name", "status", "address", "city", "state", "zip", "address_type",
  "phone", "email", "website", "industry", "total_vehicles", "truck_count", "van_count", "fleet_mix",
  "priority_score", "priority_note", "owner_email", "program_code", "touch_interval_days",
  "place_id", "latitude", "longitude", "source", "website_status", "identity_status",
  "excluded_from_cohort", "source_program_id", "collected_at", "priority_signals",
] as const;

// Prep-only columns: the platform import has no field for these (it labels and
// skips them). The Audit export keeps them; the Client export drops them.
export const PREP_ONLY_COMPANY_COLUMNS = [
  "website_status", "identity_status", "excluded_from_cohort",
  "source_program_id", "collected_at", "priority_signals",
] as const;

/** Client export: the columns the platform import takes in, plus the company
 * email (the import has no company email field yet, so it skips that one). */
export const CLIENT_COMPANY_COLUMNS = COMPANY_COLUMNS.filter(
  (c) => !(PREP_ONLY_COMPANY_COLUMNS as readonly string[]).includes(c),
);

export type ExportVariant = "client" | "audit";

export const CONTACT_COLUMNS = [
  "company_ref", "company_id", "first_name", "last_name", "title", "email", "phone",
  "role_category", "current_status", "is_suggested_decision_maker", "is_possible_contact", "source", "evidence_url",
] as const;

export type CsvRow = Record<string, string>;

function s(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

function dateOnly(v: unknown): string {
  if (!v) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const str = String(v);
  return str.length >= 10 ? str.slice(0, 10) : str;
}

/** A prep company row (snake-ish keys from the DB select) → OF-1 companies row. */
export function companyToRow(
  c: Record<string, unknown>,
  opts: { source?: string; ownerEmail?: string; websiteStatus?: string; addressType?: string } = {},
): CsvRow {
  const signals = c.prioritySignals ?? c.priority_signals;
  return {
    company_ref: s(c.id),
    company_id: s(c.companyIdIn ?? c.company_id_in),
    company_name: s(c.name),
    status: s(c.status ?? "prospect"),
    address: stripPoBox(s(c.address)), // never a PO box
    city: s(c.city),
    state: s(c.state),
    zip: s(c.zip5),
    address_type: parseAddressType(opts.addressType) ?? "", // blank when USPS doesn't know
    phone: s(c.phone),
    email: s(c.email),
    website: companyWebsite(s(c.website)), // never a social page
    industry: s(c.industry),
    total_vehicles: s(c.totalVehicles ?? c.total_vehicles),
    truck_count: s(c.truckCount ?? c.truck_count),
    van_count: s(c.vanCount ?? c.van_count),
    fleet_mix: s(c.fleetText ?? c.fleet_text),
    priority_score: s(c.priorityScore ?? c.priority_score),
    priority_note: s(c.priorityExplanation ?? c.priority_explanation),
    owner_email: s(opts.ownerEmail ?? ""),
    program_code: s(c.programCode ?? c.program_code),
    touch_interval_days: "",
    place_id: s(c.placeId ?? c.place_id),
    latitude: s(c.lat),
    longitude: s(c.lng),
    source: opts.source ?? "local_search",
    website_status: s(opts.websiteStatus ?? ""),
    identity_status: s(c.identityStatus ?? c.identity_status),
    excluded_from_cohort: s(Boolean(c.excludedFromCohort ?? c.excluded_from_cohort)),
    source_program_id: s(c.sourceProgramId ?? c.source_program_id),
    collected_at: dateOnly(c.createdAt ?? c.created_at),
    priority_signals: signals != null ? JSON.stringify(signals) : "",
  };
}

/** A prep contact row → OF-1 contacts row, linked to its company by company_ref.
 * `possible`: nobody has checked that this person is a contact there. */
export function contactToRow(k: Record<string, unknown>, companyRef: string, possible: boolean): CsvRow {
  return {
    company_ref: s(companyRef),
    company_id: "",
    first_name: s(k.firstName ?? k.first_name),
    last_name: s(k.lastName ?? k.last_name),
    title: s(k.title),
    email: s(k.email),
    phone: s(k.phone),
    role_category: s(k.roleCategory ?? k.role_category),
    current_status: s(k.currentStatus ?? k.current_status),
    is_suggested_decision_maker: s(Boolean(k.isSuggestedDecisionMaker ?? k.is_suggested_decision_maker)),
    is_possible_contact: s(possible),
    // OF: source_data | website ("source" is the DB value for file contacts).
    source: k.source === "source" ? "source_data" : s(k.source ?? "website"),
    evidence_url: s(k.evidenceUrl ?? k.evidence_url),
  };
}

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Serialize rows to CSV text with the given column order and a header row. */
export function toCsv(columns: readonly string[], rows: CsvRow[]): string {
  const lines = [columns.join(",")];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c] ?? "")).join(","));
  return lines.join("\n") + "\n";
}
