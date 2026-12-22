"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestPasswordReset } from "@/lib/auth/actions";
import type { ResetArea } from "@/lib/auth/password-reset";

const inputStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  marginTop: 6,
  padding: "11px 12px",
  fontSize: 15,
  fontFamily: "inherit",
  border: "1px solid var(--neutral-300)",
  borderRadius: "var(--radius-lg)",
  background: "#fff",
};

export function ForgotPasswordForm({ area }: { area: ResetArea }) {
  const [state, action, pending] = useActionState(requestPasswordReset, undefined);

  if (state?.sent) {
    return (
      <div role="status" style={{ marginTop: 16, fontSize: 15, lineHeight: 1.5 }}>
        <p style={{ margin: 0 }}>
          If that email has an account, a reset link is on its way. It expires in 1 hour.
        </p>
        <p style={{ margin: "12px 0 0", color: "var(--neutral-700)" }}>
          Nothing after a few minutes? Check your spam folder.
        </p>
      </div>
    );
  }

  return (
    <form action={action} style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 24 }}>
      <input type="hidden" name="area" value={area} />
      <label style={{ fontSize: 13, fontWeight: 600 }}>
        Email
        <input type="email" name="email" autoComplete="username" required style={inputStyle} />
      </label>

      {state?.error && (
        <p role="alert" style={{ color: "var(--accent-700)", fontSize: 14, margin: 0 }}>{state.error}</p>
      )}

      <button
        type="submit"
        disabled={pending}
        style={{
          marginTop: 8,
          padding: "13px 16px",
          fontSize: 16,
          fontWeight: 600,
          fontFamily: "inherit",
          color: "#fff",
          background: "var(--accent-500)",
          border: "none",
          borderRadius: "var(--radius-lg)",
          cursor: pending ? "wait" : "pointer",
          opacity: pending ? 0.6 : 1,
        }}
      >
        {pending ? "Sending…" : "Email me a reset link"}
      </button>
    </form>
  );
}

/** The "Forgot password?" link under each sign-in form. */
export function ForgotPasswordLink() {
  return (
    <p style={{ margin: "18px 0 0", fontSize: 14 }}>
      <Link href="/forgot-password" style={{ color: "var(--accent-700)" }}>Forgot password?</Link>
    </p>
  );
}
