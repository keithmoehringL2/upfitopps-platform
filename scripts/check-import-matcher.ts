import { runDryRun, runContactsDryRun, autoMap, autoMapContacts, higherSource, type DryRunContext, type ExistingCompany } from "@/lib/import/engine";
import { COMPANY_COLUMNS } from "@/lib/prep/of-columns";
import type { MatchTarget } from "@/lib/match/suggest";

const HEADERS = ["company_name", "address", "city", "state", "zip", "phone", "website", "priority_score", "owner_email"];
const colMap: Record<string, string> = Object.fromEntries(HEADERS.map((h) => [h, h]));
const row = (o: Partial<Record<string, string>>) => HEADERS.map((h) => o[h] ?? "");

function ctx(existing: ExistingCompany[]): DryRunContext {
  const existingForMatch: MatchTarget[] = existing.map((e) => ({ id: e.id, name: e.name, phone: null, zip: null, address: e.address }));
  return { existing, existingForMatch, repEmailToId: new Map(), programCodeToId: new Map() };
}
const ex = (o: Partial<ExistingCompany> & { id: string; name: string }): ExistingCompany => ({
  address: null, city: null, domain: null, ownerUserId: null, hasDm: false, hasFollowUp: false, ...o,
});

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); };

// A) Franchise: same name + domain, different streets, no existing → 2 separate creates, both city-appended.
{
  const rows = [HEADERS,
    row({ company_name: "Roto Rooter", address: "100 Main St", city: "Akron", zip: "44301", website: "rotorooter.com" }),
    row({ company_name: "Roto Rooter", address: "200 Oak Ave", city: "Canton", zip: "44702", website: "rotorooter.com" }),
  ];
  const d = runDryRun(rows, colMap, ctx([]));
  check("A franchises stay separate", d.counts.created === 2 && d.counts.updated === 0);
  const names = d.records.map((r) => r.fields.name).sort();
  check("A both city-appended", names[0] === "Roto Rooter Akron" && names[1] === "Roto Rooter Canton", names.join(" | "));
}

// B) Guard: same domain, DIFFERENT names, different streets → 2 creates, NO city append.
{
  const rows = [HEADERS,
    row({ company_name: "Joe Plumbing", address: "100 Main St", city: "Akron", zip: "44301", website: "shared-answering.com" }),
    row({ company_name: "Dave HVAC", address: "200 Oak Ave", city: "Canton", zip: "44702", website: "shared-answering.com" }),
  ];
  const d = runDryRun(rows, colMap, ctx([]));
  const names = d.records.map((r) => r.fields.name).sort();
  check("B shared domain, diff names → no rename", names[0] === "Dave HVAC" && names[1] === "Joe Plumbing", names.join(" | "));
}

// C) In-file dedupe: same street + same name twice → 1 create (last wins).
{
  const rows = [HEADERS,
    row({ company_name: "Acme Co", address: "5 Elm St", city: "Akron", zip: "44301", phone: "3305551111" }),
    row({ company_name: "Acme Co", address: "5 Elm St", city: "Akron", zip: "44301", phone: "3305552222" }),
  ];
  const d = runDryRun(rows, colMap, ctx([]));
  check("C same street+name dedupes", d.counts.created === 1, `created=${d.counts.created}`);
  check("C last row wins", d.records[0].fields.phone === "3305552222");
}

// D) Collision vs existing: rename BOTH (incoming city-appended, existing renamed).
{
  const existing = [ex({ id: "e1", name: "Roto Rooter", address: "100 Main St", city: "Akron", domain: "rotorooter.com" })];
  const rows = [HEADERS,
    row({ company_name: "Roto Rooter", address: "200 Oak Ave", city: "Canton", zip: "44702", website: "rotorooter.com" }),
  ];
  const d = runDryRun(rows, colMap, ctx(existing));
  check("D incoming is a create", d.counts.created === 1 && d.counts.updated === 0);
  check("D incoming city-appended", d.records[0].fields.name === "Roto Rooter Canton", d.records[0].fields.name);
  check("D existing renamed", d.existingRenames.length === 1 && d.existingRenames[0].newName === "Roto Rooter Akron", JSON.stringify(d.existingRenames));
}

