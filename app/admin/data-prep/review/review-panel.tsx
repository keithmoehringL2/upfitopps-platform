"use client";

import { createContext, useContext, useEffect, useRef, useState, useTransition, type CSSProperties } from "react";

import { listIndustriesAction } from "@/lib/prep/actions";
import { fmtRunTime, runStatusTag, RunsTable } from "../runs-table";
import {
  commitCompanyReviewAction,
  openRunForReviewAction,
  listReviewItemsAction,
  getRunSummaryAction,
  resolveCompanyIssuesAction,
  resolveReviewItemAction,
  updateCompanyFieldsAction,
  type ReviewCompanyField,
  type ReviewItem,
  type RunPageRow,
} from "@/lib/prep/panel-actions";

interface Distributor { id: string; name: string; }

// ── floating website panel ──────────────────────────────────────────────────
// "Open website" shows the site in a panel docked to the right of the screen, so
// the reviewer can check it next to the card without leaving the page. Many sites
// refuse to be shown inside another page (X-Frame-Options / CSP); for those the
// panel stays blank and "Open in new tab" is one click away. Cmd/Ctrl-click on
// the button still opens a new tab directly.
// L2's industry list, loaded once by the panel, for the Industry picker on cards.
const IndustriesContext = createContext<string[]>([]);

// The VIO SIC → industry mapping is sometimes wrong; the reviewer can correct it.
function IndustrySelect({ value, onChange, style }: { value: string; onChange: (v: string) => void; style?: CSSProperties }) {
  const industries = useContext(IndustriesContext);
  const options = value && !industries.includes(value) ? [value, ...industries] : industries;
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} style={{ fontSize: 13, ...style }} aria-label="Industry">
      <option value="">Industry…</option>
      {options.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}

// Priority 1–5 (5 = highest), the same scale as the calculated priority_score.
function PrioritySelect({ value, onChange, style }: { value: string; onChange: (v: string) => void; style?: CSSProperties }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} style={{ fontSize: 13, ...style }} aria-label="Priority">
      <option value="">Priority…</option>
      {["5", "4", "3", "2", "1"].map((n) => <option key={n} value={n}>Priority {n}{n === "5" ? " (highest)" : n === "1" ? " (lowest)" : ""}</option>)}
    </select>
  );
}

type OpenSite = (url: string, label?: string) => void;
const SitePanelContext = createContext<OpenSite | null>(null);

function OpenSiteButton({ url, label }: { url: string; label?: string }) {
  const open = useContext(SitePanelContext);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="btn"
      style={{ fontSize: 13, textDecoration: "none", whiteSpace: "nowrap" }}
      onClick={(e) => {
        if (!open || e.metaKey || e.ctrlKey || e.shiftKey) return; // new tab as usual
        e.preventDefault();
        open(url, label);
      }}
    >
      Open website ↗
    </a>
  );
}

const SITE_PANEL_WIDTH = "min(48vw, 780px)";

