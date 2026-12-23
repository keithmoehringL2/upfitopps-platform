"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { logOutcome, type LogState } from "@/lib/rep/actions";
import { FOLLOW_UP_OPTIONS, OUTCOMES } from "@/lib/rep/outcomes";
import { markSkipped, queueToast } from "@/lib/rep/session-state";
import { enqueueOutcome } from "@/lib/rep/outbox";
import { showToast } from "@/lib/rep/toast";

const TODAY = new Date().toISOString().slice(0, 10);
function daysFromToday(dateStr: string): number | null {
  if (!dateStr) return null;
  const ms = new Date(dateStr + "T00:00:00").getTime() - new Date(TODAY + "T00:00:00").getTime();
  const d = Math.round(ms / 86_400_000);
  return d > 0 ? d : null;
}

/**
 * `variant="rep"` (default) is the mobile flow: offline outbox, Skip, and
 * "Save & next" back to the queue. `variant="manager"` stays on the company
 * page: it saves, toasts, resets and refreshes the record in place.
 */
export function LogOutcomeForm({
  companyId,
  variant = "rep",
}: {
  companyId: string;
  variant?: "rep" | "manager";
}) {
  const isManager = variant === "manager";
  const router = useRouter();
  const [state, action, pending] = useActionState<LogState | undefined, FormData>(
    logOutcome,
    undefined,
  );
  const [outcome, setOutcome] = useState<string>("");
  const [who, setWho] = useState("");
  const [notInterested, setNotInterested] = useState(false);
  const [note, setNote] = useState("");
  const [followUpDays, setFollowUpDays] = useState<number | null>(null);
  const [fuDate, setFuDate] = useState("");
  const [removeOn, setRemoveOn] = useState(false);
  const [removeKind, setRemoveKind] = useState<"remove" | "dnc">("remove");

  // On a successful save: reps get handed back to the queue with a toast;
  // managers stay on the record, which refreshes with the new activity.
  useEffect(() => {
    if (!state?.ok) return;
    if (isManager) {
      showToast(state.toast ?? "Outcome logged.");
      setOutcome(""); setWho(""); setNotInterested(false); setNote("");
      setFollowUpDays(null); setFuDate(""); setRemoveOn(false); setRemoveKind("remove");
      router.refresh();
    } else {
      queueToast(state.toast ?? "Outcome logged.");
      router.push("/rep");
    }
  }, [state, router, isManager]);

  const isGk = outcome === "gatekeeper";
  const isDm = outcome === "decision_maker";
  const isMessage = outcome === "texted" || outcome === "emailed";
  const hasNote = isGk || isDm || isMessage;

  // When offline, don't hit the server action — queue the outcome in the local
  // outbox (IndexedDB) and move on. OfflineSync replays it on reconnect.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (!isManager && typeof navigator !== "undefined" && !navigator.onLine) {
      e.preventDefault();
      const payload: Record<string, string> = {
        companyId,
        outcome,
        note: composedNote,
        notInterested: isDm && notInterested ? "1" : "",
        followUpDays: followUpDays != null ? String(followUpDays) : "",
        remove: removeOn ? removeKind : "",
      };
      void enqueueOutcome(companyId, payload).then(() => {
        queueToast("Logged — will sync when online.");
        router.push("/rep");
      });
    }
  }

  // Compose the note the way the prototype does for gatekeeper calls. Notes
  // only apply to Gatekeeper / Decision-Maker / Texted / Emailed, so any note
  // typed before switching to another outcome is dropped on submit.
  const composedNote = !hasNote
    ? ""
    : isGk && who.trim()
      ? `Spoke with ${who.trim()}. ${note}`.trim()
      : note;

  return (
    <form action={action} onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <input type="hidden" name="companyId" value={companyId} />
      <input type="hidden" name="outcome" value={outcome} />
      <input type="hidden" name="note" value={composedNote} />
      <input type="hidden" name="notInterested" value={isDm && notInterested ? "1" : ""} />
      <input type="hidden" name="followUpDays" value={followUpDays ?? ""} />
      <input type="hidden" name="remove" value={removeOn ? removeKind : ""} />

      {/* Outcome tiles */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {OUTCOMES.map((o) => {
          const active = outcome === o.value;
          return (
            <button
              key={o.value}
              type="button"
              onClick={() => {
                setOutcome(active ? "" : o.value);
                setFollowUpDays(null);
                setFuDate("");
              }}
              className={`btn ${active ? "btn-primary" : "btn-secondary"}`}
              style={{
                minHeight: 72,
                justifyContent: "flex-start",
                textAlign: "left",
                fontSize: 16,
                lineHeight: 1.2,
                padding: "12px 14px",
                gap: 10,
              }}
            >
              <i className={`ph-duotone ${o.icon}`} style={{ fontSize: 26, flex: "none" }} />
              <span>{o.label}</span>
            </button>
          );
        })}
      </div>

      {outcome && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingTop: 6 }}>
          {isGk && (
            <div className="field">
              <label>Who did you speak with? (optional)</label>
              <input
                className="input"
                value={who}
                onChange={(e) => setWho(e.target.value)}
                placeholder="Name or role"
                style={{ minHeight: 44, fontSize: 15 }}
              />
            </div>
          )}

          {isDm && (
            <div className="seg" style={{ alignSelf: "flex-start" }}>
              <label className="seg-opt" style={{ padding: "12px 14px", minHeight: 44 }}>
                <input type="radio" name="dmi" checked={!notInterested} onChange={() => setNotInterested(false)} />
                Keep following up
              </label>
              <label className="seg-opt" style={{ padding: "12px 14px", minHeight: 44 }}>
                <input type="radio" name="dmi" checked={notInterested} onChange={() => setNotInterested(true)} />
                Not interested now
              </label>
            </div>
          )}

          {/* A free-text note is offered for Gatekeeper and Decision-Maker calls
              (per the design), and for texts and emails. */}
          {hasNote && (
            <div className="field">
              <label>Note (optional)</label>
              <textarea
                className="input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={outcome === "texted" ? "What was the text about?" : outcome === "emailed" ? "What was the email about?" : "What happened?"}
                style={{ minHeight: 72, fontSize: 15 }}
              />
            </div>
          )}

          {/* Follow-up */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 12, color: "var(--neutral-800)" }}>Follow-up</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {FOLLOW_UP_OPTIONS.map((f) => {
                const active = followUpDays === f.days && !fuDate;
                return (
                  <button
                    key={f.days}
                    type="button"
                    onClick={() => {
                      setFollowUpDays(active ? null : f.days);
                      setFuDate("");
                    }}
                    className={`btn ${active ? "btn-primary" : "btn-secondary"}`}
                    style={{ minHeight: 44, fontSize: 14 }}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
            <input
              className="input"
              type="date"
              value={fuDate}
              min={TODAY}
              onChange={(e) => {
                setFuDate(e.target.value);
                setFollowUpDays(daysFromToday(e.target.value));
              }}
              style={{ minHeight: 44, fontSize: 15 }}
            />
          </div>

          {/* Remove toggle */}
          <Toggle
            label="Remove from outreach"
            sub="Stop prospecting this company. History is kept."
            on={removeOn}
            onToggle={() => setRemoveOn((v) => !v)}
          />
          {removeOn && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingLeft: 2 }}>
              <label className="radio" style={{ alignItems: "flex-start", fontSize: 15, display: "inline-flex", gap: 8 }}>
                <input type="radio" name="rm" checked={removeKind === "remove"} onChange={() => setRemoveKind("remove")} />
                <span>
                  <strong>Remove from outreach.</strong> A manager can restore it.
                </span>
              </label>
              <label className="radio" style={{ alignItems: "flex-start", fontSize: 15, display: "inline-flex", gap: 8 }}>
                <input type="radio" name="rm" checked={removeKind === "dnc"} onChange={() => setRemoveKind("dnc")} />
                <span>
                  <strong>Do not contact.</strong> Permanent. Imports can&rsquo;t reactivate it.
                </span>
              </label>
            </div>
          )}
        </div>
      )}

      {state?.error && (
        <p style={{ color: "var(--accent-700)", fontSize: 14, margin: 0 }}>{state.error}</p>
      )}

      {isManager ? (
        <button
          type="submit"
          disabled={pending || !outcome}
          className="btn btn-primary"
          style={{ alignSelf: "flex-start", minHeight: 48, padding: "0 22px", fontSize: 16 }}
        >
          <i className="ph-duotone ph-floppy-disk" />
          <span>{pending ? "Saving…" : outcome ? "Log outcome" : "Pick an outcome"}</span>
        </button>
      ) : (
      <>
      {/* Persistent action bar — pinned to the bottom of the mobile column so
          it stays put regardless of the Decision-Maker / Quote sections that
          follow this form in the page. */}
      <div
        style={{
          position: "fixed",
          bottom: 0,
          left: "50%",
          transform: "translateX(-50%)",
          width: "100%",
          maxWidth: 480,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "10px 16px calc(10px + env(safe-area-inset-bottom))",
          background: "var(--accent-500)",
          boxShadow: "0 -1px 0 color-mix(in srgb, var(--text) 12%, transparent)",
        }}
      >
        <button
          type="button"
          onClick={() => {
            markSkipped(companyId);
            // Full navigation so the queue re-reads the device-local skip state
            // on a fresh mount (a soft push would serve the cached queue).
            window.location.assign("/rep");
          }}
          className="btn"
          style={{ minHeight: 48, padding: "0 14px", color: "var(--bg)", fontWeight: 400, opacity: 0.85, background: "transparent", border: "none", cursor: "pointer" }}
        >
          Skip
        </button>
        <span style={{ flex: 1, textAlign: "center", fontSize: 12, color: "var(--bg)", opacity: 0.85 }}>
          {outcome ? "Saves and moves on" : "Pick an outcome"}
        </span>
        <button
          type="submit"
          disabled={pending || !outcome}
          className="btn"
          style={{
            minHeight: 48,
            padding: "0 22px",
            background: "var(--bg)",
            color: "var(--accent-800)",
            fontSize: 16,
            opacity: pending || !outcome ? 0.6 : 1,
          }}
        >
          <span>{pending ? "Saving…" : "Save & next"}</span>
          <i className="ph-duotone ph-arrow-right" />
        </button>
      </div>
      </>
      )}
    </form>
  );
}

function Toggle({
  label,
  sub,
  on,
  onToggle,
}: {
  label: string;
  sub: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      onClick={onToggle}
      role="switch"
      aria-checked={on}
      style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 14, minHeight: 56 }}
    >
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>{label}</span>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{sub}</span>
      </div>
      <div
        style={{
          flex: "none",
          width: 50,
          height: 30,
          borderRadius: 15,
          background: on ? "var(--accent-500)" : "var(--neutral-300)",
          position: "relative",
          transition: "background .2s",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: 3,
            left: on ? 23 : 3,
            width: 24,
            height: 24,
            borderRadius: "50%",
            background: "#fff",
            boxShadow: "var(--shadow-sm)",
            transition: "left .2s",
          }}
        />
      </div>
    </div>
  );
}
