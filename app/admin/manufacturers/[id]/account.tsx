"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  addManufacturerUserAction,
  deleteManufacturerUserAction,
  manufacturerSetupLinkAction,
  setAssignmentRepAction,
} from "@/lib/admin/actions";

type Role = "mfr_regional" | "mfr_leadership";
type Tab = "users" | "assignments";

export interface ManufacturerDetail {
  id: string;
  name: string;
  status: string;
  users: { id: string; name: string | null; email: string; role: string }[];
  regionals: { id: string; name: string | null; email: string }[];
  programs: { id: string; name: string; code: string | null }[];
  assignments: { pdId: string; distributorId: string; distributorName: string; cohort: string | null; programName: string; regionalRepUserId: string | null }[];
}

const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: "Active", cls: "tag-accent" },
  paused: { label: "Paused", cls: "tag-neutral" },
  disabled: { label: "Disabled", cls: "tag-accent-2" },
};
const TABS: { key: Tab; label: string }[] = [
  { key: "users", label: "Users" },
  { key: "assignments", label: "Program assignments" },
];
const emailOk = (s: string) => /^\S+@\S+\.\S+$/.test(s.trim());
const H3: React.CSSProperties = { margin: 0, fontSize: 20, fontWeight: 600 };
const HELP: React.CSSProperties = { margin: 0, fontSize: 13, color: "var(--neutral-700)" };

export function ManufacturerAccount({ manufacturer: m }: { manufacturer: ManufacturerDetail }) {
  const [tab, setTab] = useState<Tab>("users");
  const [note, setNote] = useState("");
  const st = STATUS[m.status] ?? STATUS.active;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <Link href="/manufacturers" className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0 }}>
        <i className="ph-duotone ph-caret-left" /><span>Manufacturers</span>
      </Link>

      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <span aria-hidden style={{ width: 56, height: 56, borderRadius: 12, flex: "none", background: "var(--accent-700)", color: "#fff", display: "grid", placeItems: "center", fontSize: 24, fontWeight: 600 }}>
          {m.name.slice(0, 1).toUpperCase()}
        </span>
        <div>
          <h1 style={{ margin: 0, fontSize: 32, fontWeight: 600 }}>{m.name}</h1>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 4, flexWrap: "wrap" }}>
            <span className={`tag ${st.cls}`}>{st.label}</span>
            <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
              {m.users.length} portal user{m.users.length === 1 ? "" : "s"} · {m.programs.length} program{m.programs.length === 1 ? "" : "s"} · {new Set(m.assignments.map((a) => a.distributorId)).size} distributor{new Set(m.assignments.map((a) => a.distributorId)).size === 1 ? "" : "s"}
            </span>
          </div>
        </div>
      </div>

      <div role="tablist" style={{ display: "flex", gap: 24, borderBottom: "1px solid var(--divider)" }}>
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { setTab(t.key); setNote(""); }} style={{
            background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 16,
            padding: "6px 0 10px", color: tab === t.key ? "var(--accent-700)" : "var(--text)",
            boxShadow: tab === t.key ? "inset 0 -2px 0 var(--accent-500)" : "none", fontWeight: tab === t.key ? 600 : 400,
          }}>{t.label}</button>
        ))}
      </div>

      {note && <div style={{ fontSize: 14, color: "var(--accent-700)" }}>{note}</div>}

      {tab === "users" && <UsersTab m={m} setNote={setNote} />}
      {tab === "assignments" && <AssignmentsTab m={m} setNote={setNote} />}
    </div>
  );
}

