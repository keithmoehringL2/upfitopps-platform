// Social and directory pages are never a company's website. Same list and rule as
// company_website in prep-worker/worker/cleanup.py; keep the two in step.
const NON_BUSINESS_DOMAINS = [
  "facebook.com", "fb.com", "m.facebook.com", "instagram.com", "twitter.com", "x.com",
  "linkedin.com", "yelp.com", "yellowpages.com", "yp.com", "google.com", "maps.google.com",
  "goo.gl", "bbb.org", "angi.com", "angieslist.com", "thumbtack.com", "nextdoor.com",
  "foursquare.com", "mapquest.com", "youtube.com", "youtu.be", "tiktok.com", "pinterest.com",
  "indeed.com", "glassdoor.com", "manta.com", "chamberofcommerce.com", "superpages.com", "citysearch.com",
  "houzz.com", "homeadvisor.com", "wixsite.com", "squarespace.com",
];

// Site builders give a business its own page on a shared host: still its website.
const BUILDER_HOSTS = ["wixsite.com", "squarespace.com", "sites.google.com"];

/** The URL when it can be a company's website, "" when it is a social or
 * directory page (Facebook, YouTube, Yelp...). */
export function companyWebsite(url: string | null | undefined): string {
  const s = (url ?? "").trim();
  const host = s.toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/, 1)[0];
  const on = (d: string) => host === d || host.endsWith("." + d);
  if (BUILDER_HOSTS.some(on)) return s;
  return NON_BUSINESS_DOMAINS.some(on) ? "" : s;
}
