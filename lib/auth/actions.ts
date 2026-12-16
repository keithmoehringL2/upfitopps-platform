"use server";

import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { user as userTable } from "@/lib/db/schema";
import { hashPassword, verifyPassword } from "./password";
import { createSession, deleteSession } from "./session";
import { consumePasswordSetupToken } from "./password-setup";

// Distributor password login: managers and sales reps both sign in here, on
// the apex or on their distributor's subdomain. (Reps can also still arrive
// signed in through the magic links in their daily emails.) Manufacturers and
// L2 admins use their own portals.
export async function login(
  _prev: { error?: string } | undefined,
  formData: FormData,
): Promise<{ error?: string } | undefined> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Enter your email and password." };
  }

  // Generic failure message — never reveal whether the account exists.
  const fail = { error: "Invalid email or password." };

  const rows = await getDb()
    .select()
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);
  const u = rows[0];

  if (!u || (u.role !== "manager" && u.role !== "rep") || !u.passwordHash || u.status !== "active") {
    return fail;
  }
  if (!(await verifyPassword(password, u.passwordHash))) {
    return fail;
  }

  await createSession(u.id);
  redirect(u.role === "rep" ? "/rep" : "/manager");
}

export async function logout(): Promise<void> {
  await deleteSession();
  redirect("/login");
}

// Admin + portal sign-in/out DON'T redirect server-side. A server-action
// redirect is rendered inside Next without going back through proxy.ts, so on
// the admin/portal subdomains it skipped the host rewrite and showed the apex
// page ("/" → marketing homepage, "/login" → manager sign-in). Instead these
// return { ok: true } and the browser does a full navigation (see
// app/hard-nav.tsx), which the subdomain routing handles.

// L2 Admin password login. Served on the reserved `admin` subdomain, so paths
// here are host-relative to admin.<root> (the proxy rewrites them to /admin*).
export async function adminLogin(
  _prev: { error?: string; ok?: true } | undefined,
  formData: FormData,
): Promise<{ error?: string; ok?: true } | undefined> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Enter your email and password." };
  }

  const fail = { error: "Invalid email or password." };

  const rows = await getDb()
    .select()
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);
  const u = rows[0];

  if (!u || u.role !== "l2_admin" || !u.passwordHash || u.status !== "active") {
    return fail;
  }
  if (!(await verifyPassword(password, u.passwordHash))) {
    return fail;
  }

  await createSession(u.id);
  return { ok: true }; // the form then loads admin.<root>/ (Distributors list)
}

export async function adminLogout(): Promise<void> {
  await deleteSession(); // the button then loads admin.<root>/login
}

// Manufacturer portal login (Flow C). Served on the reserved `portal` subdomain;
// paths are host-relative to portal.<root> (the proxy rewrites them to /portal*).
export async function portalLogin(
  _prev: { error?: string; ok?: true } | undefined,
  formData: FormData,
): Promise<{ error?: string; ok?: true } | undefined> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Enter your email and password." };
  }

  const fail = { error: "Invalid email or password." };

  const rows = await getDb().select().from(userTable).where(eq(userTable.email, email)).limit(1);
  const u = rows[0];

  if (!u || (u.role !== "mfr_regional" && u.role !== "mfr_leadership") || !u.passwordHash || u.status !== "active") {
    return fail;
  }
  if (!(await verifyPassword(password, u.passwordHash))) {
    return fail;
  }

  await createSession(u.id);
  return { ok: true }; // the form then loads portal.<root>/ (manufacturer Overview)
}

export async function portalLogout(): Promise<void> {
  await deleteSession(); // the button then loads portal.<root>/login
}

// Manager first-time password setup (and reset): consume the emailed token, set
// the password, sign them in. Served on the apex, where managers sign in.
export async function setPassword(
  _prev: { error?: string } | undefined,
  formData: FormData,
): Promise<{ error?: string } | undefined> {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  if (password.length < 8) {
    return { error: "Use at least 8 characters." };
  }
  if (password !== confirm) {
    return { error: "The passwords don't match." };
  }

  const userId = await consumePasswordSetupToken(token);
  if (!userId) {
    return { error: "This link has expired or already been used. Ask your admin for a new one." };
  }

  const [u] = await getDb()
    .update(userTable)
    .set({ passwordHash: await hashPassword(password), updatedAt: new Date() })
    .where(eq(userTable.id, userId))
    .returning({ role: userTable.role });

  await createSession(userId);
  // The set-password page is served on the user's own host (apex for managers,
  // the distributor subdomain for reps, portal.<root> for manufacturers), so
  // these land in the right app.
  redirect(u?.role === "manager" ? "/manager" : u?.role === "rep" ? "/rep" : "/");
}