function UsersTab({ m, setNote }: { m: ManufacturerDetail; setNote: (s: string) => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [form, setForm] = useState<{ name: string; email: string; role: Role }>({ name: "", email: "", role: "mfr_regional" });
  const [links, setLinks] = useState<Record<string, string>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);

  function addUser() {
    if (!form.name.trim() || !emailOk(form.email)) { setNote("Enter a name and a valid email."); return; }
    start(async () => {
      const res = await addManufacturerUserAction(m.id, form);
      if (res.ok) { setNote(`${form.name.trim()} added to the ${m.name} portal.`); setForm({ name: "", email: "", role: "mfr_regional" }); router.refresh(); }
      else setNote(res.error);
    });
  }
  function setupLink(userId: string) {
    start(async () => {
      const res = await manufacturerSetupLinkAction(userId);
      if (res.ok) setLinks((l) => ({ ...l, [userId]: res.link }));
      else setNote(res.error);
    });
  }
  function remove(u: ManufacturerDetail["users"][number]) {
    start(async () => {
      const res = await deleteManufacturerUserAction(u.id);
      setConfirmId(null);
      if (res.ok) { setNote(`${u.name ?? u.email} was deleted and can no longer sign in to the portal.`); router.refresh(); }
      else setNote(res.error);
    });
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.4fr) minmax(0,1fr)", gap: 48 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><h3 style={H3}>Portal users</h3><p style={HELP}>Leadership sees every distributor in this manufacturer’s programs. Regional reps see only the assignments set on the Program assignments tab.</p></div>
        {m.users.length === 0 ? (
          <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>No portal users yet.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {m.users.map((u) => (
              <div key={u.id} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 0", borderBottom: "1px solid var(--divider)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", flexDirection: "column", minWidth: 0, marginRight: "auto" }}>
                    <span style={{ fontSize: 15, fontWeight: 600 }}>{u.name ?? u.email}</span>
                    <span style={{ fontSize: 12, color: "var(--neutral-700)" }}>{u.email}</span>
                  </div>
                  <span className={`tag ${u.role === "mfr_leadership" ? "tag-accent" : "tag-neutral"}`}>{u.role === "mfr_leadership" ? "Leadership" : "Regional rep"}</span>
                  <button type="button" className="btn btn-ghost" style={{ fontSize: 13, minHeight: 36 }} disabled={busy} onClick={() => setupLink(u.id)}>Setup link</button>
                  <button type="button" className="btn btn-ghost" style={{ fontSize: 13, minHeight: 36, color: "var(--color-accent-2-700, #aa0b56)" }} disabled={busy} onClick={() => setConfirmId(u.id)}>
                    <i className="ph-duotone ph-trash" /><span>Delete</span>
                  </button>
                </div>
                {links[u.id] && <a href={links[u.id]} style={{ fontSize: 12, color: "var(--accent-700)", wordBreak: "break-all" }}>{links[u.id]}</a>}
                {confirmId === u.id && (
                  <div role="alertdialog" aria-label={`Delete ${u.name ?? u.email}?`} style={{ display: "flex", flexDirection: "column", gap: 10, padding: 14, borderRadius: "var(--radius-md)", background: "var(--neutral-100)" }}>
                    <span style={{ fontSize: 14 }}>
                      <strong>Delete {u.name ?? u.email}?</strong> They’ll be signed out and can no longer use the portal.
                      {m.assignments.some((a) => a.regionalRepUserId === u.id) && " They’ll also be removed as regional rep from their program assignments."} This can’t be undone.
                    </span>
                    <div style={{ display: "flex", gap: 10 }}>
                      <button type="button" className="btn btn-primary" style={{ minHeight: 40, background: "var(--color-accent-2-700, #aa0b56)" }} disabled={busy} onClick={() => remove(u)}>
                        {busy ? "Deleting…" : "Delete user"}
                      </button>
                      <button type="button" className="btn btn-secondary" style={{ minHeight: 40 }} disabled={busy} onClick={() => setConfirmId(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><h3 style={H3}>Add a portal user</h3><p style={HELP}>Send them a setup link afterward so they can set a password.</p></div>
        <div className="field"><label htmlFor="mu-name">Name</label>
          <input id="mu-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ minHeight: 42 }} /></div>
        <div className="field"><label htmlFor="mu-email">Email</label>
          <input id="mu-email" className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@company.com" style={{ minHeight: 42 }} /></div>
        <div className="field"><label htmlFor="mu-role">Role</label>
          <select id="mu-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} style={{ minHeight: 42 }}>
            <option value="mfr_regional">Regional rep</option>
            <option value="mfr_leadership">Leadership</option>
          </select></div>
        <button type="button" className="btn btn-primary" style={{ minHeight: 44, alignSelf: "flex-start" }} disabled={busy || !form.name.trim() || !emailOk(form.email)} onClick={addUser}>
          <i className="ph-duotone ph-user-plus" /><span>Add user</span>
        </button>
      </div>
    </div>
  );
}

function AssignmentsTab({ m, setNote }: { m: ManufacturerDetail; setNote: (s: string) => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();

  function setRep(pdId: string, repId: string, distributorName: string) {
    start(async () => {
      const res = await setAssignmentRepAction(pdId, repId || null);
      if (res.ok) {
        const rep = m.regionals.find((r) => r.id === repId);
        setNote(`${distributorName} assigned to ${rep ? (rep.name ?? rep.email) : "no regional rep"} · portal access updated.`);
        router.refresh();
      } else setNote(res.error);
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <h3 style={H3}>Program assignments</h3>
        <p style={HELP}>
          Distributors in {m.name}’s program{m.programs.length === 1 ? "" : "s"}{m.programs.length ? ` (${m.programs.map((p) => p.name).join(", ")})` : ""}. Pick the regional rep who can see each one. Add a distributor to a program from that distributor’s Programs tab.
        </p>
      </div>
      {m.assignments.length === 0 ? (
        <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>No distributors in this manufacturer’s programs yet.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ minWidth: 720 }}>
            <thead><tr><th>Distributor</th><th>Program</th><th>Cohort</th><th>Regional rep</th></tr></thead>
            <tbody>
              {m.assignments.map((a) => (
                <tr key={a.pdId}>
                  <td style={{ fontWeight: 600 }}><Link href={`/distributors/${a.distributorId}`} style={{ color: "inherit" }}>{a.distributorName}</Link></td>
                  <td>{a.programName}</td>
                  <td style={{ fontSize: 13, color: "var(--neutral-700)" }}>{a.cohort ?? "—"}</td>
                  <td>
                    <select className="input" aria-label={`Regional rep for ${a.distributorName}`} value={a.regionalRepUserId ?? ""} disabled={busy} onChange={(e) => setRep(a.pdId, e.target.value, a.distributorName)} style={{ minHeight: 38, minWidth: 200 }}>
                      <option value="">Unassigned</option>
                      {m.regionals.map((r) => <option key={r.id} value={r.id}>{r.name ?? r.email}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {m.regionals.length === 0 && m.assignments.length > 0 && (
        <p style={HELP}>No regional reps yet. Add one on the Users tab to assign them here.</p>
      )}
    </div>
  );
}
