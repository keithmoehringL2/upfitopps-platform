// Client data processor (CP-1..3): turn SH-1 canonical rows into the staging
// records the worker processes. Pure (no DB) so it can be unit-tested.
//
// The client file is the authority (CP-2/CP-3): every value here is the
// client's, status + owner come only from the file, and `clientFields` records
// which record fields the client actually supplied so the worker can tell a
// client value from one it later fills in from Google or the website.

import type { CanonicalRow } from "@/lib/prep/source-mapping";

export interface ClientContact {
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
}

export interface ClientRecord {
  rowNumber: number;
  name: string;
  street: string | null;
  unit: string | null;
  city: string | null;
  state: string | null;
  zip5: string | null;
  phone: string | null;
  website: string | null;
  industry: string | null;
  status: "customer" | "prospect" | null;
  ownerId: string | null;
  ownerEmail: string | null;
  programCode: string | null;
  totalVehicles: number | null;
  truckCount: number | null;
  vanCount: number | null;
  contact: ClientContact | null;
  /** Record fields (worker column names) that came from the client file. */
  clientFields: string[];
}

const v = (s: string | undefined): string | null => {
  const t = (s ?? "").trim();
  return t ? t : null;
};

function toInt(s: string | undefined): number | null {
  const t = (s ?? "").replace(/[,\s]/g, "");
  if (!/^\d+(\.0+)?$/.test(t)) return null;
  return parseInt(t, 10);
}

/** Split a full name: the first token is the first name, the rest the last name
 * ("Dana Lee" → Dana / Lee); "Lee, Dana" is read last-name-first. */
export function splitFullName(full: string): [string | null, string | null] {
  const t = full.trim().replace(/\s+/g, " ");
  if (!t) return [null, null];
  if (t.includes(",")) {
    const [last, first] = t.split(",", 2).map((x) => x.trim());
    return [first || null, last || null];
  }
  const parts = t.split(" ");
  if (parts.length === 1) return [parts[0], null];
  return [parts[0], parts.slice(1).join(" ")];
}

function contactFrom(values: Record<string, string>): ClientContact | null {
  let first = v(values.contact_first_name);
  let last = v(values.contact_last_name);
  if (!first && !last && values.contact_name) [first, last] = splitFullName(values.contact_name);
  const c: ClientContact = {
    firstName: first,
    lastName: last,
    title: v(values.contact_title),
    email: v(values.contact_email)?.toLowerCase() ?? null,
    phone: v(values.contact_phone),
  };
  // A contact needs a name or an email to be worth keeping.
  return c.firstName || c.lastName || c.email ? c : null;
}

export interface ClientIngestResult {
  records: ClientRecord[];
  skipped: { rowNumber: number; reason: string }[];
}

/** Canonical rows → client staging records. Rows without a company name are
 * skipped (and reported); everything else is kept, even with no address/phone
 * (SH-12: kept and marked unverified). */
export function toClientRecords(rows: CanonicalRow[]): ClientIngestResult {
  const records: ClientRecord[] = [];
  const skipped: ClientIngestResult["skipped"] = [];
  for (const r of rows) {
    const x = r.values;
    const name = v(x.company_name);
    if (!name) {
      skipped.push({ rowNumber: r.rowNumber, reason: "no company name" });
      continue;
    }
    const rec: ClientRecord = {
      rowNumber: r.rowNumber,
      name,
      street: v(x.address),
      unit: v(x.unit),
      city: v(x.city),
      state: v(x.state),
      zip5: v(x.zip),
      phone: v(x.phone),
      website: v(x.website),
      industry: v(x.industry),
      status: r.status,
      ownerId: r.ownerUserId,
      ownerEmail: r.ownerEmail,
      programCode: v(x.program_code),
      totalVehicles: toInt(x.total_vehicles),
      truckCount: toInt(x.truck_count),
      vanCount: toInt(x.van_count),
      contact: contactFrom(x),
      clientFields: [],
    };
    for (const f of ["name", "street", "unit", "city", "state", "zip5", "phone", "website", "industry"] as const) {
      if (rec[f]) rec.clientFields.push(f);
    }
    records.push(rec);
  }
  return { records, skipped };
}
