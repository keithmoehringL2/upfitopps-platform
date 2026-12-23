// Nobody can visit a PO box, so one is never part of an address. Same rule as
// strip_po_box in prep-worker/worker/cleanup.py; keep the two in step.

// A bare "Box 12" counts only at the start of the line ("RR 2 Box 45" is a real
// place; so is "Box Elder Rd").
const PO_BOX =
  /(?:\b(?:p\.?\s*o\.?\s*(?:box|drawer)|post\s+office\s+(?:box|drawer)|postal\s+box)\b|\b(?:p\.?\s*o\.?\s*b|pob)\b(?=\.?\s*#?\s*\d)|^\s*box\b(?=\s*#?\s*\d))\.?\s*(?:(?:no\.?|number|#)\s*)?(?:[a-z]{0,2}-?\d[\w-]*|[a-z]\b(?!\.))?/i;

/** The street line without any PO box: "89 Curtis Dr PO Box 50" → "89 Curtis Dr",
 * and "" when the box was all there was. */
export function stripPoBox(street: string | null | undefined): string {
  const s = (street ?? "").replace(/\s+/g, " ").trim();
  const m = PO_BOX.exec(s);
  if (!m) return s;
  const before = s.slice(0, m.index).replace(/^[ ,;:/&|(-]+|[ ,;:/&|(-]+$/g, "");
  const rest = s.slice(m.index + m[0].length).replace(/^[ ,;:/&|)-]+|[ ,;:/&|)-]+$/g, "");
  // Text after the box is a street only when it starts with a house number.
  const after = /^\d/.test(rest) ? stripPoBox(rest) : "";
  return [before, after].filter(Boolean).join(", ");
}
