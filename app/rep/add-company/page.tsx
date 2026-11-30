import Link from "next/link";
import { requireRep } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { brandRampVars } from "@/lib/brand/ramp";
import { AddCompanyForm } from "./add-company-form";

// Rep "Add company": enter the company (plus optional details), check it
// against existing companies so nothing is duplicated, then open or create it
// for the chosen owner. Contacts are added on the company record afterwards.
export default async function AddCompanyPage() {
  const ctx = await requireRep();
  const [distributor, reps] = await Promise.all([
    data.getDistributorById(ctx.distributorId!),
    data.listTeamReps(ctx),
  ]);

  return (
    <div
      style={{
        ...brandRampVars(distributor?.primaryColor, distributor?.secondaryColor),
        minHeight: "100dvh",
        maxWidth: 480,
        margin: "0 auto",
        background: "var(--bg)",
        fontFamily: "var(--font-serif)",
        color: "var(--text)",
      }}
    >
      <header
        style={{
          padding: "max(16px, env(safe-area-inset-top)) 20px 8px",
          boxShadow: "0 1px 0 var(--divider)",
          position: "sticky",
          top: 0,
          background: "var(--bg)",
          zIndex: 2,
        }}
      >
        <Link href="/rep/companies" className="btn btn-ghost" style={{ paddingLeft: 0, minHeight: 44, fontSize: 15 }}>
          <i className="ph-duotone ph-caret-left" />
          <span>Companies</span>
        </Link>
      </header>

      <div style={{ padding: "16px 20px 48px" }}>
        <h2 style={{ margin: "0 0 4px", fontSize: 25, fontWeight: 600 }}>Add a company</h2>
        <p style={{ margin: "0 0 16px", fontSize: 14, color: "var(--neutral-700)" }}>
          We’ll check it against existing companies first. You can add its contacts once it’s open.
        </p>
        <AddCompanyForm me={ctx.userId} reps={reps} />
      </div>
    </div>
  );
}
