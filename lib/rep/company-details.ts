// The company fields a rep or manager can edit from the company record. A plain
// (non-client) module so server pages can pick them from a full company row
// before handing them to the client-side CompanyDetailsEditor.

import type { AddressType } from "@/lib/address-type";

/** Just the editable detail fields, picked from a full company row (so the
 *  client component isn't handed the whole record). */
export function pickCompanyDetails(c: CompanyDetailsRow): CompanyDetailsRow {
  return {
    phone: c.phone, email: c.email, website: c.website, address: c.address, city: c.city, state: c.state, zip: c.zip,
    addressType: c.addressType,
    industryPrimary: c.industryPrimary, totalVehicles: c.totalVehicles, truckCount: c.truckCount, vanCount: c.vanCount,
  };
}

export interface CompanyDetailsRow {
  phone: string | null;
  email: string | null;
  website: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  addressType: AddressType | null;
  industryPrimary: string | null;
  totalVehicles: number | null;
  truckCount: number | null;
  vanCount: number | null;
}

