import { runDryRun, runContactsDryRun, autoMapContacts, type DryRunContext, type ExistingCompany } from "@/lib/import/engine";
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

// I) Contact links via company_id when no company_ref.
{
  const H = ["company_id", "first_name", "email"];
  const d = runContactsDryRun([H, ["comp-123", "Al", "al@x.com"]], autoMapContacts(H));
  check("I company_id link captured", d.records.length === 1 && d.records[0].companyId === "comp-123" && d.records[0].companyRef === null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
