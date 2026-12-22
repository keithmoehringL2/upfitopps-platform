import { and, count, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  distributor as distributorTable,
  emailVerificationToken as tokenTable,
  user as userTable,
} from "@/lib/db/schema";
import { fromAddress, sendEmail } from "@/lib/email/client";
import { adminBaseUrl, apexBaseUrl, portalBaseUrl, tenantBaseUrl } from "@/lib/tenancy/resolve";
import { createPasswordSetupToken } from "./password-setup";
import { escapeHtml } from "./rep-invite";

// "Forgot password" emails. Each sign-in page only resets the accounts that can
// sign in there, the same split the login actions enforce.
const AREA_ROLES = {
  app: ["manager", "rep"],
  portal: ["mfr_regional", "mfr_leadership"],
  admin: ["l2_admin"],
} as const;

export type ResetArea = keyof typeof AREA_ROLES;

export function isResetArea(v: string): v is ResetArea {
  return Object.hasOwn(AREA_ROLES, v);
}

const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
// At most this many links per account per window, so the form can't be used to
// flood someone's inbox. Links an admin mints count too.
const MAX_LINKS = 3;
const WINDOW_MS = 15 * 60 * 1000;

/**
 * Email a reset link to each active account with this address. Accounts that
 * never set a password are included, so an expired welcome link isn't a dead
 * end. Returns nothing: callers must not reveal whether an account exists.
 */
export async function sendPasswordReset(email: string, area: ResetArea): Promise<void> {
  const db = getDb();
  const users = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      role: userTable.role,
      distributorName: distributorTable.name,
      slug: distributorTable.slug,
    })
    .from(userTable)
    .leftJoin(distributorTable, eq(userTable.distributorId, distributorTable.id))
    .where(
      and(
        eq(userTable.email, email),
        eq(userTable.status, "active"),
        inArray(userTable.role, [...AREA_ROLES[area]]),
      ),
    );

  for (const u of users) {
    const [recent] = await db
      .select({ n: count() })
      .from(tokenTable)
      .where(
        and(
          eq(tokenTable.userId, u.id),
          eq(tokenTable.purpose, "password_reset"),
          gt(tokenTable.createdAt, new Date(Date.now() - WINDOW_MS)),
        ),
      );
    if (recent.n >= MAX_LINKS) continue;

    // The link must land on the host where this user's session cookie applies.
    let base: string;
    if (area === "admin") base = adminBaseUrl();
    else if (area === "portal") base = portalBaseUrl();
    else if (u.role === "manager") base = apexBaseUrl();
    else if (u.slug) base = tenantBaseUrl(u.slug);
    else continue;

    const token = await createPasswordSetupToken(u.id, RESET_TTL_MS);
    const link = `${base}/set-password?token=${token}`;
    const hello = u.name?.trim() ? `Hi ${escapeHtml(u.name.trim().split(/\s+/)[0])},` : "Hi,";
    const account = u.distributorName ? `${escapeHtml(u.distributorName)} account` : "account";
    const res = await sendEmail({
      to: u.email,
      from: fromAddress(u.distributorName ?? "L2 Digital"),
      subject: "Reset your UpfitOutreach password",
      html: `<p>${hello}</p>
<p>We got a request to reset the password for your ${account} on UpfitOutreach.</p>
<p><a href="${link}">Choose a new password</a></p>
<p>This link expires in 1 hour and works once. If you didn't ask for this, ignore this email and your password stays the same.</p>`,
    });
    if (!res.ok) console.error(`[password-reset] email failed for user ${u.id}: ${res.error}`);
  }
}
