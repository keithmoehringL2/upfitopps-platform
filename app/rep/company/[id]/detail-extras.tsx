"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  addContactAction,
  updateContactAction,
  removeContactAction,
  setContactDecisionMakerAction,
  recordQuoteAction,
  type ContactFields,
} from "@/lib/rep/actions";
import { showToast } from "@/lib/rep/toast";

export interface ContactRow {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  title: string | null;
  isDecisionMaker: boolean;
  notes: string | null;
}

const H3: React.CSSProperties = {
  margin: 0,
  color: "var(--accent-700)",
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 25,
  fontWeight: 600,
};

const blank: ContactFields = { firstName: "", lastName: "", email: "", phone: "", title: "", isDecisionMaker: false };

export function ContactsSection({ companyId, contacts }: { companyId: string; contacts: ContactRow[] }) {
  const [adding, setAdding] = useState(false);

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h3 style={H3}>
          <i className="ph-duotone ph-address-book" style={{ fontSize: 26 }} />
          <span>Contacts</span>
        </h3>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className="btn btn-secondary" style={{ minHeight: 40 }}>
            <i className="ph-duotone ph-user-plus" />
            <span>Add contact</span>
          </button>
        )}
      </div>

      {contacts.length === 0 && !adding && (
        <p style={{ fontSize: 13, color: "var(--neutral-700)", margin: 0 }}>No contacts yet. Add the people you work with at this company.</p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {contacts.map((c) => (
          <ContactCard key={c.id} companyId={companyId} contact={c} />
        ))}
      </div>

      {adding && (
        <div style={{ padding: 14, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
          <ContactForm
            initial={blank}
            submitLabel="Add contact"
            onDone={() => setAdding(false)}
            onCancel={() => setAdding(false)}
            run={(f) => addContactAction(companyId, f)}
            successMsg="Contact added."
          />
        </div>
      )}
    </section>
  );
}

function ContactCard({ companyId, contact }: { companyId: string; contact: ContactRow }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(" ");

  function toggleDm() {
    start(async () => {
      const res = await setContactDecisionMakerAction(contact.id, companyId, !contact.isDecisionMaker);
      if (res.error) showToast(res.error);
      else { showToast(contact.isDecisionMaker ? "Removed decision-maker flag." : "Marked as decision-maker."); router.refresh(); }
    });
  }
  function remove() {
    start(async () => {
      const res = await removeContactAction(contact.id, companyId);
      if (res.error) showToast(res.error);
      else { showToast("Contact removed."); router.refresh(); }
    });
  }

  if (editing) {
    return (
      <div style={{ padding: 14, border: "1px solid var(--accent-500)", borderRadius: "var(--radius-lg)" }}>
        <ContactForm
          initial={{ firstName: contact.firstName, lastName: contact.lastName ?? "", email: contact.email ?? "", phone: contact.phone ?? "", title: contact.title ?? "", isDecisionMaker: contact.isDecisionMaker }}
          submitLabel="Save"
          onDone={() => setEditing(false)}
          onCancel={() => setEditing(false)}
          run={(f) => updateContactAction(contact.id, companyId, f)}
          successMsg="Contact saved."
        />
      </div>
    );
  }

  return (
    <div style={{ padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 16, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {fullName}
            {contact.isDecisionMaker && <span className="tag tag-accent" style={{ fontSize: 11 }}>Decision-maker</span>}
          </span>
          {contact.title && <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{contact.title}</span>}
        </div>
      </div>
      {(contact.email || contact.phone) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 14 }}>
          {contact.email && (
            <a href={`mailto:${contact.email}`} style={{ color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 6, textDecoration: "none" }}>
              <i className="ph-duotone ph-envelope-simple" /> {contact.email}
            </a>
          )}
          {contact.phone && (
            <a href={`tel:${contact.phone}`} style={{ color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 6, textDecoration: "none" }}>
              <i className="ph-duotone ph-phone" /> {contact.phone}
            </a>
          )}
        </div>
      )}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" disabled={pending} onClick={toggleDm} className="btn btn-ghost" style={{ minHeight: 38, paddingLeft: 0 }}>
          <i className={`ph-duotone ${contact.isDecisionMaker ? "ph-user-circle-minus" : "ph-user-circle-check"}`} />
          <span>{contact.isDecisionMaker ? "Unset decision-maker" : "Mark decision-maker"}</span>
        </button>
        <button type="button" disabled={pending} onClick={() => setEditing(true)} className="btn btn-ghost" style={{ minHeight: 38 }}>
          <i className="ph-duotone ph-pencil-simple" /><span>Edit</span>
        </button>
        <button type="button" disabled={pending} onClick={remove} className="btn btn-ghost" style={{ minHeight: 38, color: "var(--color-accent-2-700)" }}>
          <i className="ph-duotone ph-trash" /><span>Remove</span>
        </button>
      </div>
    </div>
  );
}

function ContactForm({
  initial, submitLabel, successMsg, run, onDone, onCancel,
}: {
  initial: ContactFields;
  submitLabel: string;
  successMsg: string;
  run: (f: ContactFields) => Promise<{ ok?: true; error?: string }>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState<ContactFields>(initial);
  const [note, setNote] = useState("");

  function submit() {
    if (!f.firstName.trim()) { setNote("Enter a first name."); return; }
    start(async () => {
      const res = await run(f);
      if (res.error) setNote(res.error);
      else { setNote(""); showToast(successMsg); onDone(); router.refresh(); }
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="First name"><input className="input" value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} placeholder="First" style={{ minHeight: 44, fontSize: 16, fontWeight: 600 }} /></Field>
        <Field label="Last name"><input className="input" value={f.lastName ?? ""} onChange={(e) => setF({ ...f, lastName: e.target.value })} placeholder="Last" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      </div>
      <Field label="Title"><input className="input" value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Fleet Manager" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="Email"><input className="input" value={f.email ?? ""} onChange={(e) => setF({ ...f, email: e.target.value })} inputMode="email" placeholder="Email" style={{ minHeight: 44, fontSize: 15 }} /></Field>
        <Field label="Phone"><input className="input" value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" placeholder="Phone" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, cursor: "pointer", minHeight: 44 }}>
        <input type="checkbox" checked={!!f.isDecisionMaker} onChange={(e) => setF({ ...f, isDecisionMaker: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--accent-500)" }} />
        Decision-maker
      </label>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button type="button" disabled={pending || !f.firstName.trim()} onClick={submit} className="btn btn-primary" style={{ minHeight: 44 }}>{submitLabel}</button>
        <button type="button" disabled={pending} onClick={onCancel} className="btn btn-ghost">Cancel</button>
      </div>
      {note && <span style={{ fontSize: 13, color: "var(--accent-700)" }}>{note}</span>}
    </div>
  );
}

export function QuoteSection({ companyId, count }: { companyId: string; count: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState("");
  function record() {
    start(async () => {
      const res = await recordQuoteAction(companyId);
      if (res.error) setNote(res.error);
      else {
        setNote("");
        showToast("Quote recorded.");
        router.refresh();
      }
    });
  }
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h3 style={H3}>
        <i className="ph-duotone ph-flag-banner" style={{ fontSize: 26 }} />
        <span>Opportunity</span>
      </h3>
      <div style={{ display: "flex", alignItems: "center", gap: 14, minHeight: 56 }}>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 16, fontWeight: 600 }}>Quote sent</span>
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
            {count === 0 ? "No quotes recorded yet. No dollar amounts." : `${count} recorded.`}
          </span>
        </div>
        <button type="button" disabled={pending} onClick={record} className="btn btn-secondary" style={{ minHeight: 44 }}>
          <i className="ph-duotone ph-receipt" />
          <span>Record quote</span>
        </button>
      </div>
      <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
        Flag an opportunity from the outcome panel above — it leaves the Prospects queue on save.
      </span>
      {note && <span style={{ fontSize: 13, color: "var(--accent-700)" }}>{note}</span>}
    </section>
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
