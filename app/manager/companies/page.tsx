import { requireRole, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { ManagerShell } from "../manager-shell";
import { CompaniesTable } from "../companies-table";

// Manager Companies view: the full roster for the distributor, with multi-select
// assignment to reps. Reading is through the tenant-scoped gateway.
export default async function ManagerCompaniesPage({
  searchParams,
}: {
  searchParams: Promise<{ owner?: string; industry?: string; priority?: string; source?: string; view?: string }>;
}) {
  // Filters arrive from rep links and Prospects-report links (see
  // lib/manager/report-views.ts); the table applies them on first render.
  const initial = await searchParams;
  const ctx = await requireRole("manager");
  const [companies, facts, reps, distributor, user] = await Promise.all([
    data.listCompanies(ctx),
    data.listCompanyReportFacts(ctx),
    data.listReps(ctx),
    data.getDistributorById(ctx.distributorId!),
    getCurrentUser(),
  ]);

  const factsById = new Map(facts.map((f) => [f.id, f]));
  const rows = companies.map((c) => {
    const f = factsById.get(c.id);
    return {
    id: c.id,
    name: c.name,
    city: c.city,
    zip: c.zip,
    industryPrimary: c.industryPrimary,
    priorityScore: c.priorityScore,
    ownerUserId: c.ownerUserId,
    lifecycleState: c.lifecycleState,
    suppressed: c.suppressed,
    lastTouchDate: c.lastTouchDate,
    lastOutreach: f?.lastActivityAt ? new Date(f.lastActivityAt).toISOString().slice(0, 10) : null,
    sourceProgramId: c.sourceProgramId,
    facts: {
      lifecycleState: c.lifecycleState,
      attempted: !!f?.attempted,
      contacted: !!f?.contacted,
      hasDm: !!f?.hasDm,
      hasOpp: !!f?.hasOpp,
      lastActivityAt: f?.lastActivityAt ?? null,
      convertedAt: f?.convertedAt ?? null,
      touchIntervalDays: c.touchIntervalDays,
      lastTouchDate: c.lastTouchDate,
    },
    };
  });

  return (
    <ManagerShell
      brandName={distributor?.name ?? "Distributor"}
      primaryColor={distributor?.primaryColor}
      secondaryColor={distributor?.secondaryColor}
      logoUrl={distributor?.logoUrl}
      userEmail={user?.email}
      active="companies"
    >
      <CompaniesTable
        companies={rows}
        reps={reps.map((r) => ({ id: r.id, email: r.email }))}
        initial={initial}
      />
    </ManagerShell>
  );
}
