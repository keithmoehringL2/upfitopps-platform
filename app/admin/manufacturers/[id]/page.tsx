import { notFound } from "next/navigation";
import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { AdminShell } from "../../admin-shell";
import { ManufacturerAccount } from "./account";

// L2 Admin — one manufacturer: its portal users and program assignments.
export default async function AdminManufacturerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireAdmin();
  const [m, me] = await Promise.all([data.getManufacturerDetail(ctx, id), getCurrentUser()]);
  if (!m) notFound();

  return (
    <AdminShell active="manufacturers" userName={me?.name ?? me?.email}>
      <ManufacturerAccount manufacturer={m} />
    </AdminShell>
  );
}
