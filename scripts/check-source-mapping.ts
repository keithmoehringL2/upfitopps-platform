// Pure unit tests for the SH-1 source mapping core. Run: npm run test:prep-mapping
import {
  applyMapping,
  autoMapHeaders,
  distinctValues,
  DONT_IMPORT,
  suggestOwnerMap,
  suggestStatusMap,
  validateMapping,
  type MappingSpec,
  type Rep,
} from "@/lib/prep/source-mapping";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// ── auto-map ─────────────────────────────────────────────────────────────────
{
  const m = autoMapHeaders(["Business Name", "Address Line 1", "Address Line 2", "City", "ST", "Zip Code", "Phone #", "Sales Rep", "Customer Status"]);
  check("auto: business name → company_name", m["Business Name"] === "company_name");
  check("auto: address line 1 → address", m["Address Line 1"] === "address");
  check("auto: address line 2 → unit", m["Address Line 2"] === "unit");
  check("auto: zip code → zip", m["Zip Code"] === "zip");
  check("auto: sales rep → owner", m["Sales Rep"] === "owner");
  check("auto: customer status → status", m["Customer Status"] === "status");
  check("auto: ST not matched (left blank)", m["ST"] === "" || m["ST"] === "state", `got ${m["ST"]}`);
}
{
  // Two columns that would map to the same field — only the first wins.
  const m = autoMapHeaders(["Company", "Account Name"]);
  const vals = Object.values(m).filter((v) => v === "company_name");
  check("auto: duplicate target mapped once", vals.length === 1, JSON.stringify(m));
}

// ── validation (name + address|phone) ────────────────────────────────────────
check("validate: name + address ok", validateMapping({ a: "company_name", b: "address" }).ok);
check("validate: name + phone ok", validateMapping({ a: "company_name", b: "phone" }).ok);
check("validate: name alone fails", !validateMapping({ a: "company_name" }).ok);
check("validate: address alone fails (no name)", !validateMapping({ b: "address" }).ok);
check("validate: dont-import address doesn't count", !validateMapping({ a: "company_name", b: DONT_IMPORT }).ok);

// ── status suggestions ───────────────────────────────────────────────────────
{
  const s = suggestStatusMap(["Active Customer", "Past Customer", "Prospect", "Cold Lead", "Weird"]);
  check("status: active customer → customer", s["Active Customer"] === "customer");
  check("status: past customer → customer", s["Past Customer"] === "customer");
  check("status: prospect → prospect", s["Prospect"] === "prospect");
  check("status: cold lead → prospect", s["Cold Lead"] === "prospect");
  check("status: unknown left unmapped", !("Weird" in s));
}

// ── owner suggestions ────────────────────────────────────────────────────────
const reps: Rep[] = [
  { id: "r1", name: "Dana Lee", email: "dana@dist.com" },
  { id: "r2", name: "Sam Ford", email: "sam@dist.com" },
];
{
  const o = suggestOwnerMap(["dana@dist.com", "Sam Ford", "Unknown Person"], reps);
  check("owner: by email", o["dana@dist.com"] === "r1");
  check("owner: by name", o["Sam Ford"] === "r2");
  check("owner: unknown left unmapped", !("Unknown Person" in o));
}

// ── applyMapping ─────────────────────────────────────────────────────────────
{
  const headers = ["Name", "Street", "Phone", "Rep", "Stage"];
  const rows = [
    { Name: "Acme Co", Street: "123 Main St", Phone: "555-1212", Rep: "Dana Lee", Stage: "Customer" },
    { Name: "Beta LLC", Street: "", Phone: "555-3434", Rep: "Nobody", Stage: "Lead" },
  ];
  const spec: MappingSpec = {
    columnMap: { Name: "company_name", Street: "address", Phone: "phone", Rep: "owner", Stage: "status" },
    statusMap: { Customer: "customer", Lead: "prospect" },
    ownerMap: { "Dana Lee": "r1" }, // "Nobody" intentionally left unmapped
  };
  const out = applyMapping(headers, rows, spec, reps);
  check("apply: row1 name", out[0].values.company_name === "Acme Co");
  check("apply: row1 status customer", out[0].status === "customer");
  check("apply: row1 owner resolved to r1 + email", out[0].ownerUserId === "r1" && out[0].ownerEmail === "dana@dist.com");
  check("apply: row1 no issues", out[0].issues.length === 0, JSON.stringify(out[0].issues));
  check("apply: row2 status prospect", out[1].status === "prospect");
  check("apply: row2 unknown owner issue", out[1].issues.some((i) => i.code === "unknown_owner"));
}
{
  // Unmapped status value → issue.
  const headers = ["Name", "Phone", "Stage"];
  const rows = [{ Name: "Gamma", Phone: "555", Stage: "Mystery" }];
  const spec: MappingSpec = { columnMap: { Name: "company_name", Phone: "phone", Stage: "status" }, statusMap: {}, ownerMap: {} };
  const out = applyMapping(headers, rows, spec, reps);
  check("apply: unmapped status issue", out[0].issues.some((i) => i.code === "unmapped_status"));
  check("apply: status null when unmapped", out[0].status === null);
}
{
  // distinctValues
  const headers = ["Stage"];
  const rows = [{ Stage: "A" }, { Stage: "B" }, { Stage: "A" }, { Stage: "" }];
  const vals = distinctValues(headers, rows, { Stage: "status" }, "status");
  check("distinct: dedupes + drops blanks", vals.length === 2 && vals.join(",") === "A,B");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
