"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

declare global {
  interface Window {
    hbspt?: { forms: { create: (opts: Record<string, unknown>) => void } };
  }
}

// Embeds a HubSpot form (v2 embed script). The script is loaded once; the form
// is created into this component's container when the script is ready.
export function HubSpotForm({ portalId, formId, region = "na1" }: { portalId: string; formId: string; region?: string }) {
  const targetId = `hs-form-${formId}`;
  const created = useRef(false);

  const create = () => {
    if (created.current || !window.hbspt) return;
    created.current = true;
    window.hbspt.forms.create({ portalId, formId, region, target: `#${targetId}` });
  };

  // If the script was already loaded (e.g. client-side navigation back here).
  useEffect(() => {
    create();
  });

  return (
    <>
      <Script src="https://js.hsforms.net/forms/embed/v2.js" strategy="afterInteractive" onLoad={create} onReady={create} />
      <div id={targetId} />
    </>
  );
}
