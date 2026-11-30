"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { dismissMessageAction } from "@/lib/rep/actions";

export interface ActiveMessage {
  id: string;
  title: string | null;
  body: string;
}

// Manager → rep messages (F-3): dismissible bubbles shown at the top of the rep
// app. Collapsed shows the title; tap to expand the body; × dismisses for good.
export function MessageBubbles({ messages }: { messages: ActiveMessage[] }) {
  const router = useRouter();
  const [, start] = useTransition();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());

  const visible = messages.filter((m) => !hidden.has(m.id));
  if (visible.length === 0) return null;

  const toggle = (id: string) =>
    setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const dismiss = (id: string) => {
    setHidden((s) => new Set(s).add(id));
    start(async () => { await dismissMessageAction(id); router.refresh(); });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {visible.map((m) => {
        const isOpen = open.has(m.id);
        return (
          <div key={m.id} style={{ background: "var(--accent-100)", borderRadius: "var(--radius-md)", overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 12px 12px 14px" }}>
              <button
                type="button"
                onClick={() => toggle(m.id)}
                style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 10, background: "transparent", border: "none", cursor: "pointer", font: "inherit", color: "var(--text)", textAlign: "left", padding: 0 }}
              >
                <i className="ph-duotone ph-megaphone-simple" style={{ fontSize: 22, color: "var(--accent-700)", flex: "none" }} />
                <span style={{ fontSize: 15, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: isOpen ? "normal" : "nowrap" }}>
                  {m.title || "Message from your manager"}
                </span>
                <i className={`ph-duotone ${isOpen ? "ph-caret-up" : "ph-caret-down"}`} style={{ fontSize: 16, color: "var(--neutral-700)", marginLeft: "auto", flex: "none" }} />
              </button>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => dismiss(m.id)}
                style={{ flex: "none", width: 32, height: 32, borderRadius: "50%", border: "none", background: "transparent", cursor: "pointer", color: "var(--neutral-700)", display: "grid", placeItems: "center" }}
              >
                <i className="ph-duotone ph-x" style={{ fontSize: 18 }} />
              </button>
            </div>
            {isOpen && (
              <div style={{ padding: "0 16px 14px 46px", fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{m.body}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
