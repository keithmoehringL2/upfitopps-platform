// Business card scanner: reads a card photo with Claude and returns the company
// and contact fields for the rep to review. Server-only (holds the API key);
// called from scanBusinessCardAction in lib/rep/actions.ts.
//
// Uses structured outputs (output_config.format) so the reply is always the
// JSON shape below; we still coerce each field, since the schema guarantees
// shape, not content.

import Anthropic from "@anthropic-ai/sdk";
import { FREE_MAIL_DOMAINS } from "@/lib/db/prep-seed";
import { rootDomain } from "@/lib/util/domain";

const MODEL = "claude-opus-5-5";

export type CardCompany = {
  name: string; website: string; phone: string; email: string;
  address: string; city: string; state: string; zip: string;
};
export type CardContact = {
  firstName: string; lastName: string; title: string; phone: string; email: string;
};
export type CardScan = {
  company: CardCompany;
  contact: CardContact;
  /** Field keys ("company.website", "contact.email", …) the model was unsure of. */
  lowConfidence: string[];
};
export type CardScanResult = { ok: true; scan: CardScan } | { ok: false; error: string };

const str = { type: "string" } as const;
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_business_card", "company", "contact", "low_confidence_fields"],
  properties: {
    is_business_card: { type: "boolean" },
    company: {
      type: "object",
      additionalProperties: false,
      required: ["name", "website", "phone", "email", "address", "city", "state", "zip"],
      properties: { name: str, website: str, phone: str, email: str, address: str, city: str, state: str, zip: str },
    },
    contact: {
      type: "object",
      additionalProperties: false,
      required: ["first_name", "last_name", "title", "mobile_phone", "office_phone", "email"],
      properties: { first_name: str, last_name: str, title: str, mobile_phone: str, office_phone: str, email: str },
    },
    low_confidence_fields: { type: "array", items: str },
  },
} as const;

const SYSTEM = `You read photos of business cards for a sales CRM and return the details as JSON.

Rules:
- Copy what is printed on the card. If a field is not on the card, return an empty string. Never invent a value.
- is_business_card: false if the photo is not a business card or is too blurry to read; then leave every field empty.
- company.name: the business name, not a slogan or tagline.
- company.phone: the main or office number of the business. contact.office_phone: the person's direct or office line, if it is labeled as theirs; otherwise put the office number in company.phone only. contact.mobile_phone: a number labeled cell, mobile, or "C". Ignore fax numbers.
- Format US phone numbers as (555) 555-5555, keeping any extension as "x123".
- company.email: a general mailbox only (info@, sales@, office@). The person's own email goes in contact.email.
- company.website: as printed, without "https://". If no website is printed but the person's email is on a business domain (not gmail, yahoo, outlook, etc.), use that domain and list "company.website" in low_confidence_fields.
- company.address: street line only (include suite). city, state as a 2-letter code, zip as 5 digits (or ZIP+4 if printed).
- contact.first_name / last_name: split the person's name. Drop credentials like "PE" or "MBA" from the name.
- low_confidence_fields: list the keys you are unsure of (for example "contact.email", "company.zip") because of blur, glare, unusual layout or guessing.`;

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const FREE_MAIL = new Set(FREE_MAIL_DOMAINS);
/** True when an email is on a free / ISP domain (gmail.com, …), not the company's own. */
export function isFreeMail(email: string): boolean {
  const d = email.split("@")[1]?.trim().toLowerCase();
  return !d || FREE_MAIL.has(d);
}
/** A company website from the card, or else from a business email domain. */
export function websiteFromCard(website: string, ...emails: string[]): string {
  if (website.trim()) return website.trim();
  for (const e of emails) {
    if (e.includes("@") && !isFreeMail(e)) {
      const d = rootDomain(e.split("@")[1]);
      if (d) return d;
    }
  }
  return "";
}

export async function readBusinessCard(imageBase64: string, mediaType: "image/jpeg" | "image/png" | "image/webp"): Promise<CardScanResult> {
  if (!process.env.ANTHROPIC_API_KEY) {
    return { ok: false, error: "Card scanning isn't set up yet (missing ANTHROPIC_API_KEY)." };
  }
  const client = new Anthropic();
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
            { type: "text", text: "Read this business card." },
          ],
        },
      ],
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { ok: false, error: "The card reader is busy. Try again in a moment." };
    if (e instanceof Anthropic.APIError) {
      console.error("card scan API error", e.status, e.message);
      return { ok: false, error: "Couldn't read the card. Try again." };
    }
    console.error("card scan failed", e);
    return { ok: false, error: "Couldn't reach the card reader. Check your connection and try again." };
  }

  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
    return { ok: false, error: "Couldn't read that card. Try retaking the photo." };
  }
  const text = response.content.find((b) => b.type === "text");
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text && text.type === "text" ? text.text : "");
  } catch {
    return { ok: false, error: "Couldn't read that card. Try retaking the photo." };
  }
  if (raw.is_business_card === false) {
    return { ok: false, error: "That doesn't look like a business card, or it's too blurry. Retake it?" };
  }

  const c = (raw.company ?? {}) as Record<string, unknown>;
  const p = (raw.contact ?? {}) as Record<string, unknown>;
  const lowConfidence = Array.isArray(raw.low_confidence_fields) ? raw.low_confidence_fields.map(s).filter(Boolean) : [];
  const contactEmail = s(p.email);
  const companyEmail = s(c.email);
  const scan: CardScan = {
    company: {
      name: s(c.name),
      website: websiteFromCard(s(c.website), contactEmail, companyEmail),
      phone: s(c.phone) || s(p.office_phone),
      email: companyEmail,
      address: s(c.address), city: s(c.city), state: s(c.state).toUpperCase().slice(0, 2), zip: s(c.zip),
    },
    contact: {
      firstName: s(p.first_name), lastName: s(p.last_name), title: s(p.title),
      phone: s(p.mobile_phone) || s(p.office_phone),
      email: contactEmail,
    },
    lowConfidence: lowConfidence.map((k) => k.replace("contact.mobile_phone", "contact.phone").replace("contact.office_phone", "contact.phone")),
  };
  if (!scan.company.name && !scan.contact.firstName) {
    return { ok: false, error: "Couldn't find a name or company on that card. Retake it?" };
  }
  return { ok: true, scan };
}
