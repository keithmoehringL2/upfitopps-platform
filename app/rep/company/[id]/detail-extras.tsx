"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  addContactAction,
  updateContactAction,
  removeContactAction,
  setContactDecisionMakerAction,
  saveCompanyNotesAction,
  updateCompanyDetailsAction,
  assignCompanyAction,
  setCompanyPriorityAction,
  addOpportunityAction,
  updateOpportunityAction,
  setOpportunityStatusAction,
  removeOpportunityAction,
  listOpportunitiesPageAction,
  type ContactFields,
  type CompanyDetailFields,
  type OpportunityFields,
  type OpportunityRow,
} from "@/lib/rep/actions";
import { showToast } from "@/lib/rep/toast";
import type { CompanyDetailsRow } from "@/lib/rep/company-details";
import { fmtPriority } from "@/lib/rep/priority";

/** Owner picker data for the company details form: current owner and the team's active reps. */
export interface OwnerChoice { current: string | null; reps: { id: string; label: string }[] }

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

export function CompanyNotes({ companyId, initial }: { companyId: string; initial: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [value, setValue] = useState(initial ?? "");
  const [saved, setSaved] = useState(initial ?? "");
  const dirty = value !== saved;

  function save() {
    start(async () => {
      const res = await saveCompanyNotesAction(companyId, value);
      if (res.error) showToast(res.error);
      else { setSaved(value); showToast("Notes saved."); router.refresh(); }
    });
  }

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h3 style={H3}>
        <i className="ph-duotone ph-note-pencil" style={{ fontSize: 26 }} />
        <span>Notes</span>
      </h3>
      <textarea
        className="input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={3}
        placeholder="Notes about this company — context, history, anything useful for the next call."
        style={{ fontSize: 15, lineHeight: 1.5, resize: "vertical", minHeight: 84 }}
      />
      {dirty && (
        <button type="button" disabled={pending} onClick={save} className="btn btn-primary" style={{ alignSelf: "flex-start", minHeight: 44 }}>
          {pending ? "Saving…" : "Save notes"}
        </button>
      )}
    </section>
  );
}

type DetailDraft = Record<Exclude<keyof CompanyDetailFields, "totalVehicles" | "truckCount" | "vanCount">, string> & {
  totalVehicles: string; truckCount: string; vanCount: string;
};

const toDraft = (c: CompanyDetailsRow): DetailDraft => ({
  phone: c.phone ?? "", website: c.website ?? "", address: c.address ?? "", city: c.city ?? "",
  state: c.state ?? "", zip: c.zip ?? "", industryPrimary: c.industryPrimary ?? "",
  totalVehicles: c.totalVehicles?.toString() ?? "", truckCount: c.truckCount?.toString() ?? "", vanCount: c.vanCount?.toString() ?? "",
});

const toCount = (s: string): number | null => {
  const v = parseInt(s, 10);
  return Number.isFinite(v) && v >= 0 ? v : null;
};

/**
 * Edit the company's own details (phone, website, address, industry, fleet).
 * Every field is shown, filled or empty, so missing data can be added. When the
 * company has no phone, the trigger reads "Add phone number" as a primary
 * button, standing in for the call button.
 */
export function CompanyDetailsEditor({
  companyId,
  details,
  addPhoneProminent = false,
  owner,
}: {
  companyId: string;
  details: CompanyDetailsRow;
  addPhoneProminent?: boolean;
  owner?: OwnerChoice;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return addPhoneProminent ? (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-primary" style={{ minHeight: 56, fontSize: 18 }}>
        <i className="ph-duotone ph-phone-plus" style={{ fontSize: 22 }} />
        <span>Add phone number</span>
      </button>
    ) : (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0, minHeight: 40 }}>
        <i className="ph-duotone ph-pencil-simple" />
        <span>Edit company details</span>
      </button>
    );
  }
  return <CompanyDetailsForm companyId={companyId} details={details} owner={owner} focusPhone={addPhoneProminent} onDone={() => setOpen(false)} />;
}