function SitePanel({ site, onClose }: { site: { url: string; label?: string }; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside
      style={{
        position: "fixed", top: 0, right: 0, bottom: 0, width: SITE_PANEL_WIDTH, zIndex: 50,
        display: "flex", flexDirection: "column", background: "#fff",
        borderLeft: "1px solid var(--divider)", boxShadow: "-8px 0 24px rgba(0,0,0,0.12)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderBottom: "1px solid var(--divider)" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {site.label && <div style={{ fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{site.label}</div>}
          <div style={{ fontSize: 12, color: "var(--neutral-600)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{site.url}</div>
        </div>
        <a href={site.url} target="_blank" rel="noopener noreferrer" className="btn" style={{ fontSize: 12, textDecoration: "none", whiteSpace: "nowrap" }}>Open in new tab ↗</a>
        <button className="btn" style={{ fontSize: 12 }} onClick={onClose} aria-label="Close website panel">Close ✕</button>
      </div>
      <div style={{ fontSize: 12, color: "var(--neutral-600)", padding: "6px 12px", background: "var(--neutral-100, #f5f5f4)" }}>
        Blank or &ldquo;refused to connect&rdquo;? That site doesn&rsquo;t allow being shown here — use Open in new tab.
      </div>
      <iframe
        key={site.url}
        src={site.url}
        title={site.label ? `${site.label} website` : "Company website"}
        referrerPolicy="no-referrer"
        style={{ flex: 1, width: "100%", border: 0 }}
      />
    </aside>
  );
}

const ENTITY_LABELS: Record<string, string> = {
  person: "Individual / person",
  holding_company: "Holding company",
  lessor_or_dealer: "Dealer / fleet lessor registered",
};

const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review", M2: "List confirmations", M3: "VIO entity check",
  M4: "Identity & name", M6: "Preview errors",
};

// A friendlier "type" than the raw queue — M4 splits into three real cases.
function itemType(it: ReviewItem): string {
  const kind = ((it.payload ?? {}) as Payload).kind as string | undefined;
  if (it.queue === "M1") return "duplicate";
  if (it.queue === "M4") {
    if (kind === "site_blocked") return "site_blocked";
    if (kind === "site_location") return "site_location";
    if (kind === "address_check") return "address";
    if (kind === "listing" || kind === "website" || kind === "industry") return kind;
    return "identity";
  }
  return it.queue;
}
const TYPE_LABELS: Record<string, string> = {
  duplicate: "Possible duplicate",
  site_blocked: "Website blocked",
  site_location: "Website address needs checking",
  listing: "Google listing not confirmed",
  website: "Website missing or doesn't match",
  industry: "Industry needs checking",
  address: "Address not verified",
  identity: "Name / identity",
  M2: "List confirmations", M3: "VIO entity check", M6: "Preview errors",
};
// Older VIO items hold the registration under `google` and don't say so; newer
// ones carry compared_with.
function comparedLabel(p: Payload, tool?: string): string {
  return (p.compared_with ?? (tool === "vio" ? "vio" : "google")) === "vio" ? "VIO registration" : "Google listing";
}
const LISTING_TITLES: Record<string, string> = {
  no_listing: "No Google listing under this name — look the company up",
  name_only: "Google listing has the same name, but nothing else matches — is it this company?",
  close_name: "Google listing has a similar name — is it this company?",
  several_listings: "Several Google listings share this name — is this the right one?",
  different_trade: "Google lists this as a different kind of business — is it this company?",
  closed: "Google says this business is permanently closed",
};
const WEBSITE_TITLES: Record<string, string> = {
  site_rejected: "The website is under a different name",
  site_unreachable: "The website didn't load — check it or find the right one",
  social_only: "Only a social media page, no website of its own",
  no_website: "No website on its Google listing — check whether it has one",
};
const SUPPORT_LABELS: Record<string, string> = { phone: "phone", street: "street address", zip: "ZIP", city: "city" };
const REASON_CODES = ["confirmed_match", "not_a_match", "keep_separate", "corrected", "excluded", "verified"];
const COMPANY_FIELDS: [ReviewCompanyField, string][] = [
  ["name", "Company name"], ["address", "Street"], ["city", "City"],
  ["state", "State"], ["zip5", "ZIP"], ["phone", "Phone"], ["industry", "Industry"], ["priority", "Priority"],
];

type Payload = Record<string, unknown>;

function itemTitle(it: ReviewItem): string {
  const p = (it.payload ?? {}) as Payload;
  const kind = p.kind as string | undefined;
  const reason = p.reason as string | undefined;
  if (kind === "site_location") {
    if (reason === "site_diff_city") return "Website address is in a different city than the Google listing";
    if (reason === "site_nearest_no_match") return "No site location clearly matched the listing — nearest one used";
    return "Website location differs from the Google listing";
  }
  if (kind === "site_blocked") return "Website couldn't be read (blocked) — verify in a browser";
  if (kind === "address_check") {
    if (reason === "no_match") return "Address not found by USPS (Smarty) — look it up and correct it";
    if (reason === "undeliverable") return "USPS says this address isn't deliverable — look it up and correct it";
    if (reason === "missing") return "No street address — look it up and add it";
    return "Address wasn't verified — look it up and confirm it";
  }
  if (kind === "listing") return LISTING_TITLES[reason ?? ""] ?? "Google listing needs confirming";
  if (kind === "website") return WEBSITE_TITLES[reason ?? ""] ?? "Website needs checking";
  if (kind === "industry") {
    if (reason === "industry_unknown") return "Industry unknown — pick one below";
    if (reason === "industry_unsupported") return "Only the VIO record gives this industry — check what the company does";
    return "Doesn't look like the industry you asked for";
  }
  if (it.queue === "M1") return "Possible duplicate — two records may be the same company";
  if (it.queue === "M4") return "Business name / identity needs confirming";
  return QUEUE_LABELS[it.queue] ?? it.queue;
}

function fmtAddr(a: unknown): string {
  if (!a || typeof a !== "object") return "—";
  const o = a as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const line1 = [s("street"), s("unit")].filter(Boolean).join(" ");
  const line2 = [s("city"), s("state"), s("zip5")].filter(Boolean).join(", ");
  const parts = [line1, line2].filter(Boolean).join(" · ");
  const phone = s("phone");
  return [parts, phone].filter(Boolean).join(" — ") || "—";
}

const detailLabel: React.CSSProperties = { fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--neutral-600)" };
const contactsHeading: React.CSSProperties = { fontSize: 13, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.6, color: "var(--accent-700, #4338ca)", borderBottom: "2px solid var(--accent-200, #c7d2fe)", paddingBottom: 3, marginTop: 2 };

function CompareBox({ label, main, sub, tint }: { label: string; main: string; sub?: string; tint?: boolean }) {
  return (
    <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: tint ? "var(--accent-100, #eef2ff)" : "var(--neutral-100, #f5f5f4)" }}>
      <div style={detailLabel}>{label}</div>
      <div style={{ fontSize: 13 }}>{main}</div>
      {sub && <div style={{ fontSize: 13, color: "var(--neutral-700)", overflowWrap: "anywhere" }}>{sub}</div>}
    </div>
  );
}

function ItemDetails({ payload, tool }: { payload: unknown; tool?: string }) {
  const p = (payload ?? {}) as Payload;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  if (p.kind === "listing") {
    const vio = (p.vio ?? {}) as Payload;
    const g = p.listing as Payload | null;
    const support = ((p.support as string[] | undefined) ?? []).map((x) => SUPPORT_LABELS[x] ?? x);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <CompareBox label="VIO registration" main={text(vio.name) || "—"} sub={fmtAddr(vio)} />
          {g && <CompareBox tint label={p.filled ? "Google listing (used below)" : p.reason === "no_listing" ? "Google's closest result (different name, not used)" : "Google suggested (not used)"} main={text(g.name) || "—"} sub={[fmtAddr(g), text(g.website)].filter(Boolean).join(" · ")} />}
        </div>
        {g && <div style={{ fontSize: 13 }}><span style={detailLabel}>Also matches:</span> {support.join(", ") || (p.reason === "no_listing" ? "nothing" : "nothing besides the name")}</div>}
      </div>
    );
  }
  if (p.kind === "industry" && !p.vio) {
    return <div style={{ fontSize: 13 }}><span style={detailLabel}>On the record:</span> {text(p.value) ? `${text(p.value)} (not on our industry list)` : "nothing"}</div>;
  }
  if (p.kind === "industry") {
    const from = p.source === "website" ? "Website says" : p.source === "google" ? "Google says" : "VIO says";
    return (
      <div style={{ fontSize: 13 }}>
        <span style={detailLabel}>{from}:</span> {text(p.value) || "nothing we recognize"}
        {" · "}<span style={detailLabel}>VIO registration:</span> {text(((p.vio ?? {}) as Payload).industry) || "—"}
      </div>
    );
  }
  if (p.kind === "website" && p.reason === "site_rejected" && p.google_name) {
    const names = Array.isArray(p.site_names) ? (p.site_names as unknown[]).map(text).filter(Boolean) : [];
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <CompareBox label="Google listing (used below)" main={text(p.google_name)} sub="" />
          <CompareBox tint label="Website" main={text(p.site_name) || names.slice(0, 3).join(" · ") || "No name found"} sub={text(p.root_domain)} />
        </div>
        <div style={{ fontSize: 13 }}>
          {p.has_signal
            ? "The website shows this company's phone or address, so it may be the same business under a newer name."
            : "This company's phone and address weren't found on the website."}
          {" "}If the website is right, change the name below; if not, remove the website.
        </div>
      </div>
    );
  }
  if (p.kind === "website") {
    return text(p.root_domain) ? <div style={{ fontSize: 13, overflowWrap: "anywhere" }}><span style={detailLabel}>Website:</span> {text(p.root_domain)}</div> : null;
  }
  // Site-location: show Google listing vs the website value side by side.
  if (p.google && p.chosen) {
    return (
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
          <div style={detailLabel}>{comparedLabel(p, tool)}</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.google)}</div>
        </div>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--accent-100, #eef2ff)" }}>
          <div style={detailLabel}>Website (chosen)</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.chosen)}</div>
        </div>
      </div>
    );
  }
  // Otherwise show a few known fields, readably.
  const rows: [string, string][] = [];
  if (typeof p.root_domain === "string") rows.push(["Domain", p.root_domain]);
  if (typeof p.score === "number") rows.push(["Match score", String(p.score)]);
  if (Array.isArray(p.site_names) && p.site_names.length) rows.push(["Names on site", (p.site_names as unknown[]).join(", ")]);
  if (p.has_signal === false) rows.push(["Site signal", "no phone/address found on the site"]);
  if (typeof p.reason === "string") rows.push(["Reason", p.reason]);
  if (!rows.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ fontSize: 13 }}><span style={detailLabel}>{k}:</span> {v}</div>
      ))}
    </div>
  );
}