// E) Match to existing by street + name → update (no rename).
{
  const existing = [ex({ id: "e1", name: "Acme Co", address: "5 Elm St", city: "Akron" })];
  const rows = [HEADERS,
    row({ company_name: "Acme Co", address: "5 Elm Street", city: "Akron", zip: "44301" }),
  ];
  const d = runDryRun(rows, colMap, ctx(existing));
  check("E street+name → update", d.counts.updated === 1 && d.records[0].matchCompanyId === "e1");
  check("E no rename on a clean match", d.existingRenames.length === 0);
}

// F) Required fields: phone+priority optional; bad priority & missing zip error.
{
  const rows = [HEADERS,
    row({ company_name: "No Phone Co", address: "9 Pine St", city: "Akron", zip: "44301" }), // ok, no phone/priority
    row({ company_name: "Bad Prio", address: "9 Pine St", city: "Canton", zip: "44702", priority_score: "7" }), // invalid
    row({ company_name: "No Zip" }), // missing zip
  ];
  const d = runDryRun(rows, colMap, ctx([]));
  check("F no-phone/no-priority creates", d.records.some((r) => r.label === "No Phone Co" && r.status === "create"));
  check("F priority 7 → invalid_priority", d.errors.some((e) => e.code === "invalid_priority"));
  check("F missing zip → missing_required", d.errors.some((e) => e.code === "missing_required"));
}

// G) Streetless row with a look-alike existing → review.
{
  const existing = [ex({ id: "e1", name: "Lonely Biz", address: "1 Far Rd", city: "Akron" })];
  const rows = [HEADERS,
    row({ company_name: "Lonely Biz", city: "Akron", zip: "44301" }), // no street
  ];
  const d = runDryRun(rows, colMap, ctx(existing));
  check("G streetless look-alike → review", d.counts.review === 1 && d.records[0].status === "review", `review=${d.counts.review}`);
}

// H) Contacts parsing: required first_name, link required, suggested-DM bool.
{
  const H = ["company_ref", "first_name", "last_name", "email", "is_suggested_decision_maker"];
  const rows = [H,
    ["C1", "Jane", "Doe", "jane@x.com", "true"],
    ["", "Bob", "No Link", "bob@x.com", "false"], // unlinked (no ref/id)
    ["C2", "", "Nameless", "n@x.com", "false"], // missing first name
    ["", "", "", "", ""], // empty → missing first name
  ];
  const d = runContactsDryRun(rows, autoMapContacts(H));
  check("H one valid contact", d.records.length === 1 && d.records[0].firstName === "Jane");
  check("H suggested-DM parsed true", d.records[0].isSuggestedDecisionMaker === true);
  check("H unlinked row errors", d.errors.some((e) => e.code === "contact_unlinked"));
  check("H missing first_name errors", d.errors.filter((e) => e.code === "contact_missing_required").length === 2);
}

// H2) Possible contacts: only an explicit false clears it; older files have no column.
{
  const H = ["company_ref", "first_name", "is_possible_contact"];
  const d = runContactsDryRun([H, ["r1", "A", "true"], ["r1", "B", "false"], ["r1", "C", ""]], autoMapContacts(H));
  check("H2 possible contact parsed", d.records.map((r) => r.isPossible).join() === "true,false,true");
  const old = runContactsDryRun([["company_ref", "first_name"], ["r1", "A"]], autoMapContacts(["company_ref", "first_name"]));
  check("H2 no column means possible", old.records[0].isPossible);
}

// I) Contact links via company_id when no company_ref.
{
  const H = ["company_id", "first_name", "email"];
  const d = runContactsDryRun([H, ["comp-123", "Al", "al@x.com"]], autoMapContacts(H));
  check("I company_id link captured", d.records.length === 1 && d.records[0].companyId === "comp-123" && d.records[0].companyRef === null);
}

