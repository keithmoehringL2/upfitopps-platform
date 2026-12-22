import { SetPasswordForm } from "./set-password-form";
import { BrandMark } from "@/app/brand-mark";

// Password setup / reset for managers (apex), reps (their distributor
// subdomain), and manufacturer users and L2 admins (their own subdomains, which
// re-export this page). Reached from the emailed setup or reset link
// (?token=...). The token is validated on submit, not here, so an invalid link
// still renders the form and shows a clear error on attempt.
export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;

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
        <BrandMark height={30} />
        <h1 style={{ fontSize: 34, fontWeight: 600, margin: "24px 0 4px" }}>Set your password</h1>
        <p style={{ fontSize: 14, color: "var(--neutral-600)", marginTop: 0 }}>
          Choose a new password for your account.
        </p>

        <SetPasswordForm token={token ?? ""} />
      </div>
    </main>
  );
}
