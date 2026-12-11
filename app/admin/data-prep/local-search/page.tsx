import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { AdminShell } from "../../admin-shell";
import { DataPrepArea } from "../data-prep-area";
import { LocalSearchProcessor } from "./local-search-processor";

export default async function LocalSearchProcessorPage() {
  const ctx = await requireAdmin();
  const [dists, me] = await Promise.all([data.listDistributorsOverview(ctx), getCurrentUser()]);
  const distributors = dists.map((d) => ({ id: d.id, name: d.name }));
  return (
    <AdminShell active="data-prep" userName={me?.name ?? me?.email}>
      <DataPrepArea active="local-search">
        <LocalSearchProcessor distributors={distributors} />
      </DataPrepArea>
    </AdminShell>
  );
}