// J) Data-prep export (OF-1) headers: every platform column auto-maps.
{
  const m = autoMap([...COMPANY_COLUMNS]);
  const want: Record<string, string> = {
    company_id: "company_id", status: "status", place_id: "place_id", latitude: "latitude", longitude: "longitude",
    industry: "vio_industry", fleet_mix: "model_mix", company_ref: "company_ref",
  };
  check("J export columns auto-map", Object.entries(want).every(([h, f]) => m[h] === f), JSON.stringify(m));
  check("J address_type auto-maps", m.address_type === "address_type");
  check("J source maps to lead source", m.source === "source");
  check("J prep-only columns left out", m.priority_signals === "" && m.identity_status === "");
}

// K) status, Place ID and coordinates carry through; a bad status errors.
{
  const H = ["company_name", "address", "zip", "status", "place_id", "latitude", "longitude"];
  const d = runDryRun([H,
    ["Acme", "1 Main St", "77001", "customer", "PID1", "29.76", "-95.36"],
    ["Bolt", "2 Main St", "77001", "", "", "abc", ""],
    ["Crud", "3 Main St", "77001", "opp", "", "", ""],
  ], autoMap(H), ctx([]));
  const a = d.records.find((r) => r.label === "Acme")!;
  const b = d.records.find((r) => r.label === "Bolt")!;
  check("K status customer kept", a.lifecycleState === "customer");
  check("K place + coords kept", a.fields.placeId === "PID1" && a.fields.latitude === 29.76 && a.fields.longitude === -95.36);
  check("K blank status / bad coord → null", b.lifecycleState === null && b.fields.latitude === null);
  check("K status opp rejected", d.errors.some((e) => e.label === "Crud" && e.code === "invalid_status"));
}

// K2) Residential / commercial: any case is taken; unknown or blank is null.
{
  const H = ["company_name", "address", "zip", "address_type"];
  const d = runDryRun([H,
    ["Acme", "1 Main St", "77001", "Commercial"],
    ["Bolt", "2 Main St", "77001", "residential"],
    ["Crud", "3 Main St", "77001", "unknown"],
  ], autoMap(H), ctx([]));
  const t = (l: string) => d.records.find((r) => r.label === l)?.fields.addressType;
  check("K2 address type", t("Acme") === "commercial" && t("Bolt") === "residential" && t("Crud") === null && d.errors.length === 0);
}

// L) Resync: company_id naming an existing company updates it, whatever the street.
{
  const existing = [ex({ id: "c-1", name: "Old Name", address: "9 Far Rd", city: "Akron" })];
  const H = ["company_id", "company_name", "address", "zip"];
  const d = runDryRun([H,
    ["c-1", "New Name", "1 New St", "44301"],
    ["c-missing", "Other Co", "2 New St", "44301"],
  ], autoMap(H), ctx(existing));
  const r1 = d.records.find((r) => r.label === "New Name")!;
  const r2 = d.records.find((r) => r.label === "Other Co")!;
  check("L id match updates that company", r1.status === "update" && r1.matchCompanyId === "c-1");
  check("L unknown id falls through to create", r2.status === "create" && r2.matchCompanyId === null);
}

// M) Lead source: export values normalize; the higher source wins in-file; junk errors.
{
  const H = ["company_name", "address", "zip", "website", "source"];
  const d = runDryRun([H,
    ["Acme", "1 Main St", "77001", "acme.com", "vio"],
    ["Acme", "1 Main St", "77001", "acme.com", "local_search"], // same company, lower source
    ["Bolt", "2 Main St", "77001", "", "client"],
    ["Cog", "3 Main St", "77001", "", ""],
    ["Dud", "4 Main St", "77001", "", "facebook"],
  ], autoMap(H), ctx([]));
  const by = (n: string) => d.records.find((r) => r.label === n)!;
  check("M in-file keeps the higher source", by("Acme").leadSource === "vio");
  check("M client → customer data", by("Bolt").leadSource === "customer_data");
  check("M blank → null (defaults to customer data)", by("Cog").leadSource === null);
  check("M unknown source errors", d.errors.some((e) => e.label === "Dud" && e.code === "invalid_source"));
  check("M ranking", higherSource("vio", "local_search") === "vio" && higherSource("vio", "customer_data") === "customer_data" && higherSource(null, "vio") === "vio");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
