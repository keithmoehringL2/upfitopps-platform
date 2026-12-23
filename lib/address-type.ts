// Residential / commercial, for a company's street address. The value comes from
// the USPS check in data prep (or a person, on the company record). Unknown is
// stored as null and shows no tag. No server-only imports: client-safe.

export const ADDRESS_TYPES = ["residential", "commercial"] as const;
export type AddressType = (typeof ADDRESS_TYPES)[number];

export const ADDRESS_TYPE_LABEL: Record<AddressType, string> = {
  residential: "Residential",
  commercial: "Commercial",
};

/** "Commercial", "residential "… → the stored value; anything else is null. */
export function parseAddressType(raw: string | null | undefined): AddressType | null {
  const v = (raw ?? "").trim().toLowerCase();
  return (ADDRESS_TYPES as readonly string[]).includes(v) ? (v as AddressType) : null;
}
