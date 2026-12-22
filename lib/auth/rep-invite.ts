import { createPasswordSetupToken } from "@/lib/auth/password-setup";
import { fromAddress, sendEmail } from "@/lib/email/client";
import { tenantBaseUrl } from "@/lib/tenancy/resolve";

// Welcome email for a newly added sales rep: a set-password link on the rep's
// own distributor subdomain (so the session cookie set on submit applies where
// the rep app runs). Setting the password confirms the account.

export interface RepInvite {
  userId: string;
  email: string;
  name?: string | null;
}

export interface InviteResult {
  email: string;
  sent: boolean; // false = the email failed (or no provider in dev); the admin can still copy the link
  link: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Mint a setup link for each new rep and email it. Best-effort per rep. */
export async function sendRepInvites(
  reps: RepInvite[],
  distributor: { name: string; slug: string },
): Promise<InviteResult[]> {
  const out: InviteResult[] = [];
  for (const r of reps) {
    const token = await createPasswordSetupToken(r.userId);
    const link = `${tenantBaseUrl(distributor.slug)}/set-password?token=${token}`;
    const dist = escapeHtml(distributor.name);
    const hello = r.name?.trim() ? `Hi ${escapeHtml(r.name.trim().split(/\s+/)[0])},` : "Hi,";
    const res = await sendEmail({
      to: r.email,
      from: fromAddress(distributor.name),
      subject: `Set up your ${distributor.name} sales account on UpfitOutreach`,
      html: `<p>${hello}</p>
<p>You've been added as a sales rep for ${dist} on UpfitOutreach, where you'll get your daily prospect list and log your calls.</p>
<p>Confirm your account and set your password to sign in:</p>
<p><a href="${link}">Set your password</a></p>
<p>This link expires in 24 hours. If it runs out, choose "Forgot password?" on the sign-in page to get a new one.</p>`,
    });
    out.push({ email: r.email, sent: res.ok && !res.skipped, link });
  }
  return out;
}