/** The company details form itself (opened by CompanyDetailsEditor or the header's "Edit company"). */
function CompanyDetailsForm({
  companyId,
  details,
  focusPhone = false,
  owner,
  onDone,
}: {
  companyId: string;
  details: CompanyDetailsRow;
  focusPhone?: boolean;
  owner?: OwnerChoice;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState<DetailDraft>(() => toDraft(details));
  const [ownerId, setOwnerId] = useState(owner?.current ?? "");
  const set = (k: keyof DetailDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  function save() {
    start(async () => {
      const res = await updateCompanyDetailsAction(companyId, {
        phone: f.phone, website: f.website, address: f.address, city: f.city, state: f.state, zip: f.zip,
        industryPrimary: f.industryPrimary,
        totalVehicles: toCount(f.totalVehicles), truckCount: toCount(f.truckCount), vanCount: toCount(f.vanCount),
      });
      if (res.error) { showToast(res.error); return; }
      if (owner && ownerId && ownerId !== (owner.current ?? "")) {
        const a = await assignCompanyAction(companyId, ownerId);
        if (a.error) { showToast(a.error); router.refresh(); return; }
      }
      if (res.error) showToast(res.error);
      else { onDone(); showToast("Company details saved."); router.refresh(); }
    });
  }

  const input = (k: keyof DetailDraft, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label}>
      <input className="input" value={f[k]} onChange={set(k)} style={{ minHeight: 44, fontSize: 15 }} {...props} />
    </Field>
  );

  return (
    <div style={{ padding: 14, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)", display: "flex", flexDirection: "column", gap: 12 }}>
      <h4 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Company details</h4>
      {owner && (
        <Field label="Owner">
          <select className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} style={{ minHeight: 44, fontSize: 15 }}>
            {!owner.current && <option value="">Unassigned</option>}
            {owner.current && !owner.reps.some((r) => r.id === owner.current) && <option value={owner.current}>Current owner (inactive)</option>}
            {owner.reps.map((r) => (<option key={r.id} value={r.id}>{r.label}</option>))}
          </select>
        </Field>
      )}
      {input("phone", "Phone", { inputMode: "tel", autoComplete: "off", placeholder: "(555) 555-5555", autoFocus: focusPhone })}
      {input("website", "Website", { inputMode: "url", autoCapitalize: "none", placeholder: "example.com" })}
      {input("address", "Street address")}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,0.7fr) minmax(0,1fr)", gap: 10 }}>
        {input("city", "City")}
        {input("state", "State", { maxLength: 2, autoCapitalize: "characters" })}
        {input("zip", "ZIP", { inputMode: "numeric" })}
      </div>
      {input("industryPrimary", "Industry")}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 10 }}>
        {input("totalVehicles", "Vehicles", { inputMode: "numeric" })}
        {input("truckCount", "Trucks", { inputMode: "numeric" })}
        {input("vanCount", "Vans", { inputMode: "numeric" })}
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        <button type="button" disabled={pending} onClick={save} className="btn btn-primary" style={{ minHeight: 44 }}>
          {pending ? "Saving…" : "Save details"}
        </button>
        <button type="button" disabled={pending} onClick={onDone} className="btn btn-ghost" style={{ minHeight: 44 }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const LINK_BTN: React.CSSProperties = { paddingLeft: 0, paddingRight: 6, minHeight: 36, fontSize: 14 };

/**
 * Rep company header, right under the address: "Edit company" and "Add note" /
 * "Edit note" links. Edit company opens the details form here; the note link
 * opens a notes box. A saved note shows here, between the address and the fleet.
 */
export function CompanyHeaderEdits({
  companyId,
  details,
  notes,
  owner,
}: {
  companyId: string;
  details: CompanyDetailsRow;
  notes: string | null;
  owner?: OwnerChoice;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editingCompany, setEditingCompany] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [value, setValue] = useState(notes ?? "");
  const hasNote = !!notes?.trim();

  function openNote() {
    setValue(notes ?? "");
    setEditingNote(true);
  }
  function saveNote() {
    start(async () => {
      const res = await saveCompanyNotesAction(companyId, value);
      if (res.error) showToast(res.error);
      else { setEditingNote(false); showToast(value.trim() ? "Note saved." : "Note removed."); router.refresh(); }
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: -4 }}>
        {!editingCompany && (
          <button type="button" onClick={() => setEditingCompany(true)} className="btn btn-ghost" style={LINK_BTN}>
            <i className="ph-duotone ph-pencil-simple" />
            <span>Edit company</span>
          </button>
        )}
        {!editingNote && (
          <button type="button" onClick={openNote} className="btn btn-ghost" style={LINK_BTN}>
            <i className="ph-duotone ph-note-pencil" />
            <span>{hasNote ? "Edit note" : "Add note"}</span>
          </button>
        )}
      </div>

      {editingCompany && (
        <CompanyDetailsForm companyId={companyId} details={details} owner={owner} onDone={() => setEditingCompany(false)} />
      )}

      {editingNote ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea
            className="input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            rows={3}
            autoFocus
            placeholder="Notes about this company — context, history, anything useful for the next call."
            style={{ fontSize: 15, lineHeight: 1.5, resize: "vertical", minHeight: 84 }}
          />
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" disabled={pending} onClick={saveNote} className="btn btn-primary" style={{ minHeight: 40 }}>
              {pending ? "Saving…" : "Save note"}
            </button>
            <button type="button" disabled={pending} onClick={() => setEditingNote(false)} className="btn btn-ghost" style={{ minHeight: 40 }}>
              Cancel
            </button>
          </div>
        </div>
      ) : hasNote ? (
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--neutral-800)", whiteSpace: "pre-wrap", padding: "10px 12px", background: "color-mix(in srgb, var(--accent-700) 6%, transparent)", borderRadius: "var(--radius-md)" }}>
          {notes}
        </p>
      ) : null}
    </div>
  );
}

