import Link from "next/link";
import { requireRep } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { brandRampVars } from "@/lib/brand/ramp";
import { AddContactForm } from "./add-contact-form";

// Standalone "Add contact": the rep enters the contact, and the company is
// resolved from the email domain (then a fuzzy name match, then create-new).
// The contact always lands on a company — the no-orphan rule holds even though
// the entry point isn't a company page.
export default async function AddContactPage() {
  const ctx = await requireRep();
  const distributor = await data.getDistributorById(ctx.distributorId!);

  return (
    <div
      style={{
        ...brandRampVars(distributor?.primaryColor, distributor?.secondaryColor),
        minHeight: "100dvh",
        maxWidth: 480,
        margin: "0 auto",
        background: "var(--bg)",
        fontFamily: "var(--font-serif)",
        color: "var(--text)",
      }}
    >
      <header
        style={{
          padding: "max(16px, env(safe-area-inset-top)) 20px 8px",
          boxShadow: "0 1px 0 var(--divider)",
          position: "sticky",
          top: 0,
          background: "var(--bg)",
          zIndex: 2,
        }}
      >
        <Link href="/rep/companies" className="btn btn-ghost" style={{ paddingLeft: 0, minHeight: 44, fontSize: 15 }}>
          <i className="ph-duotone ph-caret-left" />
          <span>Companies</span>
        </Link>
      </header>

      <div style={{ padding: "16px 20px 48px" }}>
        <h2 style={{ margin: "0 0 16px", fontSize: 25, fontWeight: 600 }}>Add a contact</h2>
        <AddContactForm />
      </div>
    </div>
  );
}
