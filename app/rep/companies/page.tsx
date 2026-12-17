import Link from "next/link";
import { requireRep } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { brandRampVars } from "@/lib/brand/ramp";
import { ContactsTable } from "./contacts-table";

// Rep "Companies": every company in the rep's distributor, whoever owns it,
// filtered to the rep's own by default (Owner: Mine / All / Unassigned / a rep).
// People are found by opening a company and reading its contacts — this is the
// company-centric model, so there is no standalone contacts list. Companies the
// rep doesn't own open read-only.
export default async function RepCompaniesPage() {
  const ctx = await requireRep();
  const [companies, distributor, reps] = await Promise.all([
    data.listCompanyDirectoryForRep(ctx),
    data.getDistributorById(ctx.distributorId!),
    data.listTeamReps(ctx),
  ]);

  const rows = companies.map((c) => ({
    id: c.id,
    name: c.name,
    city: c.city,
    zip: c.zip,
    industryPrimary: c.industryPrimary,
    priorityScore: c.priorityScore,
    lifecycleState: c.lifecycleState,
    suppressed: c.suppressed,
    ownerUserId: c.ownerUserId,
    ownerLabel: c.ownerUserId ? c.ownerName?.trim() || c.ownerEmail : null,
  }));
  const repOptions = reps.map((r) => ({ id: r.id, label: r.name?.trim() || r.email }));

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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Link href="/rep" className="btn btn-ghost" style={{ paddingLeft: 0, minHeight: 44, fontSize: 15 }}>
            <i className="ph-duotone ph-caret-left" />
            <span>Queue</span>
          </Link>
          <Link href="/rep/add-company" className="btn btn-secondary" style={{ minHeight: 40 }}>
            <i className="ph-duotone ph-plus" />
            <span>Add company</span>
          </Link>
        </div>
      </header>

      <div style={{ padding: "16px 20px 48px" }}>
        <ContactsTable companies={rows} meId={ctx.userId} reps={repOptions} />
      </div>
    </div>
  );
}