const PRIORITY_CHOICES: (number | null)[] = [null, 1, 2, 3, 4, 5];

/**
 * The priority score in the company header. Tapping it opens a picker to set it
 * by hand to blank or 1–5 (the Prospects queue sorts by it).
 */
export function PriorityPicker({
  companyId,
  score,
  size = 30,
}: {
  companyId: string;
  score: string | null;
  size?: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const current = score == null ? null : parseFloat(score);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function choose(v: number | null) {
    if (v === current || (v === null && current === null)) { setOpen(false); return; }
    start(async () => {
      const res = await setCompanyPriorityAction(companyId, v);
      if (res.error) showToast(res.error);
      else { setOpen(false); showToast(v === null ? "Priority cleared." : `Priority set to ${v}.`); router.refresh(); }
    });
  }

  return (
    <div style={{ position: "relative", flex: "none" }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Change priority"
        style={{
          display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2,
          background: "transparent", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit",
        }}
      >
        <span style={{ fontSize: size, fontWeight: 600, lineHeight: 1 }}>{fmtPriority(score)}</span>
        <span style={{ fontSize: 10, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 3 }}>
          priority / 5 <i className="ph-duotone ph-caret-down" style={{ fontSize: 11 }} />
        </span>
      </button>

      {open && (
        <>
          {/* Tap outside to close */}
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 30 }} />
          <div
            role="menu"
            aria-label="Set priority"
            style={{
              position: "absolute", top: "calc(100% + 8px)", right: 0, zIndex: 31,
              background: "#fff", border: "1px solid var(--divider)", borderRadius: "var(--radius-md)",
              boxShadow: "var(--shadow-lg)", padding: 10, display: "flex", flexDirection: "column", gap: 8,
            }}
          >
            <span style={{ fontSize: 12, color: "var(--neutral-700)", whiteSpace: "nowrap" }}>Set priority (5 = highest)</span>
            <div style={{ display: "flex", gap: 6 }}>
              {PRIORITY_CHOICES.map((v) => {
                const selected = v === null ? current === null : current === v;
                return (
                  <button
                    key={v ?? "blank"}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    aria-label={v === null ? "Blank" : `Priority ${v}`}
                    disabled={pending}
                    onClick={() => choose(v)}
                    className={`btn ${selected ? "btn-primary" : "btn-secondary"}`}
                    style={{ minHeight: 40, width: 40, padding: 0, justifyContent: "center", fontSize: 16, fontWeight: 600 }}
                  >
                    {v ?? "—"}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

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
  const [confirmingRemove, setConfirmingRemove] = useState(false);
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
      if (res.error) { showToast(res.error); setConfirmingRemove(false); }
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

  const iconBtn: React.CSSProperties = { minHeight: 36, width: 36, padding: 0, justifyContent: "center", fontSize: 18 };

  return (
    <div style={{ padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)", display: "flex", flexDirection: "column", gap: 8 }}>
      {/* Name · title, with edit/remove in the upper right */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div style={{ minWidth: 0, paddingTop: 6, fontSize: 16, lineHeight: 1.3 }}>
          <span style={{ fontWeight: 600 }}>{fullName}</span>
          {contact.title && <span style={{ fontSize: 14, color: "var(--neutral-700)" }}> · {contact.title}</span>}
        </div>
        <div style={{ display: "flex", gap: 2, flex: "none", marginRight: -8, marginTop: -2 }}>
          <button type="button" disabled={pending} onClick={() => { setConfirmingRemove(false); setEditing(true); }} className="btn btn-ghost" style={iconBtn} aria-label={`Edit ${fullName}`} title="Edit">
            <i className="ph-duotone ph-pencil-simple" />
          </button>
          <button type="button" disabled={pending} onClick={() => setConfirmingRemove(true)} className="btn btn-ghost" style={{ ...iconBtn, color: "var(--color-accent-2-700)" }} aria-label={`Remove ${fullName}`} title="Remove">
            <i className="ph-duotone ph-trash" />
          </button>
        </div>
      </div>

      {/* Email and phone on one line (wraps on narrow screens) */}
      {(contact.email || contact.phone) && (
        <div style={{ display: "flex", flexWrap: "wrap", columnGap: 16, rowGap: 3, fontSize: 14, marginTop: -4 }}>
          {contact.email && (
            <a href={`mailto:${contact.email}`} style={{ color: "var(--accent-700)", display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none", minWidth: 0, overflowWrap: "anywhere" }}>
              <i className="ph-duotone ph-envelope-simple" style={{ flex: "none" }} /> {contact.email}
            </a>
          )}
          {contact.phone && (
            <a href={`tel:${contact.phone}`} style={{ color: "var(--accent-700)", display: "inline-flex", alignItems: "center", gap: 6, textDecoration: "none", whiteSpace: "nowrap" }}>
              <i className="ph-duotone ph-phone" /> {contact.phone}
            </a>
          )}
        </div>
      )}

      {/* Decision-maker checkbox: the box or its label toggles it */}
      <label
        style={{
          alignSelf: "flex-start",
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          fontSize: 14,
          minHeight: 32,
          cursor: pending ? "wait" : "pointer",
          opacity: pending ? 0.6 : 1,
          userSelect: "none",
        }}
      >
        <input
          type="checkbox"
          checked={contact.isDecisionMaker}
          disabled={pending}
          onChange={toggleDm}
          style={{ width: 18, height: 18, margin: 0, accentColor: "var(--accent-700)", cursor: "inherit" }}
        />
        Decision Maker
      </label>

      {/* The trash icon only asks; removal needs a second, deliberate tap. */}
      {confirmingRemove && (
        <div
          role="alertdialog"
          aria-label={`Remove ${fullName}?`}
          style={{
            marginTop: 4, padding: "10px 12px", borderRadius: "var(--radius-md)",
            background: "var(--color-accent-2-100)", display: "flex", flexDirection: "column", gap: 10,
          }}
        >
          <span style={{ fontSize: 14 }}>Remove {fullName} from this company? This can&rsquo;t be undone.</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              disabled={pending}
              onClick={remove}
              className="btn"
              style={{ minHeight: 40, background: "var(--color-accent-2-700)", color: "#fff", border: "none" }}
            >
              <i className="ph-duotone ph-trash" />
              <span>{pending ? "Removing…" : "Remove contact"}</span>
            </button>
            <button type="button" disabled={pending} onClick={() => setConfirmingRemove(false)} className="btn btn-secondary" style={{ minHeight: 40 }}>
              Cancel
            </button>
          </div>
        </div>
      )}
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

const fmtAmount = (a: string | null) => (a && Number.isFinite(Number(a)) ? `$${Number(a).toLocaleString(undefined, { maximumFractionDigits: 0 })}` : null);
const fmtDay = (d: string | Date | null) => (d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null);
const STATUS_TAG: Record<string, { label: string; cls: string }> = {
  open: { label: "Open", cls: "tag-accent" },
  won: { label: "Won", cls: "tag-accent" },
  lost: { label: "Lost", cls: "tag-accent-2" },
};
const blankOpp: OpportunityFields = { name: "", amount: "", status: "open", notes: "" };

export function OpportunitiesSection({ companyId, opportunities, total }: { companyId: string; opportunities: OpportunityRow[]; total: number }) {
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState(false);

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <h3 style={H3}>
          <i className="ph-duotone ph-flag-banner" style={{ fontSize: 26 }} />
          <span>Opportunities</span>
        </h3>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className="btn btn-secondary" style={{ minHeight: 40 }}>
            <i className="ph-duotone ph-plus" /><span>Add opportunity</span>
          </button>
        )}
      </div>

      {total === 0 && !adding && (
        <p style={{ fontSize: 13, color: "var(--neutral-700)", margin: 0 }}>No opportunities yet. Add one when there&rsquo;s a live deal — it moves this company out of the Prospects queue.</p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {opportunities.map((o) => <OpportunityCard key={o.id} companyId={companyId} opp={o} />)}
      </div>

      {total > opportunities.length && (
        <button type="button" onClick={() => setExpanded(true)} className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0, minHeight: 40 }}>
          <i className="ph-duotone ph-arrows-out" /><span>View all {total} opportunities</span>
        </button>
      )}

      {adding && (
        <div style={{ padding: 14, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
          <OpportunityForm
            initial={blankOpp}
            withStatus
            submitLabel="Add opportunity"
            successMsg="Opportunity added."
            onDone={() => setAdding(false)}
            onCancel={() => setAdding(false)}
            run={(f) => addOpportunityAction(companyId, f)}
          />
        </div>
      )}

      {expanded && <OpportunitiesOverlay companyId={companyId} total={total} onClose={() => setExpanded(false)} />}
    </section>
  );
}

function OpportunityCard({ companyId, opp }: { companyId: string; opp: OpportunityRow }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const tag = STATUS_TAG[opp.status] ?? STATUS_TAG.open;
  const amount = fmtAmount(opp.amount);

  function setStatus(status: "open" | "won" | "lost") {
    start(async () => {
      const res = await setOpportunityStatusAction(opp.id, companyId, status);
      if (res.error) showToast(res.error);
      else { showToast(status === "won" ? "Marked Won." : status === "lost" ? "Marked Lost." : "Reopened."); router.refresh(); }
    });
  }
  function remove() {
    start(async () => {
      const res = await removeOpportunityAction(opp.id, companyId);
      if (res.error) showToast(res.error);
      else { showToast("Opportunity removed."); router.refresh(); }
    });
  }

  if (editing) {
    return (
      <div style={{ padding: 14, border: "1px solid var(--accent-500)", borderRadius: "var(--radius-lg)" }}>
        <OpportunityForm
          initial={{ name: opp.name ?? "", amount: opp.amount ?? "", notes: opp.notes ?? "" }}
          submitLabel="Save"
          successMsg="Opportunity saved."
          onDone={() => setEditing(false)}
          onCancel={() => setEditing(false)}
          run={(f) => updateOpportunityAction(opp.id, companyId, f)}
        />
      </div>
    );
  }

  return (
    <div style={{ padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 16, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {opp.name || "Opportunity"}
            <span className={`tag ${tag.cls}`} style={{ fontSize: 11 }}>{tag.label}</span>
          </span>
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
            {amount ? `${amount} · ` : ""}Created {fmtDay(opp.createdAt)}{opp.closeDate ? ` · Closed ${fmtDay(opp.closeDate)}` : ""}
          </span>
        </div>
        {amount && <span style={{ fontSize: 18, fontWeight: 700, flex: "none" }}>{amount}</span>}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {(["open", "won", "lost"] as const).map((s) => (
          <button key={s} type="button" disabled={pending || opp.status === s} onClick={() => setStatus(s)}
            className={`btn ${opp.status === s ? "btn-primary" : "btn-ghost"}`} style={{ minHeight: 36, fontSize: 13 }}>
            {STATUS_TAG[s].label}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        <button type="button" disabled={pending} onClick={() => setEditing(true)} className="btn btn-ghost" style={{ minHeight: 36 }}>
          <i className="ph-duotone ph-pencil-simple" /><span>Edit</span>
        </button>
        <button type="button" disabled={pending} onClick={remove} className="btn btn-ghost" style={{ minHeight: 36, color: "var(--color-accent-2-700)" }}>
          <i className="ph-duotone ph-trash" />
        </button>
      </div>
    </div>
  );
}

function OpportunityForm({
  initial, withStatus, submitLabel, successMsg, run, onDone, onCancel,
}: {
  initial: OpportunityFields;
  withStatus?: boolean;
  submitLabel: string;
  successMsg: string;
  run: (f: OpportunityFields) => Promise<{ ok?: true; error?: string }>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState<OpportunityFields>(initial);
  const [note, setNote] = useState("");

  function submit() {
    start(async () => {
      const res = await run(f);
      if (res.error) setNote(res.error);
      else { setNote(""); showToast(successMsg); onDone(); router.refresh(); }
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Field label="Name"><input className="input" value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. 10-van shelving upfit" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      <Field label="Amount"><input className="input" value={f.amount ?? ""} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" placeholder="$ amount (optional)" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      {withStatus && (
        <Field label="Status">
          <div style={{ display: "flex", gap: 6 }}>
            {(["open", "won", "lost"] as const).map((s) => (
              <button key={s} type="button" onClick={() => setF({ ...f, status: s })}
                className={`btn ${(f.status ?? "open") === s ? "btn-primary" : "btn-secondary"}`} style={{ minHeight: 40, flex: 1 }}>
                {STATUS_TAG[s].label}
              </button>
            ))}
          </div>
        </Field>
      )}
      <Field label="Notes"><input className="input" value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Optional" style={{ minHeight: 44, fontSize: 15 }} /></Field>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button type="button" disabled={pending} onClick={submit} className="btn btn-primary" style={{ minHeight: 44 }}>{submitLabel}</button>
        <button type="button" disabled={pending} onClick={onCancel} className="btn btn-ghost">Cancel</button>
      </div>
      {note && <span style={{ fontSize: 13, color: "var(--accent-700)" }}>{note}</span>}
    </div>
  );
}

function OpportunitiesOverlay({ companyId, total, onClose }: { companyId: string; total: number; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<OpportunityRow[]>([]);
  const [count, setCount] = useState(total);
  const [pending, start] = useTransition();
  const PAGE = 10;

  useEffect(() => {
    start(async () => {
      const res = await listOpportunitiesPageAction(companyId, offset);
      if (res.ok) { setRows(res.rows); setCount(res.total); }
    });
  }, [companyId, offset]);

  const from = count === 0 ? 0 : offset + 1;
  const to = Math.min(offset + PAGE, count);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "color-mix(in srgb, #000 45%, transparent)", display: "grid", placeItems: "center", padding: 16, zIndex: 50 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 460, maxHeight: "85dvh", background: "var(--bg)", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-lg, 0 20px 50px rgba(0,0,0,0.3))", display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: "1px solid var(--divider)" }}>
          <span style={{ fontSize: 17, fontWeight: 600 }}>All opportunities</span>
          <button type="button" onClick={onClose} className="btn btn-ghost" style={{ minHeight: 40 }}><i className="ph-duotone ph-x" /></button>
        </div>
        <div style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {pending && rows.length === 0 ? (
            <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>Loading…</p>
          ) : (
            rows.map((o) => <OpportunityCard key={o.id} companyId={companyId} opp={o} />)
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderTop: "1px solid var(--divider)" }}>
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{from}–{to} of {count}</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" disabled={pending || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} className="btn btn-secondary" style={{ minHeight: 40 }}>Prev</button>
            <button type="button" disabled={pending || to >= count} onClick={() => setOffset(offset + PAGE)} className="btn btn-secondary" style={{ minHeight: 40 }}>Next</button>
          </div>
        </div>
      </div>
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
