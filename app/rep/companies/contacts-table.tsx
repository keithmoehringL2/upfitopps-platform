"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { fmtPriority } from "@/lib/rep/priority";

export interface ContactRow {
  id: string;
  name: string;
  city: string | null;
  zip: string | null;
  industryPrimary: string | null;
  priorityScore: string | null;
  lifecycleState: string;
  suppressed: string | null;
  ownerUserId: string | null;
  ownerLabel: string | null; // owner's name or email; null = unassigned
}

export interface RepOption { id: string; label: string }

const FIELD_LABEL: React.CSSProperties = {
  display: "block",
  fontSize: 12,
  marginBottom: 5,
  color: "color-mix(in srgb, var(--text) 70%, transparent)",
};

function typeOf(c: ContactRow): string {
  if (c.lifecycleState === "customer") return "Past customer";
  if (c.lifecycleState === "opp") return "Opportunity";
  return "Prospect";
}

// Owner filter: "me" (default) = the signed-in rep's own companies, "" = every
// owner, "none" = unassigned, otherwise a rep's user id.
export function ContactsTable({ companies, meId, reps }: { companies: ContactRow[]; meId: string; reps: RepOption[] }) {
  const [owner, setOwner] = useState("me");
  const [city, setCity] = useState("");
  const [zip, setZip] = useState("");
  const [industry, setIndustry] = useState("");
  const [type, setType] = useState(""); // "" | Prospect | Opportunity | Past customer
  const [priority, setPriority] = useState(""); // "" | hi | mid | lo

  const cities = useMemo(() => [...new Set(companies.map((c) => c.city).filter(Boolean))].sort() as string[], [companies]);
  const industries = useMemo(() => [...new Set(companies.map((c) => c.industryPrimary).filter(Boolean))].sort() as string[], [companies]);

  const rows = useMemo(() => {
    const pri = (c: ContactRow) => (c.priorityScore != null ? parseFloat(c.priorityScore) : -1);
    return companies
      .filter((c) => {
        if (owner === "me" && c.ownerUserId !== meId) return false;
        if (owner === "none" && c.ownerUserId) return false;
        if (owner && owner !== "me" && owner !== "none" && c.ownerUserId !== owner) return false;
        if (city && c.city !== city) return false;
        if (zip && !(c.zip ?? "").startsWith(zip)) return false;
        if (industry && c.industryPrimary !== industry) return false;
        if (type && typeOf(c) !== type) return false;
        if (priority === "hi" && pri(c) < 4) return false;
        if (priority === "mid" && (pri(c) < 3 || pri(c) >= 4)) return false;
        if (priority === "lo" && pri(c) >= 3) return false;
        return true;
      })
      .sort((a, b) => pri(b) - pri(a));
  }, [companies, owner, meId, city, zip, industry, type, priority]);

  const hasFilters = !!(owner !== "me" || city || zip || industry || type || priority);
  const clear = () => {
    setOwner("me"); setCity(""); setZip(""); setIndustry(""); setType(""); setPriority("");
  };
  const otherReps = reps.filter((r) => r.id !== meId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <h2 style={{ margin: 0, fontSize: 27, fontWeight: 600 }}>{owner === "me" ? "My Companies" : "Companies"}</h2>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
          {rows.length} of {companies.length}
        </span>
      </div>

      {/* Filters */}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="field">
          <label style={FIELD_LABEL}>Owner</label>
          <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)} style={{ minHeight: 44, fontSize: 15 }}>
            <option value="me">Mine</option>
            <option value="">All owners</option>
            <option value="none">Unassigned</option>
            {otherReps.map((r) => (<option key={r.id} value={r.id}>{r.label}</option>))}
          </select>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div className="field">
            <label style={FIELD_LABEL}>City</label>
            <select className="input" value={city} onChange={(e) => setCity(e.target.value)} style={{ minHeight: 44, fontSize: 15 }}>
              <option value="">All cities</option>
              {cities.map((o) => (<option key={o} value={o}>{o}</option>))}
            </select>
          </div>
          <div className="field">
            <label style={FIELD_LABEL}>ZIP</label>
            <input className="input" value={zip} onChange={(e) => setZip(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" placeholder="Any" style={{ minHeight: 44, fontSize: 15 }} />
          </div>
        </div>
        <div className="field">
          <label style={FIELD_LABEL}>Industry</label>
          <select className="input" value={industry} onChange={(e) => setIndustry(e.target.value)} style={{ minHeight: 44, fontSize: 15 }}>
            <option value="">All industries</option>
            {industries.map((o) => (<option key={o} value={o}>{o}</option>))}
          </select>
        </div>
        <div className="field">
          <label style={FIELD_LABEL}>Type</label>
          <div className="seg" style={{ display: "flex" }}>
            {[["", "All"], ["Prospect", "Prospect"], ["Opportunity", "Opportunity"], ["Past customer", "Past customer"]].map(([v, label]) => (
              <label key={v} className="seg-opt" style={{ flex: 1, justifyContent: "center", padding: "12px 4px", fontSize: 14, minHeight: 44, textAlign: "center" }}>
                <input type="radio" name="ctype" checked={type === v} onChange={() => setType(v)} />
                {label}
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <label style={FIELD_LABEL}>Priority</label>
          <div className="seg" style={{ display: "flex" }}>
            {[["", "Any"], ["hi", "4.0+"], ["mid", "3.0–3.9"], ["lo", "Under 3"]].map(([v, label]) => (
              <label key={v} className="seg-opt" style={{ flex: 1, justifyContent: "center", padding: "12px 8px", fontSize: 14, minHeight: 44 }}>
                <input type="radio" name="cpri" checked={priority === v} onChange={() => setPriority(v)} />
                {label}
              </label>
            ))}
          </div>
        </div>
        {hasFilters && (
          <button type="button" onClick={clear} className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0, minHeight: 44 }}>
            <i className="ph-duotone ph-x" />
            <span>Clear filters</span>
          </button>
        )}
      </div>

      {/* Table */}
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 54px 44px", gap: 10, paddingBottom: 8, fontSize: 10, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--neutral-700)", borderBottom: "1px solid var(--divider)" }}>
          <span>Company</span><span>ZIP</span><span style={{ textAlign: "right" }}>Priority</span>
        </div>
        {rows.map((c) => (
          <Link
            key={c.id}
            href={`/rep/company/${c.id}`}
            style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 54px 44px", gap: 10, alignItems: "baseline", padding: "12px 0", borderBottom: "1px solid color-mix(in srgb, var(--text) 8%, transparent)", textDecoration: "none", color: "inherit" }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.25 }}>{c.name}</span>
              <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
                {[c.city, c.industryPrimary, typeOf(c)].filter(Boolean).join(" · ")}
              </span>
              {owner !== "me" && (
                <span style={{ fontSize: 12, color: "var(--neutral-700)" }}>
                  Owner: {c.ownerUserId === meId ? "You" : c.ownerLabel ?? "Unassigned"}
                </span>
              )}
            </div>
            <span style={{ fontSize: 14 }}>{c.zip ?? "—"}</span>
            <span style={{ fontSize: 15, fontWeight: 600, textAlign: "right" }}>{fmtPriority(c.priorityScore)}</span>
          </Link>
        ))}
        {rows.length === 0 && (
          <span style={{ fontSize: 14, color: "var(--neutral-700)", paddingTop: 14 }}>No companies match these filters.</span>
        )}
      </div>
    </div>
  );
}
