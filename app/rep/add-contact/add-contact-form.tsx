"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  resolveContactCompanyAction,
  addContactAction,
  addContactToNewCompanyAction,
  type ContactFields,
  type ResolveCompanyResult,
} from "@/lib/rep/actions";
import { showToast } from "@/lib/rep/toast";

type Resolved = Extract<ResolveCompanyResult, { ok: true }>;
type Chosen = { kind: "existing"; id: string; name: string } | { kind: "new" } | null;

export function AddContactForm() {
  const router = useRouter();
  const [resolving, startResolve] = useTransition();
  const [submitting, startSubmit] = useTransition();

  const [f, setF] = useState<ContactFields>({ firstName: "", lastName: "", email: "", phone: "", title: "", isDecisionMaker: false });
  const [companyName, setCompanyName] = useState("");
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [chosen, setChosen] = useState<Chosen>(null);
  const [newCompanyName, setNewCompanyName] = useState("");
  const [error, setError] = useState("");

  const canFind = !!(f.email?.trim() || companyName.trim());

  function find() {
    setError("");
    startResolve(async () => {
      const res = await resolveContactCompanyAction(f.email ?? "", companyName);
      if (!res.ok) { setError(res.error); return; }
      setResolved(res);
      // Auto-select the strongest signal; otherwise let the rep choose.
      if (res.domainMatch) setChosen({ kind: "existing", id: res.domainMatch.id, name: res.domainMatch.name });
      else if (res.nameMatches.length === 0) { setChosen({ kind: "new" }); setNewCompanyName(companyName.trim()); }
      else setChosen(null);
      if (!newCompanyName) setNewCompanyName(companyName.trim());
    });
  }

  function submit() {
    setError("");
    if (!f.firstName.trim()) { setError("Enter a first name."); return; }
    if (!chosen) { setError("Choose or create a company."); return; }
    if (chosen.kind === "new" && !newCompanyName.trim()) { setError("Enter a company name."); return; }
    startSubmit(async () => {
      if (chosen.kind === "existing") {
        const res = await addContactAction(chosen.id, f);
        if (res.error) { setError(res.error); return; }
        showToast("Contact added.");
        router.push(`/rep/company/${chosen.id}`);
      } else {
        const res = await addContactToNewCompanyAction(newCompanyName, resolved?.emailDomain ?? null, f);
        if (res.error || !res.companyId) { setError(res.error ?? "Could not add the contact."); return; }
        showToast("Company created and contact added.");
        router.push(`/rep/company/${res.companyId}`);
      }
    });
  }

  const radio = (active: boolean): React.CSSProperties => ({
    display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 12px", borderRadius: "var(--radius-md)",
    border: `1px solid ${active ? "var(--accent-500)" : "var(--neutral-300)"}`,
    background: active ? "var(--accent-100)" : "transparent", cursor: "pointer",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Contact */}
      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: "var(--accent-700)" }}>Contact</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="First name"><input className="input" value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} placeholder="First" style={{ minHeight: 44, fontSize: 16, fontWeight: 600 }} /></Field>
          <Field label="Last name"><input className="input" value={f.lastName ?? ""} onChange={(e) => setF({ ...f, lastName: e.target.value })} placeholder="Last" style={{ minHeight: 44, fontSize: 15 }} /></Field>
        </div>
        <Field label="Title"><input className="input" value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Fleet Manager" style={{ minHeight: 44, fontSize: 15 }} /></Field>
        <Field label="Email"><input className="input" value={f.email ?? ""} onChange={(e) => setF({ ...f, email: e.target.value })} inputMode="email" placeholder="name@company.com" style={{ minHeight: 44, fontSize: 15 }} /></Field>
        <Field label="Phone"><input className="input" value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" placeholder="Phone" style={{ minHeight: 44, fontSize: 15 }} /></Field>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, cursor: "pointer", minHeight: 44 }}>
          <input type="checkbox" checked={!!f.isDecisionMaker} onChange={(e) => setF({ ...f, isDecisionMaker: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--accent-500)" }} />
          Decision-maker
        </label>
      </section>

      {/* Company resolution */}
      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: "var(--accent-700)" }}>Company</h3>
        <p style={{ fontSize: 13, color: "var(--neutral-700)", margin: 0 }}>
          We match the email&rsquo;s domain to an existing company, then the name. Every contact belongs to a company.
        </p>
        <Field label="Company name (for lookup / to create)">
          <input className="input" value={companyName} onChange={(e) => { setCompanyName(e.target.value); setNewCompanyName(e.target.value); }} placeholder="Company name" style={{ minHeight: 44, fontSize: 15 }} />
        </Field>
        <button type="button" disabled={resolving || !canFind} onClick={find} className="btn btn-secondary" style={{ minHeight: 44, alignSelf: "flex-start" }}>
          <i className="ph-duotone ph-magnifying-glass" />
          <span>{resolving ? "Looking…" : "Find company"}</span>
        </button>

        {resolved && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {resolved.domainMatch && (
              <label style={radio(chosen?.kind === "existing" && chosen.id === resolved.domainMatch.id)}>
                <input type="radio" name="co" checked={chosen?.kind === "existing" && chosen.id === resolved.domainMatch.id} onChange={() => setChosen({ kind: "existing", id: resolved.domainMatch!.id, name: resolved.domainMatch!.name })} style={{ marginTop: 3, accentColor: "var(--accent-500)" }} />
                <span style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <span style={{ fontSize: 15, fontWeight: 600 }}>{resolved.domainMatch.name}</span>
                  <span className="tag tag-accent" style={{ fontSize: 11, alignSelf: "flex-start" }}>Matched by email domain</span>
                </span>
              </label>
            )}

            {resolved.nameMatches.map((m) => (
              <label key={m.id} style={radio(chosen?.kind === "existing" && chosen.id === m.id)}>
                <input type="radio" name="co" checked={chosen?.kind === "existing" && chosen.id === m.id} onChange={() => setChosen({ kind: "existing", id: m.id, name: m.name })} style={{ marginTop: 3, accentColor: "var(--accent-500)" }} />
                <span style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <span style={{ fontSize: 15, fontWeight: 600 }}>{m.name}{m.city ? ` · ${m.city}` : ""}</span>
                  <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {m.reasons.map((r) => <span key={r} className="tag tag-accent" style={{ fontSize: 11 }}>{r}</span>)}
                  </span>
                </span>
              </label>
            ))}

            <label style={radio(chosen?.kind === "new")}>
              <input type="radio" name="co" checked={chosen?.kind === "new"} onChange={() => setChosen({ kind: "new" })} style={{ marginTop: 3, accentColor: "var(--accent-500)" }} />
              <span style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                <span style={{ fontSize: 15, fontWeight: 600 }}>Create a new company</span>
                {chosen?.kind === "new" && (
                  <input className="input" value={newCompanyName} onChange={(e) => setNewCompanyName(e.target.value)} placeholder="New company name" style={{ minHeight: 40, fontSize: 15 }} />
                )}
              </span>
            </label>
          </div>
        )}
      </section>

      {error && <span style={{ fontSize: 13, color: "var(--color-accent-2-700, #aa0b56)" }}>{error}</span>}

      <button type="button" disabled={submitting || !resolved || !chosen || !f.firstName.trim()} onClick={submit} className="btn btn-primary" style={{ minHeight: 52, fontSize: 16 }}>
        {submitting ? "Saving…" : "Add contact"}
      </button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
    </div>
  );
}
