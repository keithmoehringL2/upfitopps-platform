# Plan — Business Card Scanner (rep app)

**Status:** plan only, not built · **Drafted:** 2026-12-20

A rep meets someone and gets a business card. They tap **Scan** in the bottom
toolbar, take a photo, check what the AI read, mark the company **Customer** or
**Prospect**, and save. That creates the company and its contact, or adds the
contact to a company that's already in the system.

---

## 1. The rep's flow

1. **Tap Scan** on the floating bottom nav on rep home. It sits next to ZIP,
   Companies and Leaders (`app/rep/rep-home.tsx`, the `<nav>` around line 185).
   Icon: `ph-identification-card`.
2. **Take the photo.** Tapping Scan opens the phone camera right away. This uses
   `<input type="file" accept="image/*" capture="environment">`, so we don't need
   a native app or a camera library, and it works in iOS Safari and Android
   Chrome. Picking from the photo library is the fallback, for cards
   photographed earlier.
3. **"Reading card…"** takes about 2–4 seconds, with a spinner and the photo
   shown as a thumbnail.
4. **Review screen.** It opens in the same panel, with every field filled in and
   editable:
   - **Company:** name, website, main phone, general email, street, city, state, ZIP
   - **Contact:** first and last name, title, phone (mobile and office), email
   - **Customer / Prospect:** two tap-to-select buttons side by side (not a
     dropdown). Required every time, with nothing preselected. Save stays
     disabled until one is tapped.
   - **Owner:** "Me" by default. Other reps on the team can be picked, the same
     way `add-company-form.tsx` works today.
   - **Where we met:** an optional note, e.g. "Work Truck Show booth".
   - Fields the AI wasn't sure about get a subtle highlight, so the rep knows
     what to check.
   - A **Retake** button.
5. **Duplicate check before saving.** This reuses `findCompanyMatches`. The
   email domain on the card is a strong match signal: `jane@acmeplumbing.com`
   gives us `acmeplumbing.com` even when the card has no website. If a match is
   found:
   - **"Add Jane to Acme Plumbing (existing)"**, the default, or
   - **"Create a new company anyway."**
   - If the contact's email already exists on that company, we say so and offer
     to update the contact instead of creating a second one.
6. **Save.** A toast says "Acme Plumbing added — Jane Smith saved as contact,"
   and the rep lands directly on the company record (`/rep/company/[id]`). No
   follow-up is set automatically. From the record the rep logs an
   interaction and sets a follow-up if one is needed, through the usual form.

## 2. AI extraction

- **Where it runs:** a new server action `scanBusinessCardAction(imageBase64)` in
  `lib/rep/actions.ts`. It checks that the user is signed in as a rep, like the
  other actions. It calls the Anthropic API from the server and never from the
  browser, so the API key never reaches the phone.
- **Model:** Claude Opus 5.5 (`claude-opus-5-5`) with low effort. Reading a card
  is a simple task, so low effort keeps it fast. If cost or speed matters more
  later, Claude Haiku 5.5 is the cheaper option, and switching is a one-line
  change. Turn on the server-side refusal fallback (`fallbacks: "default"`)
  as well.
- **Structured output:** send a JSON schema with `output_config.format`, so the
  response always parses into
  `{ company: {...}, contact: {...}, confidence: {field: "high"|"low"}, notes }`.
  No regex parsing of free text.
- **Prompt rules:**
  - Leave a field empty rather than guess.
  - Split the name into first and last.
  - Normalize phone numbers to `(555) 555-5555`.
  - Tell mobile, office and fax apart (fax is dropped).
  - Use a 2-letter state code.
  - Infer the website from the email domain only when it isn't a free-mail
    domain like gmail.com, and flag it as low confidence.
  - If the photo isn't a business card, return `not_a_card`.