// Inline-edit field: shows as plain text, becomes an input on hover/focus. Value
// lives in local card state; nothing is written until Resolve. (`.ie` styles are
// injected once at the panel root.)
function InlineField({ value, onChange, placeholder, style }: { value: string; onChange: (v: string) => void; placeholder?: string; style?: CSSProperties }) {
  return <input className="ie" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={style} />;
}

interface DraftContact { id: string | null; firstName: string; lastName: string; title: string; dm: boolean; key: string }

// One card per company for the per-company queues (M4 identity / website /
// location / address). The company's fields and contacts
// appear once, inline-editable; above them, a checklist of every open issue on
// that company, each with its own detail (Google-vs-website compare with
// quick-fill, names found on the site, a Maps lookup...). Issues flagged on
// different registrations of the same company land on the same card. Resolve
// commits the edits and closes every listed issue; Exclude holds the company
// back; Skip defers them all. Reason code sits left of Resolve.
function CompanyReviewCard({ items, onReload, tool }: { items: ReviewItem[]; onReload: () => void; tool?: string }) {
  const item = items[0];
  const c = item.company;
  const link = items.find((x) => x.link)?.link ?? null;
  const [co, setCo] = useState(() => ({
    name: c?.name ?? "", website: c?.website ?? "", address: c?.address ?? "",
    city: c?.city ?? "", state: c?.state ?? "", zip5: c?.zip5 ?? "",
    phone: c?.phone ?? "", email: c?.email ?? "", industry: c?.industry ?? "", priority: c?.priority ?? "",
  }));
  const [contacts, setContacts] = useState<DraftContact[]>(() =>
    item.contacts.map((k, i) => ({ id: k.id, firstName: k.firstName ?? "", lastName: k.lastName ?? "", title: k.title ?? "", dm: k.isSuggestedDecisionMaker, key: k.id ?? `init-${i}` })),
  );
  const [removed, setRemoved] = useState<string[]>([]);
  const [listing, setListing] = useState<{ itemId: string; use: "google" | "vio" } | null>(null);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const nextKey = useRef(0);
  const ids = items.map((x) => x.id);

  const setField = (f: keyof typeof co, v: string) => setCo((p) => ({ ...p, [f]: v }));
  function fillFrom(src: unknown) {
    const o = (src ?? {}) as Record<string, string>;
    const addr = [o.street, o.unit].filter(Boolean).join(" ");
    setCo((prev) => ({ ...prev, address: addr || prev.address, city: o.city ?? prev.city, state: o.state ?? prev.state, zip5: o.zip5 ?? prev.zip5, phone: o.phone ?? prev.phone }));
  }
  // Take the whole company from one side of a flagged Google listing. Choosing VIO
  // also drops the listing's website; Resolve attaches or removes its Place ID.
  function pickListing(it: ReviewItem, use: "google" | "vio") {
    const p = (it.payload ?? {}) as Payload;
    const src = ((use === "google" ? p.listing : p.vio) ?? {}) as Record<string, string | null>;
    const hasStreet = Boolean(src.street);
    setListing({ itemId: it.id, use });
    setCo((prev) => ({
      ...prev,
      name: src.name || prev.name,
      website: use === "google" ? src.website || "" : "",
      phone: src.phone || (use === "vio" ? "" : prev.phone),
      ...(hasStreet || use === "vio"
        ? { address: [src.street, src.unit].filter(Boolean).join(" "), city: src.city ?? "", state: src.state ?? "", zip5: src.zip5 ?? "" }
        : {}),
    }));
  }
  const patch = (key: string, p: Partial<DraftContact>) => setContacts((cur) => cur.map((x) => (x.key === key ? { ...x, ...p } : x)));
  function removeRow(x: DraftContact) {
    if (x.id) setRemoved((r) => [...r, x.id!]);
    setContacts((cur) => cur.filter((y) => y.key !== x.key));
  }
  const addRow = () => setContacts((cur) => [...cur, { id: null, firstName: "", lastName: "", title: "", dm: false, key: `new-${nextKey.current++}` }]);

  function run(fn: () => Promise<{ ok: true } | { error: string }>) {
    start(async () => {
      const r = await fn();
      if ("error" in r) {
        setMsg(r.error === "industry_required" ? "Pick an industry before resolving, or exclude the company." : `Couldn't save: ${r.error}`);
        return;
      }
      setMsg(null); onReload();
    });
  }
  function resolve() {
    if (!reason) { setErr(true); return; }
    run(() => commitCompanyReviewAction(ids, {
      companyId: c?.id ?? null,
      company: co,
      contacts: contacts.map((x) => ({ id: x.id ?? undefined, firstName: x.firstName, lastName: x.lastName, title: x.title, isSuggestedDecisionMaker: x.dm })),
      removedContactIds: removed,
      listing: listing ?? undefined,
    }, reason));
  }

  // Registrations behind this company that were flagged under another name.
  const regNames = [...new Set(items.map((x) => (x.payload as Payload)?.record_name).filter((v): v is string => typeof v === "string"))];
  const showRegs = regNames.length > 1 || (regNames.length === 1 && regNames[0] !== (c?.name ?? ""));
  // The same issue flagged on several registrations shows once, naming each.
  const issues: { key: string; first: ReviewItem; regs: string[] }[] = [];
  for (const it of items) {
    const p = (it.payload ?? {}) as Payload;
    const key = `${it.queue}:${String(p.kind ?? "")}:${String(p.reason ?? "")}`;
    let g = issues.find((x) => x.key === key);
    if (!g) { g = { key, first: it, regs: [] }; issues.push(g); }
    if (typeof p.record_name === "string" && !g.regs.includes(p.record_name)) g.regs.push(p.record_name);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
      {/* Checklist of every open issue on this company */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "8px 10px", borderRadius: 8, background: "var(--warning-100, #fef3c7)" }}>
        <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5, color: "var(--warning-800, #92400e)" }}>
          {issues.length === 1 ? "1 issue to resolve" : `${issues.length} issues to resolve`}
        </div>
        {issues.map(({ key, first: it, regs }) => {
          const p = (it.payload ?? {}) as Payload;
          const hasCompare = Boolean(p.google) && Boolean(p.chosen);
          return (
            <div key={key} style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 6, borderTop: "1px solid color-mix(in srgb, var(--warning-800, #92400e) 15%, transparent)" }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--warning-800, #92400e)", display: "flex", gap: 6 }}>
                <span aria-hidden>☐</span>
                <span>
                  {itemTitle(it)}
                  {showRegs && regs.length > 0 && (
                    <span style={{ fontWeight: 400, color: "var(--neutral-700)" }}> · registered as {regs.join(" and ")}</span>
                  )}
                </span>
              </div>
              {it.queue === "M4" && <ItemDetails payload={it.payload} tool={tool} />}
              {p.kind === "listing" && Boolean(p.listing) && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => pickListing(it, "google")} disabled={pending} aria-pressed={listing?.use === "google"}>
                    {listing?.use === "google" ? "✓ " : ""}Same company: use Google
                  </button>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => pickListing(it, "vio")} disabled={pending} aria-pressed={listing?.use === "vio"}>
                    {listing?.use === "vio" ? "✓ " : ""}Not this company: use VIO
                  </button>
                </div>
              )}
              {hasCompare && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                  <span style={detailLabel}>Fill from:</span>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(p.google)} disabled={pending}>{comparedLabel(p, tool)}</button>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(p.chosen)} disabled={pending}>Website</button>
                </div>
              )}
              {(p.kind === "address_check" || p.kind === "listing" || p.kind === "website") && (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([co.name, co.address, co.city, co.state, co.zip5].filter(Boolean).join(", "))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 13, color: "var(--accent-700)", alignSelf: "flex-start" }}
                >
                  Look up on Google Maps ↗
                </a>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 10, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
        <InlineField value={co.name} onChange={(v) => setField("name", v)} placeholder="Company name" style={{ fontSize: 18, fontWeight: 600, flex: "1 1 240px" }} />
        <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
          <InlineField value={co.website} onChange={(v) => setField("website", v)} placeholder="website" style={{ fontSize: 13, color: "var(--accent-700)", minWidth: 200, textAlign: "right" }} />
          {link && <OpenSiteButton url={link} label={co.name || c?.name || undefined} />}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "2.2fr 1.3fr 0.7fr 0.9fr", gap: 6 }}>
        <InlineField value={co.address} onChange={(v) => setField("address", v)} placeholder="Street" style={{ fontSize: 13 }} />
        <InlineField value={co.city} onChange={(v) => setField("city", v)} placeholder="City" style={{ fontSize: 13 }} />
        <InlineField value={co.state} onChange={(v) => setField("state", v)} placeholder="State" style={{ fontSize: 13 }} />
        <InlineField value={co.zip5} onChange={(v) => setField("zip5", v)} placeholder="ZIP" style={{ fontSize: 13 }} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 0.8fr", gap: 6, alignItems: "center" }}>
        <InlineField value={co.phone} onChange={(v) => setField("phone", v)} placeholder="Phone" style={{ fontSize: 13 }} />
        <InlineField value={co.email} onChange={(v) => setField("email", v)} placeholder="Email" style={{ fontSize: 13 }} />
        <IndustrySelect value={co.industry} onChange={(v) => setField("industry", v)} />
        <PrioritySelect value={co.priority} onChange={(v) => setField("priority", v)} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={contactsHeading}>Contacts</div>
        {contacts.length === 0 && <div style={{ fontSize: 13, color: "var(--neutral-600)" }}>No contacts. Add one if you found a real person.</div>}
        {contacts.map((x) => (
          <div key={x.key} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.4fr auto auto", gap: 6, alignItems: "center" }}>
            <InlineField value={x.firstName} onChange={(v) => patch(x.key, { firstName: v })} placeholder="First" style={{ fontSize: 13 }} />
            <InlineField value={x.lastName} onChange={(v) => patch(x.key, { lastName: v })} placeholder="Last" style={{ fontSize: 13 }} />
            <InlineField value={x.title} onChange={(v) => patch(x.key, { title: v })} placeholder="Title" style={{ fontSize: 13 }} />
            <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12, whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={x.dm} onChange={(e) => patch(x.key, { dm: e.target.checked })} />
              Decision-maker
            </label>
            <button className="btn" title="Remove contact" style={{ fontSize: 13, padding: "2px 9px", lineHeight: 1 }} onClick={() => removeRow(x)}>×</button>
          </div>
        ))}
        <button className="btn" style={{ fontSize: 12, alignSelf: "flex-start" }} onClick={addRow}>+ Add contact</button>
      </div>

      {msg && <div style={{ fontSize: 12, color: "var(--danger-600, #dc2626)" }}>{msg}</div>}

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <select
          className="input"
          value={reason}
          onChange={(e) => { setReason(e.target.value); setErr(false); }}
          style={{ fontSize: 13, borderColor: err ? "var(--danger-500, #dc2626)" : undefined }}
        >
          <option value="">Reason code…</option>
          {REASON_CODES.map((rc) => <option key={rc} value={rc}>{rc}</option>)}
        </select>
        <button className="btn btn-primary" onClick={resolve} disabled={pending || !reason}>
          {issues.length > 1 ? `Resolve all ${issues.length}` : "Resolve"}
        </button>
        <button className="btn" onClick={() => run(() => resolveCompanyIssuesAction(ids, c?.id ?? null, "resolved", reason || "excluded", "exclude"))} disabled={pending}>Exclude</button>
        <button className="btn" onClick={() => run(() => resolveCompanyIssuesAction(ids, null, "skipped", "skipped"))} disabled={pending}>Skip</button>
        {err && <span style={{ fontSize: 12, color: "var(--danger-600, #dc2626)" }}>← pick a reason code first</span>}
      </div>
    </div>
  );
}

