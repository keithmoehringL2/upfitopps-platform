import { PortalLoginForm } from "./login-form";
import { BrandMark } from "@/app/brand-mark";
import { ForgotPasswordLink } from "@/app/forgot-password/forgot-password-form";

// Manufacturer portal sign-in. Served on the reserved `portal` subdomain (proxy
// rewrites portal.<root>/login → /portal/login).
export default function PortalLoginPage() {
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
      <div style={{ width: "100%", maxWidth: 420 }}>
        <BrandMark height={30} />
        <h1 style={{ fontSize: 34, fontWeight: 600, margin: "24px 0 4px" }}>Manufacturer sign-in</h1>
        <p style={{ fontSize: 14, color: "var(--neutral-600)", marginTop: 0 }}>
          Program reporting for manufacturer partners.
        </p>

        <PortalLoginForm />
        <ForgotPasswordLink />
      </div>
    </main>
  );
}