- **Image prep in the browser:** before upload, shrink the photo on the phone
  with a canvas to about 1568px on the long edge, as JPEG at roughly 0.8
  quality. That's about 200–400 KB, the best size for Claude's vision, and it
  uploads fast on cell data. A full-size phone photo is 3–8 MB and would be slow
  to upload. (The 50 MB server action limit in `next.config.ts` already covers
  this either way.)
- **Cost:** about 2k input tokens and 300 output tokens per scan, roughly
  1–2¢ per card on Opus 5.5. That's negligible.
- **New dependency:** `@anthropic-ai/sdk`. New env var: `ANTHROPIC_API_KEY` in
  Vercel (production + preview) and `.env.local`.

## 3. Data / backend changes

- **Gateway:** add a new method, `createFromBusinessCard(ctx, {company, contact,
  lifecycleState, ownerUserId, existingCompanyId?, note?})` in
  `lib/db/gateway.ts`. It does the following in one transaction:
  - Creates the company, or uses `existingCompanyId`.
  - Sets `lifecycleState` to `customer` or `prospect`. Today
    `createCompanyByRep` always creates a prospect.
  - Sets `rootDomain` from the website, or else from a non-free-mail email domain.
  - Adds the contact (`contact` table). The first contact from a card defaults
    to `isDecisionMaker = false`, and the rep can flip it.
  - Saves "where we met" in the contact's `notes`.
  - Writes an audit row: `company.created_from_card` /
    `contact.created_from_card`.
- **Customers added directly:** `convertedAt` stays null, the same as customers
  brought in by import, so the "Prospects converted" report isn't inflated.
- **No schema migration is needed for v1.** Everything fits existing columns.
- **Optional v2 column:** `contact.card_image_url`. Store the card photo in
  Vercel Blob (already used for logos), so the rep can view the original card
  later.

## 4. Edge cases

| Case | Handling |
|---|---|
| Offline (rep at a trade show with bad signal) | v1: "Scanning needs a connection. Photo saved, try again when you're back online." v2: queue the photo in the existing offline outbox (`lib/rep/outbox.ts`) and process it when the connection comes back. |
| Blurry, glare or not a card | The AI returns `not_a_card` or mostly low confidence, and we show "Couldn't read that — retake?" |
| Two-sided cards | v1 is one photo. v2 adds "+ Add back side", and both images go in one request. |
| Card for a company owned by another rep | Same rule as Add Company today: show who owns it and add the contact only if this rep is allowed to. |
| Several cards from one company | Matched by domain, and each card becomes another contact on the same company. |
| Rep edits nothing and saves wrong data | Low-confidence fields are highlighted, and the company record stays fully editable afterward. |

## 5. Build phases

1. **Phase 1, core (about 1–2 days)**
   - SDK + env var
   - `scanBusinessCardAction` (extraction + schema)
   - Scan button in the toolbar
   - Capture → review panel (`app/rep/scan-card.tsx`, using `CategoryPanel`)
   - `createFromBusinessCard` gateway method
   - Duplicate handling
   - Toast + redirect
2. **Phase 2, polish:**
   - Save the card image to Blob
   - Back-of-card support
   - Offline queue
   - "Scan another" for trade-show batching (stay in the scanner after saving)
3. **Phase 3, optional:**
   - Log the scan as an in-person **Visit** interaction (ties into PUNCHLIST
     F-4, Call vs Visit)
   - A manager report of cards scanned per rep
   - Enrich the new company with industry and fleet data through the data-prep
     pipeline

## 6. Decisions (Keith, 2026-12-20)

1. **Customer/Prospect:** required every time, no default, tap-to-select
   buttons (not a dropdown).
2. **No automatic follow-up.** After saving, the rep goes straight to the new
   company record to log an interaction and set a follow-up if needed.
3. **Model:** Claude Opus 5.5 (`claude-opus-5-5`).
4. **Access:** reps only for now. The Scan button lives in the rep app, and the
   server actions reject anyone who isn't signed in as a rep.

**Still open:** whether to keep the card photo on file (Phase 2), or discard
it after extraction. This doesn't block Phase 1, where the photo isn't stored.
