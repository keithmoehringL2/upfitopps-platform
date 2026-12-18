import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { AdminShell } from "../admin-shell";
import { UsersList } from "./users-list";

// L2 Admin — All users: every platform user across distributors, manufacturers
// and L2, read-only. Edits happen on each account's Users tab (linked per row).
export default async function AdminUsersPage() {
  const ctx = await requireAdmin();
  const [users, me] = await Promise.all([data.listAllUsers(ctx), getCurrentUser()]);

  return (
    <AdminShell active="users" userName={me?.name ?? me?.email}>
      <UsersList rows={users} />
    </AdminShell>
  );
}
