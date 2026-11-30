import { requireRole, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { ManagerShell } from "../manager-shell";
import { MessagesManager } from "./messages-manager";

// Manager → rep messaging (F-3): compose talking points / a campaign that the
// whole team sees as a dismissible bubble in the rep app.
export default async function ManagerMessagesPage() {
  const ctx = await requireRole("manager");
  const [{ messages, repCount }, distributor, user] = await Promise.all([
    data.listManagerMessages(ctx),
    data.getDistributorById(ctx.distributorId!),
    getCurrentUser(),
  ]);

  return (
    <ManagerShell
      brandName={distributor?.name ?? "Distributor"}
      primaryColor={distributor?.primaryColor}
      secondaryColor={distributor?.secondaryColor}
      logoUrl={distributor?.logoUrl}
      userEmail={user?.email}
      active="messages"
    >
      <MessagesManager messages={messages} repCount={repCount} />
    </ManagerShell>
  );
}