export function ReviewPanel({ distributors, tool }: { distributors: Distributor[]; tool?: string }) {
  const [distId, setDistId] = useState<string>("");
  const [run, setRun] = useState<RunPageRow | null>(null);
  const runId = run?.id ?? "";
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [errId, setErrId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState<Record<string, boolean>>({}); // by item id
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<ReviewCompanyField, string>>>>({}); // by company id
  const [savedCo, setSavedCo] = useState<Record<string, boolean>>({}); // by company id
  const [pending, start] = useTransition();
  const [site, setSite] = useState<{ url: string; label?: string } | null>(null);
  // With the website panel open, the review column stretches to fill the space
  // left of the panel (the page is centered, so measure where the column starts).
  const colRef = useRef<HTMLDivElement>(null);
  const [fillWidth, setFillWidth] = useState<number | null>(null);
  useEffect(() => {
    if (!site) { setFillWidth(null); return; }
    const measure = () => {
      const el = colRef.current;
      if (!el) return;
      const panel = Math.min(window.innerWidth * 0.48, 780); // = SITE_PANEL_WIDTH
      const left = el.getBoundingClientRect().left;
      setFillWidth(Math.max(360, window.innerWidth - panel - left - 24));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [site]);
  const [industryList, setIndustryList] = useState<string[]>([]);
  useEffect(() => { listIndustriesAction().then(setIndustryList).catch(() => setIndustryList([])); }, []);

  const distName = new Map(distributors.map((d) => [d.id, d.name]));

  // A run still processing has review items flagged before its companies are
  // built, so their cards would be empty and resolving them would change nothing.
  const isProcessing = (r: RunPageRow | null) => r?.status === "pending" || r?.status === "running";
  const selectedProcessing = isProcessing(run);

  // Re-read the selected run's status (a finished review marks it complete).
  async function refreshRun(id: string) {
    const r = await getRunSummaryAction(id);
    if (r) setRun((cur) => (cur && cur.id === r.id ? r : cur));
  }

  function backToRuns() {
    setRun(null); setItems([]); setTypeFilter(""); setMsg(null); setSite(null);
  }

  // The "unknown abbreviations" list (M2) isn't actionable for the reviewer, so
  // it is left out of the panel. The worker still records it.
  const reviewable = (list: ReviewItem[]) =>
    list.filter((it) => String(((it.payload ?? {}) as Payload).kind ?? "") !== "vio_abbreviations");

  function loadItems(r: RunPageRow) {
    setRun(r); setMsg(null); setTypeFilter(""); setItems([]);
    if (isProcessing(r)) return;
    const id = r.id;
    start(async () => {
      await openRunForReviewAction(id); // opens a card for each unknown industry
      setItems(reviewable(await listReviewItemsAction(id)));
      await refreshRun(id); // status may have changed
    });
  }

  function reloadItems() {
    if (!runId) return;
    start(async () => {
      setItems(reviewable(await listReviewItemsAction(runId)));
      await refreshRun(runId); // a finished review marks the run complete
      setMsg(null);
    });
  }

  function resolve(item: ReviewItem, decision: "resolved" | "skipped", act?: "exclude" | "keep_separate" | "merge") {
    // Skip and Exclude carry their own implicit reason; resolve / keep-separate need a code.
    let reason = reasons[item.id] || "";
    if (!reason && decision === "skipped") reason = "skipped";
    if (!reason && act === "exclude") reason = "excluded";
    // M3 bulk "Keep all" / M2 "Acknowledge" are one-click: default a reason so RV-2 is recorded.
    if (!reason && decision === "resolved" && act === "keep_separate" && item.queue === "M3") reason = "kept";
    if (!reason && decision === "resolved" && act === "keep_separate" && item.queue === "M2") reason = "reviewed";
    if (decision === "resolved" && act !== "exclude" && !reason) {
      setErrId(item.id);
      return;
    }
    start(async () => {
      const r = await resolveReviewItemAction(item.id, decision, reason, act);
      if ("error" in r) { setMsg(`Couldn't save: ${r.error}`); return; }
      setItems(reviewable(await listReviewItemsAction(runId)));
      await refreshRun(runId); // a finished review marks the run complete
      setMsg(null); setErrId(null);
    });
  }

  function toggleEditor(it: ReviewItem) {
    if (!it.company) return;
    const cid = it.company.id;
    setEditOpen((p) => ({ ...p, [it.id]: !p[it.id] }));
    setDrafts((p) => p[cid] ? p : ({
      ...p,
      [cid]: {
        name: it.company!.name ?? "", address: it.company!.address ?? "", city: it.company!.city ?? "",
        state: it.company!.state ?? "", zip5: it.company!.zip5 ?? "", phone: it.company!.phone ?? "",
        industry: it.company!.industry ?? "", priority: it.company!.priority ?? "",
      },
    }));
  }
  function setField(cid: string, f: ReviewCompanyField, v: string) {
    setDrafts((p) => ({ ...p, [cid]: { ...p[cid], [f]: v } }));
    setSavedCo((p) => ({ ...p, [cid]: false }));
  }
  function fillFrom(cid: string, src: unknown) {
    const o = (src ?? {}) as Record<string, string>;
    const addr = [o.street, o.unit].filter(Boolean).join(" ");
    setDrafts((p) => ({ ...p, [cid]: { ...p[cid], address: addr || p[cid]?.address || "", city: o.city ?? "", state: o.state ?? "", zip5: o.zip5 ?? "", phone: o.phone ?? "" } }));
    setSavedCo((p) => ({ ...p, [cid]: false }));
  }
  function saveCompany(cid: string) {
    const d = drafts[cid];
    if (!d) return;
    start(async () => {
      const r = await updateCompanyFieldsAction(cid, d);
      if ("error" in r) { setMsg(`Couldn't save: ${r.error}`); return; }
      setItems((cur) => cur.map((it) => (it.company?.id === cid ? { ...it, company: r.company } : it)));
      setSavedCo((p) => ({ ...p, [cid]: true }));
      setMsg(null);
    });
  }

  // Counts per type (across all loaded items) for the filter; then the filtered view.
  const typeCounts = items.reduce<Record<string, number>>((acc, it) => {
    const t = itemType(it); acc[t] = (acc[t] ?? 0) + 1; return acc;
  }, {});
  const shown = typeFilter ? items.filter((it) => itemType(it) === typeFilter) : items;
  // M4 issues are grouped into one card per company; everything else stays by queue.
  const perCompany = (it: ReviewItem) => it.queue === "M4" && Boolean(it.company);
  const companyGroups: ReviewItem[][] = [];
  {
    const at = new Map<string, number>();
    for (const it of shown) {
      if (!perCompany(it)) continue;
      const cid = it.company!.id;
      if (!at.has(cid)) { at.set(cid, companyGroups.length); companyGroups.push([]); }
      companyGroups[at.get(cid)!].push(it);
    }
  }
  const byQueue = shown.filter((it) => !perCompany(it)).reduce<Record<string, ReviewItem[]>>((acc, it) => {
    (acc[it.queue] ??= []).push(it); return acc;
  }, {});

  return (
    <IndustriesContext.Provider value={industryList}>
    <SitePanelContext.Provider value={(url, label) => setSite({ url, label })}>
    {site && <SitePanel site={site} onClose={() => setSite(null)} />}
    <div
      ref={colRef}
      style={{
        display: "flex", flexDirection: "column", gap: 24, boxSizing: "border-box",
        ...(fillWidth ? { width: fillWidth, maxWidth: "none" } : { maxWidth: 900 }),
      }}
    >
      <style>{`
        .ie { border: 1px solid transparent; background: transparent; border-radius: 6px; padding: 2px 6px; font: inherit; color: inherit; width: 100%; box-sizing: border-box; }
        .ie:hover { background: var(--neutral-100, #f5f5f4); }
        .ie:focus { border-color: var(--accent-500, #6366f1); background: #fff; outline: none; }
        .ie::placeholder { color: var(--neutral-500, #a3a3a3); }
      `}</style>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Review panel</h1>
        <p style={{ margin: 0, fontSize: 14, color: "var(--neutral-800)" }}>
          Work the open review queues. Each decision needs a reason code (RV-2); resolving a match-review
          item clears the hold so the records can export, excluding sends them to holdback (RV-4).
        </p>
      </div>

      {!run && (
        <>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, maxWidth: 320 }}>
            Distributor
            <select className="input" value={distId} onChange={(e) => setDistId(e.target.value)}>
              <option value="">All</option>
              {distributors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Click a run to review it.</div>
          <RunsTable distributors={distributors} distributorId={distId} tool={tool} onSelect={loadItems} />
        </>
      )}

      {run && (() => {
        const st = runStatusTag(run.status);
        return (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 14px", border: "1px solid var(--divider)", borderRadius: 10, background: "var(--neutral-100, #f5f5f4)" }}>
            <button className="btn" style={{ fontSize: 13 }} onClick={backToRuns}>← All runs</button>
            <div style={{ display: "flex", flexDirection: "column", gap: 2, flex: 1, minWidth: 200 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 16, fontWeight: 600 }}>{run.name || "Untitled run"}</span>
                <span className={`tag ${st.cls}`}>{st.label}</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--neutral-700)" }}>
                {[distName.get(run.distributorId), run.tool, `Started ${fmtRunTime(run.startedAt)}`].filter(Boolean).join(" · ")}
              </div>
            </div>
          </div>
        );
      })()}

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        {runId && items.length > 0 && (
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, minWidth: 220 }}>
            Type
            <select className="input" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All types ({items.length})</option>
              {Object.keys(typeCounts).sort().map((t) => (
                <option key={t} value={t}>{TYPE_LABELS[t] ?? t} ({typeCounts[t]})</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {pending && <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Loading…</div>}
      {msg && <div style={{ fontSize: 13, color: "var(--accent-700)" }}>{msg}</div>}

      {selectedProcessing && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>
          This run is still processing. Its review items open once it reaches review — check Runs &amp; export for progress.
        </div>
      )}
      {runId && !selectedProcessing && !pending && items.length === 0 && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>No open review items for this run. 🎉</div>
      )}
      {runId && !pending && items.length > 0 && shown.length === 0 && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>No items of this type. <button className="btn" style={{ fontSize: 12 }} onClick={() => setTypeFilter("")}>Show all</button></div>
      )}

      {companyGroups.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>
            Companies to review{" "}
            <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>
              ({companyGroups.length} compan{companyGroups.length === 1 ? "y" : "ies"})
            </span>
          </h3>
          {companyGroups.map((g) => (
            <CompanyReviewCard key={`${g[0].company!.id}:${g.map((x) => x.id).join(",")}`} items={g} onReload={reloadItems} tool={run?.tool} />
          ))}
        </section>
      )}

      {Object.keys(byQueue).sort().map((q) => (
        <section key={q} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{q} · {QUEUE_LABELS[q]} <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>({byQueue[q].length})</span></h3>
          {byQueue[q].map((it) => {
            const pl = (it.payload ?? {}) as Payload;

            // M3 VIO entity check — grouped, bulk-resolvable (Keep all / Exclude all).
            if (it.queue === "M3" && pl.kind === "entity_check") {
              const reason = String((pl as Record<string, unknown>).reason ?? "");
              const count = Number((pl as Record<string, unknown>).count ?? it.companyIds?.length ?? 0);
              const label = ENTITY_LABELS[reason] ?? reason;
              return (
                <div key={it.id} style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{label} — {count} record{count === 1 ? "" : "s"}</div>
                  <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>
                    These vehicles are registered to {label.toLowerCase()}. Keep them as normal
                    records, or exclude them from the manufacturer views. Nothing is removed — excluded
                    records are held out of the export and flagged, not deleted.
                  </div>
                  <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <select
                      className="input"
                      value={reasons[it.id] ?? ""}
                      onChange={(e) => setReasons((p) => ({ ...p, [it.id]: e.target.value }))}
                      style={{ fontSize: 13 }}
                    >
                      <option value="">Reason code (optional)…</option>
                      {REASON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <button className="btn btn-primary" onClick={() => resolve(it, "resolved", "keep_separate")} disabled={pending}>Keep all as normal</button>
                    <button className="btn" onClick={() => resolve(it, "resolved", "exclude")} disabled={pending}>Exclude all</button>
                    <button className="btn" onClick={() => resolve(it, "skipped")} disabled={pending}>Skip</button>
                  </div>
                </div>
              );
            }

            // M2 list confirmations — informational (unmapped SICs / industry labels).
            if (it.queue === "M2") {
              const kind = String((pl as Record<string, unknown>).kind ?? "");
              const words = ((pl as Record<string, unknown>).words as [string, number][] | undefined) ?? [];
              const sics = ((pl as Record<string, unknown>).items as [string, number][] | undefined) ?? [];
              const list = words.length ? words : sics;
              const title = kind === "unmapped_sic"
                ? "Unmapped SIC codes — add a mapping so these records get an industry"
                : kind === "unmapped_industry"
                ? "Unmapped industry labels — not on L2's industry list; add a mapping or fix the client file"
                : (QUEUE_LABELS.M2);
              return (
                <div key={it.id} style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{title}</div>
                  {list.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 180, overflowY: "auto" }}>
                      {list.map(([w, n]) => (
                        <span key={w} style={{ fontSize: 12, padding: "2px 8px", borderRadius: 999, background: "var(--neutral-100, #f5f5f4)" }}>
                          {w} <span style={{ color: "var(--neutral-600)" }}>×{n}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <button className="btn btn-primary" onClick={() => resolve(it, "resolved", "keep_separate")} disabled={pending}>Acknowledge</button>
                    <button className="btn" onClick={() => resolve(it, "skipped")} disabled={pending}>Skip</button>
                  </div>
                </div>
              );
            }

            if (it.queue === "M4") {
              // An M4 issue whose company isn't built (yet) — show it on its own.
              return <CompanyReviewCard key={it.id} items={[it]} onReload={reloadItems} tool={run?.tool} />;
            }
            return (
            <div key={it.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{itemTitle(it)}</div>
                {it.link && (
                  <OpenSiteButton url={it.link} label={(it.company?.name ?? String((it.payload as Payload)?.record_name ?? "")) || undefined} />
                )}
              </div>
              {(() => {
                const rn = (it.payload as Payload)?.record_name;
                const name = typeof rn === "string" ? rn : it.company?.name ?? null;
                return name ? (
                  <div style={{ fontSize: 13, color: "var(--neutral-800)" }}>
                    <span style={detailLabel}>Company:</span> {name}
                  </div>
                ) : null;
              })()}
              <ItemDetails payload={it.payload} tool={run?.tool} />

              {it.contacts.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
                  <div style={detailLabel}>Contacts</div>
                  {it.contacts.map((k) => {
                    const nm = [k.firstName, k.lastName].filter(Boolean).join(" ") || "(no name)";
                    const meta = [k.title, k.email, k.phone].filter(Boolean).join(" · ");
                    return (
                      <div key={k.id} style={{ fontSize: 13 }}>
                        <strong>{nm}</strong>
                        {k.isSuggestedDecisionMaker && (
                          <span style={{ marginLeft: 6, fontSize: 11, padding: "1px 6px", borderRadius: 999, background: "var(--accent-100, #eef2ff)", color: "var(--accent-700)" }}>decision-maker</span>
                        )}
                        {k.currentStatus && k.currentStatus !== "current" && (
                          <span style={{ marginLeft: 6, fontSize: 11, color: "var(--neutral-600)" }}>({k.currentStatus})</span>
                        )}
                        {meta && <div style={{ color: "var(--neutral-700)" }}>{meta}</div>}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {it.company && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <button
                    className="btn"
                    style={{ fontSize: 13, alignSelf: "flex-start" }}
                    onClick={() => toggleEditor(it)}
                    disabled={pending}
                  >
                    {editOpen[it.id] ? "Hide company fields" : "Edit company fields"}
                  </button>
                  {editOpen[it.id] && drafts[it.company.id] && (() => {
                    const cid = it.company.id;
                    const p = (it.payload ?? {}) as Payload;
                    return (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 12px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
                        {Boolean(p.google) && Boolean(p.chosen) && (
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                            <span style={detailLabel}>Fill from:</span>
                            <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(cid, p.google)} disabled={pending}>{comparedLabel(p, run?.tool)}</button>
                            <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(cid, p.chosen)} disabled={pending}>Website</button>
                          </div>
                        )}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                          {COMPANY_FIELDS.map(([f, label]) => (
                            <label key={f} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                              {label}
                              {f === "industry" ? (
                                <IndustrySelect value={drafts[cid]?.[f] ?? ""} onChange={(v) => setField(cid, f, v)} style={{ background: "#fff" }} />
                              ) : f === "priority" ? (
                                <PrioritySelect value={drafts[cid]?.[f] ?? ""} onChange={(v) => setField(cid, f, v)} style={{ background: "#fff" }} />
                              ) : (
                                <input
                                  className="input"
                                  style={{ fontSize: 13, background: "#fff" }}
                                  value={drafts[cid]?.[f] ?? ""}
                                  onChange={(e) => setField(cid, f, e.target.value)}
                                />
                              )}
                            </label>
                          ))}
                        </div>
                        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                          <button className="btn btn-primary" style={{ fontSize: 13 }} onClick={() => saveCompany(cid)} disabled={pending}>Save fields</button>
                          {savedCo[cid] && <span style={{ fontSize: 12, color: "var(--success-700, #15803d)" }}>Saved ✓</span>}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <select
                  className="input"
                  value={reasons[it.id] ?? ""}
                  onChange={(e) => { setReasons((p) => ({ ...p, [it.id]: e.target.value })); if (errId === it.id) setErrId(null); }}
                  style={{ fontSize: 13, borderColor: errId === it.id ? "var(--danger-500, #dc2626)" : undefined }}
                >
                  <option value="">Reason code…</option>
                  {REASON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                {q === "M1" ? (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved", "keep_separate")} disabled={pending || !reasons[it.id]}>Keep separate</button>
                ) : (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved")} disabled={pending || !reasons[it.id]}>Resolve</button>
                )}
                <button className="btn" onClick={() => resolve(it, "resolved", "exclude")} disabled={pending}>Exclude</button>
                <button className="btn" onClick={() => resolve(it, "skipped")} disabled={pending}>Skip</button>
                {errId === it.id && (
                  <span style={{ fontSize: 12, color: "var(--danger-600, #dc2626)" }}>← pick a reason code first</span>
                )}
                {!reasons[it.id] && errId !== it.id && (
                  <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>Pick a reason code to resolve</span>
                )}
              </div>
            </div>
            );
          })}
        </section>
      ))}
    </div>
    </SitePanelContext.Provider>
    </IndustriesContext.Provider>
  );
}
