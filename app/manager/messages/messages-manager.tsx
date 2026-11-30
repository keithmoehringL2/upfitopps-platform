"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createMessageAction,
  updateMessageAction,
  setMessageActiveAction,
  deleteMessageAction,
  type MessageInput,
} from "@/lib/manager/actions";

export interface MsgRow {
  id: string;
  title: string | null;
  body: string;
  startDate: string | null;
  endDate: string | null;
  active: boolean;
  createdAt: string | Date;
  dismissals: number;
}

const today = () => new Date().toISOString().slice(0, 10);
const fmtDay = (d: string | null) => (d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null);

function statusOf(m: MsgRow): { label: string; cls: string } {
  const t = today();
  if (!m.active || (m.endDate && m.endDate < t)) return { label: "Ended", cls: "tag-neutral" };
  if (m.startDate && m.startDate > t) return { label: "Scheduled", cls: "tag-accent-2" };
  return { label: "Active", cls: "tag-accent" };
}

export function MessagesManager({ messages, repCount }: { messages: MsgRow[]; repCount: number }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, maxWidth: 760 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Messages</h1>
        <p style={{ margin: 0, fontSize: 15, color: "var(--neutral-700)" }}>
          Post talking points or a campaign to your whole team. Reps see active messages at the top of their app and can dismiss them.
        </p>
      </div>

      <ComposeForm />

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>Posted messages</h2>
        {messages.length === 0 ? (
          <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>Nothing posted yet.</p>
        ) : (
          messages.map((m) => <MessageRow key={m.id} m={m} repCount={repCount} />)
        )}
      </div>
    </div>
  );
}

function ComposeForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState<MessageInput>({ title: "", body: "", startDate: today(), endDate: "" });
  const [note, setNote] = useState("");

  function post() {
    if (!f.body.trim()) { setNote("Enter a message."); return; }
    start(async () => {
      const res = await createMessageAction(f);
      if (res.error) setNote(res.error);
      else { setNote(""); setF({ title: "", body: "", startDate: today(), endDate: "" }); router.refresh(); }
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 20, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
      <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>New message</h2>
      <Field label="Title (optional)"><input className="input" value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Q1 refinancing push" style={{ minHeight: 42 }} /></Field>
      <Field label="Message"><textarea className="input" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} rows={4} placeholder="Talking points for the team…" style={{ resize: "vertical", minHeight: 96, lineHeight: 1.5 }} /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, maxWidth: 420 }}>
        <Field label="Start"><input className="input" type="date" value={f.startDate ?? ""} onChange={(e) => setF({ ...f, startDate: e.target.value })} style={{ minHeight: 42 }} /></Field>
        <Field label="End (optional)"><input className="input" type="date" value={f.endDate ?? ""} onChange={(e) => setF({ ...f, endDate: e.target.value })} style={{ minHeight: 42 }} /></Field>
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button type="button" disabled={pending || !f.body.trim()} onClick={post} className="btn btn-primary" style={{ minHeight: 44 }}>{pending ? "Posting…" : "Post message"}</button>
        {note && <span style={{ fontSize: 13, color: "var(--color-accent-2-700, #aa0b56)" }}>{note}</span>}
      </div>
    </div>
  );
}

function MessageRow({ m, repCount }: { m: MsgRow; repCount: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState<MessageInput>({ title: m.title ?? "", body: m.body, startDate: m.startDate ?? "", endDate: m.endDate ?? "" });
  const status = statusOf(m);
  const ended = !m.active;

  const run = (fn: () => Promise<{ error?: string }>) => start(async () => { const r = await fn(); if (!r.error) router.refresh(); });
  const win = [fmtDay(m.startDate) ?? "immediately", fmtDay(m.endDate) ?? "no end"].join(" → ");

  if (editing) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 16, border: "1px solid var(--accent-500)", borderRadius: "var(--radius-lg)" }}>
        <Field label="Title"><input className="input" value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} style={{ minHeight: 42 }} /></Field>
        <Field label="Message"><textarea className="input" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} rows={4} style={{ resize: "vertical", minHeight: 90, lineHeight: 1.5 }} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, maxWidth: 420 }}>
          <Field label="Start"><input className="input" type="date" value={f.startDate ?? ""} onChange={(e) => setF({ ...f, startDate: e.target.value })} style={{ minHeight: 42 }} /></Field>
          <Field label="End"><input className="input" type="date" value={f.endDate ?? ""} onChange={(e) => setF({ ...f, endDate: e.target.value })} style={{ minHeight: 42 }} /></Field>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button type="button" disabled={pending || !f.body.trim()} onClick={() => run(async () => { const r = await updateMessageAction(m.id, f); if (!r.error) setEditing(false); return r; })} className="btn btn-primary" style={{ minHeight: 42 }}>Save</button>
          <button type="button" onClick={() => setEditing(false)} className="btn btn-ghost" style={{ minHeight: 42 }}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 16, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span className={`tag ${status.cls}`} style={{ fontSize: 12 }}>{status.label}</span>
        <span style={{ fontSize: 16, fontWeight: 600 }}>{m.title || "Message"}</span>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{win}</span>
      </div>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{m.body}</p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{m.dismissals} of {repCount} rep{repCount === 1 ? "" : "s"} dismissed</span>
        <span style={{ flex: 1 }} />
        <button type="button" disabled={pending} onClick={() => setEditing(true)} className="btn btn-ghost" style={{ minHeight: 38 }}><i className="ph-duotone ph-pencil-simple" /><span>Edit</span></button>
        <button type="button" disabled={pending} onClick={() => run(() => setMessageActiveAction(m.id, ended))} className="btn btn-ghost" style={{ minHeight: 38 }}>
          <i className={`ph-duotone ${ended ? "ph-arrow-counter-clockwise" : "ph-stop-circle"}`} /><span>{ended ? "Reactivate" : "End"}</span>
        </button>
        <button type="button" disabled={pending} onClick={() => run(() => deleteMessageAction(m.id))} className="btn btn-ghost" style={{ minHeight: 38, color: "var(--color-accent-2-700)" }}><i className="ph-duotone ph-trash" /></button>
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
