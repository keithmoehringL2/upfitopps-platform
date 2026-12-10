import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { AdminShell } from "../../admin-shell";
import { DataPrepArea, ToolScaffold } from "../data-prep-area";

export default async function ClientDataProcessorPage() {
  await requireAdmin();
  const me = await getCurrentUser();
  return (
    <AdminShell active="data-prep" userName={me?.name ?? me?.email}>
      <DataPrepArea active="client">
        <ToolScaffold sectionKey="client" />
      </DataPrepArea>
    </AdminShell>
  );
}
