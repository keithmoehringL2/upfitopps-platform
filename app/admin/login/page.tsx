import { AdminLoginForm } from "./login-form";
import { BrandMark } from "@/app/brand-mark";
import { ForgotPasswordLink } from "@/app/forgot-password/forgot-password-form";

// L2 Admin sign-in. Served on the reserved `admin` subdomain (proxy rewrites
// admin.<root>/login → /admin/login). The platform-red accent is the default,
// so no brand ramp is applied here.
export default function AdminLoginPage() {
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        fontFamily: "var(--font-serif)",
      }}
    >
      <div style={{ width: "100%", maxWidth: 380 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <BrandMark height={30} />
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>L2 Admin</span>
        </div>
        <h1 style={{ fontSize: 34, fontWeight: 600, margin: "24px 0 4px" }}>Sign in</h1>
        <p style={{ fontSize: 14, color: "var(--neutral-600)", marginTop: 0 }}>
          L2 Digital administrators only.
        </p>

        <AdminLoginForm />
        <ForgotPasswordLink />
      </div>
    </main>
  );
}
