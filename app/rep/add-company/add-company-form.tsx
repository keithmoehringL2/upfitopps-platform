"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  findCompanyMatchesAction,
  createCompanyAction,
  assignCompanyAction,
  type NewCompanyFields,
  type CompanyMatch,
} from "@/lib/rep/actions";
import { showToast } from "@/lib/rep/toast";

type Rep = { id: string; name: string | null; email: string };
type Draft = {
  name: string; website: string; phone: string; address: string; city: string; state: string; zip: string;
  industryPrimary: string; industrySub: string; totalVehicles: string; truckCount: string; vanCount: string; fleetMix: string;
};
const EMPTY: Draft = {
  name: "", website: "", phone: "", address: "", city: "", state: "", zip: "",
  industryPrimary: "", industrySub: "", totalVehicles: "", truckCount: "", vanCount: "", fleetMix: "",
};
const num = (v: string) => { const n = parseInt(v.replace(/[^0-9]/g, ""), 10); return Number.isFinite(n) ? n : null; };

export function AddCompanyForm({ me, reps }: { me: string; reps: Rep[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState<Draft>(EMPTY);
  const [owner, setOwner] = useState(me);
  const [more, setMore] = useState(false);
  const [matches, setMatches] = useState<CompanyMatch[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState("");

  const repName = (id: string) => {
    if (id === me) return "you";
    const r = reps.find((x) => x.id === id);
    return r ? (r.name ?? r.email) : "that rep";
  };
  const fields = (): NewCompanyFields => ({
    ...f,
    totalVehicles: num(f.totalVehicles), truckCount: num(f.truckCount), vanCount: num(f.vanCount),
  });
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); setMatches(null); };

  // Finished: open it if it's ours, otherwise confirm who has it now.
  function finish(companyId: string, verb: string) {
    if (owner === me) {
      showToast(`${verb} — add its contacts below.`);
      router.push(`/rep/company/${companyId}`);
    } else {
      setDone(`${verb} and assigned to ${repName(owner)}.`);
    }
  }

  function check() {
    setError("");
    if (!f.name.trim()) { setError("Enter a company name."); return; }
    start(async () => {
      const res = await findCompanyMatchesAction(fields());
      if (!res.ok) { setError(res.error); return; }
      if (res.matches.length === 0) create();
      else setMatches(res.matches);
    });
  }
  function create() {
    start(async () => {
      const res = await createCompanyAction(fields(), owner);
      if (res.error || !res.companyId) { setError(res.error ?? "Could not create the company."); return; }
      finish(res.companyId, "Company added");
    });
  }
  function assign(m: CompanyMatch) {
    start(async () => {
      const res = await assignCompanyAction(m.id, owner);
      if (res.error) { setError(res.error); return; }
      finish(m.id, `${m.name} assigned`);
    });
  }

  if (done) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0, fontSize: 16 }}><i className="ph-duotone ph-check-circle" style={{ color: "var(--accent-500)" }} /> {done}</p>
        <div style={{ display: "flex", gap: 10 }}>
          <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} onClick={() => { setDone(null); setF(EMPTY); setMatches(null); setOwner(me); }}>Add another</button>
          <Link href="/rep/companies" className="btn btn-secondary" style={{ minHeight: 44 }}>Back to Companies</Link>
        </div>
      </div>
    );
  }

  const domainTaken = matches?.some((m) => m.exactDomain) ?? false;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <Field label="Company name *"><input className="input" value={f.name} onChange={set("name")} style={inp(16, 600)} /></Field>
        <Field label="Website"><input className="input" value={f.website} onChange={set("website")} inputMode="url" placeholder="company.com" style={inp()} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} inputMode="tel" style={inp()} /></Field>
          <Field label="ZIP"><input className="input" value={f.zip} onChange={set("zip")} inputMode="numeric" style={inp()} /></Field>
        </div>
        <Field label="Owner">
          <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)} style={inp()}>
            {reps.map((r) => <option key={r.id} value={r.id}>{r.id === me ? `Me (${r.name ?? r.email})` : (r.name ?? r.email)}</option>)}
          </select>
        </Field>

        <button type="button" className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0, minHeight: 40 }} onClick={() => setMore((v) => !v)} aria-expanded={more}>
          <i className={`ph-duotone ${more ? "ph-caret-up" : "ph-caret-down"}`} /><span>{more ? "Fewer details" : "More details (address, industry, fleet)"}</span>
        </button>
        {more && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label="Street address"><input className="input" value={f.address} onChange={set("address")} style={inp()} /></Field>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
              <Field label="City"><input className="input" value={f.city} onChange={set("city")} style={inp()} /></Field>
              <Field label="State"><input className="input" value={f.state} onChange={set("state")} style={inp()} /></Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Field label="Industry"><input className="input" value={f.industryPrimary} onChange={set("industryPrimary")} placeholder="e.g. HVAC" style={inp()} /></Field>
              <Field label="Subcategory"><input className="input" value={f.industrySub} onChange={set("industrySub")} style={inp()} /></Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
              <Field label="Vehicles"><input className="input" value={f.totalVehicles} onChange={set("totalVehicles")} inputMode="numeric" style={inp()} /></Field>
              <Field label="Trucks"><input className="input" value={f.truckCount} onChange={set("truckCount")} inputMode="numeric" style={inp()} /></Field>
              <Field label="Vans"><input className="input" value={f.vanCount} onChange={set("vanCount")} inputMode="numeric" style={inp()} /></Field>
            </div>
            <Field label="Fleet mix"><input className="input" value={f.fleetMix} onChange={set("fleetMix")} placeholder="e.g. Transit x6 · F-250 x2" style={inp()} /></Field>
          </div>
        )}
      </section>

      {matches && (
        <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: "var(--accent-700)" }}>
            {matches.length === 1 ? "This company may already exist" : "These companies may already exist"}
          </h3>
          {matches.map((m) => {
            const mine = m.owner?.id === me;
            const toChosen = m.owner?.id !== owner;
            return (
              <div key={m.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontSize: 16, fontWeight: 600 }}>{m.name}{m.city ? ` · ${m.city}` : ""}</span>
                  <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {m.reasons.map((r) => <span key={r} className="tag tag-accent" style={{ fontSize: 11 }}>{r}</span>)}
                    <span className="tag tag-neutral" style={{ fontSize: 11 }}>
                      {m.owner ? (mine ? "Yours" : `Owned by ${m.owner.name}`) : "Unassigned"}
                    </span>
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {mine && <Link href={`/rep/company/${m.id}`} className="btn btn-primary" style={{ minHeight: 40 }}>Open</Link>}
                  {toChosen && (
                    <button type="button" className={`btn ${mine ? "btn-secondary" : "btn-primary"}`} style={{ minHeight: 40 }} disabled={pending} onClick={() => assign(m)}>
                      {m.owner ? `Reassign to ${repName(owner)}` : `Assign to ${repName(owner)}`}
                    </button>
                  )}
                  {!mine && !toChosen && <span style={{ fontSize: 13, color: "var(--neutral-700)", alignSelf: "center" }}>Already assigned to {repName(owner)}.</span>}
                </div>
              </div>
            );
          })}
          {domainTaken ? (
            <p style={{ margin: 0, fontSize: 13, color: "var(--neutral-700)" }}>That website already belongs to a company above, so a new one can’t be created for it.</p>
          ) : (
            <button type="button" className="btn btn-secondary" style={{ minHeight: 44, alignSelf: "flex-start" }} disabled={pending} onClick={create}>
              None of these — create a new company
            </button>
          )}
        </section>
      )}

      {error && <span style={{ fontSize: 13, color: "var(--color-accent-2-700, #aa0b56)" }}>{error}</span>}

      {!matches && (
        <button type="button" className="btn btn-primary" style={{ minHeight: 52, fontSize: 16 }} disabled={pending || !f.name.trim()} onClick={check}>
          {pending ? "Checking…" : "Add company"}
        </button>
      )}
    </div>
  );
}

const inp = (fontSize = 15, fontWeight = 400): React.CSSProperties => ({ minHeight: 44, fontSize, fontWeight });

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
    </div>
  );
}
