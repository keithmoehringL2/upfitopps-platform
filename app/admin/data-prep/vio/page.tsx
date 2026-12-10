import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { AdminShell } from "../../admin-shell";
import { DataPrepArea, ToolScaffold } from "../data-prep-area";

export default async function VioProcessorPage() {
  await requireAdmin();
  const me = await getCurrentUser();
  return (
    <AdminShell active="data-prep" userName={me?.name ?? me?.email}>
      <DataPrepArea active="vio">
        <ToolScaffold sectionKey="vio" />
      </DataPrepArea>
    </AdminShell>
  );
}
