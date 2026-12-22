import Link from "next/link";
import { BrandMark } from "@/app/brand-mark";
import type { ResetArea } from "@/lib/auth/password-reset";
import { ForgotPasswordForm } from "./forgot-password-form";

// Shared by the distributor, manufacturer portal and L2 admin sites. `area`
// limits the reset to accounts that sign in on that site.
export function ForgotPasswordScreen({ area }: { area: ResetArea }) {
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <div style={{ width: "100%", maxWidth: 380 }}>
        <BrandMark height={30} />
        <h1 style={{ fontSize: 34, fontWeight: 600, margin: "24px 0 4px" }}>Reset your password</h1>
        <ForgotPasswordForm area={area} />
        <p style={{ margin: "18px 0 0", fontSize: 14 }}>
          <Link href="/login" style={{ color: "var(--accent-700)" }}>Back to sign in</Link>
        </p>
      </div>
    </main>
  );
}
