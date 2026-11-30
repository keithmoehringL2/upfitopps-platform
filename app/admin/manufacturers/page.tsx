import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { AdminShell } from "../admin-shell";
import { ManufacturersList, type ManufacturerRow } from "./manager";

// L2 Admin — the Manufacturers list. Each row opens that manufacturer's page,
// where its portal users and program assignments are managed.
export default async function AdminManufacturersPage() {
  const ctx = await requireAdmin();
  const [mfrs, me] = await Promise.all([data.getManufacturersDetail(ctx), getCurrentUser()]);

  const rows: ManufacturerRow[] = mfrs.map((m) => ({
    id: m.id,
    name: m.name,
    status: m.status,
    userCount: m.users.length,
    programs: m.programs.map((p) => p.name),
    distributorCount: new Set(m.assignments.map((a) => a.distributorId)).size,
  }));

  return (
    <AdminShell active="manufacturers" userName={me?.name ?? me?.email}>
      <ManufacturersList rows={rows} />
    </AdminShell>
  );
}
