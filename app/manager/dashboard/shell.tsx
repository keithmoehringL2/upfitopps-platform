import { getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import type { AuthContext } from "@/lib/auth/context";
import { ManagerShell } from "../manager-shell";

/** ManagerShell with the distributor brand + user loaded, for module pages. */
export async function DashboardShell({ ctx, children }: { ctx: AuthContext; children: React.ReactNode }) {
  const [distributor, user] = await Promise.all([data.getDistributorById(ctx.distributorId!), getCurrentUser()]);
  return (
    <ManagerShell
      brandName={distributor?.name ?? "Distributor"}
      primaryColor={distributor?.primaryColor}
      secondaryColor={distributor?.secondaryColor}
      logoUrl={distributor?.logoUrl}
      userEmail={user?.email}
      active="overview"
    >
      {children}
    </ManagerShell>
  );
}
