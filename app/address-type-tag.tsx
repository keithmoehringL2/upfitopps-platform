import { ADDRESS_TYPE_LABEL, type AddressType } from "@/lib/address-type";

/** Residential / Commercial tag shown beside a company's address. Nothing when unknown. */
export function AddressTypeTag({ type }: { type: AddressType | null }) {
  if (!type) return null;
  return (
    <span className="tag tag-neutral" style={{ gap: 4 }}>
      <i className={`ph-duotone ${type === "commercial" ? "ph-buildings" : "ph-house"}`} style={{ fontSize: 13 }} />
      {ADDRESS_TYPE_LABEL[type]}
    </span>
  );
}
