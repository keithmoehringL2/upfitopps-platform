import Link from "next/link";
import { LoginForm } from "./login-form";
import { BrandMark } from "@/app/brand-mark";
import { ForgotPasswordLink } from "@/app/forgot-password/forgot-password-form";

// Distributor sign-in for managers and sales reps (apex or a distributor
// subdomain). Manufacturers and L2 admins use their own portals.
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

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
        <Link
          href="/"
          style={{ display: "inline-block", textDecoration: "none" }}
        >
          <BrandMark height={30} />
        </Link>
        <h1 style={{ fontSize: 34, fontWeight: 600, margin: "24px 0 20px" }}>Sign in</h1>

        {error === "link" && (
          <p
            style={{
              fontSize: 14,
              color: "var(--accent-700)",
              background: "var(--neutral-100)",
              border: "1px solid var(--divider)",
              borderRadius: "var(--radius-lg)",
              padding: "10px 12px",
              margin: 0,
            }}
          >
            That sign-in link was invalid or expired. Sign in with your password instead.
          </p>
        )}

        <LoginForm />
        <ForgotPasswordLink />
      </div>
    </main>
  );
}
