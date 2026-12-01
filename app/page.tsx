import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { HubSpotForm } from "./hubspot-form";
import s from "./home.module.css";

// Apex (upfitoutreach.com): the public marketing homepage + the front door to
// sign in. Rebuilt from the approved design handoff
// (upfitoutreach-homepage/reference/index.html) — copy is word for word.

export const metadata: Metadata = {
  title: "UpfitOutreach — Proactive sales outreach for commercial vehicle upfitters",
  description:
    "UpfitOutreach finds and prioritizes fleet prospects, puts a daily call list on every rep's phone, and gives managers visibility into proactive outreach. A managed program from L2 Digital for commercial vehicle upfitters.",
  icons: { icon: "/home/logo-mark-dark.png" },
};

// Every "Schedule a Demo" button jumps to #demo, where the HubSpot demo form lives.

const FONTS =
  "https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..900&family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap";

function Arrow() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14" />
      <path d="M13 6l6 6-6 6" />
    </svg>
  );
}

function PhoneIcon({ size = 15, stroke = 2.2 }: { size?: number; stroke?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" />
    </svg>
  );
}

// Hero spreadsheet: [row#, company, fleet, zip, make, highlighted rank?]
const SHEET: [string, string, string, string, string, string | null][] = [
  ["2", "Brennan Roofing", "6", "43016", "Ram", null],
  ["1", "Northgate HVAC Services", "22", "43215", "Ford", "hot"],
  ["4", "Tri-County Landscape", "9", "43081", "Chevrolet", null],
  ["5", "Summit Pest Control", "4", "43228", "Ford", null],
  ["2", "Hartwell Plumbing & Heating", "14", "43017", "Ram", "hot"],
  ["7", "Alder Mechanical", "11", "43204", "Ford", null],
  ["8", "Cobalt Fiber Install", "17", "43230", "Mercedes", null],
  ["3", "Ridgeline Electric Co.", "8", "43123", "Ford", "hot"],
  ["10", "Keystone Restoration", "5", "43068", "Ram", null],
  ["11", "Lakeview Septic", "3", "43147", "Chevrolet", null],
];

const QUEUE = [
  { name: "Northgate HVAC Services", meta: "22 vans · Ford Transit", cls: s.q1 },
  { name: "Hartwell Plumbing & Heating", meta: "14 vans · Ram ProMaster", cls: s.q2 },
  { name: "Ridgeline Electric Co.", meta: "8 vans · Ford E-Transit", cls: s.q3 },
];

// 26-week cadence timeline. p = prospect touch, d = parked (dashed),
// f = follow-up, c = customer check-in, "" = empty week.
const TIMELINE: { title: string; sub: string; marks: string[] }[] = [
  {
    title: "New prospects",
    sub: "Worked, parked, worked again",
    marks: ["p", "p", "", "p", ...Array(11).fill("d"), "p", "p", ...Array(9).fill("")],
  },
  {
    title: "Follow-ups",
    sub: "Timely reminders",
    marks: Array.from({ length: 26 }, (_, i) => ([2, 6, 10, 17, 21].includes(i) ? "f" : "")),
  },
  {
    title: "Existing customers",
    sub: "Recurring touch-base",
    marks: Array.from({ length: 26 }, (_, i) => ([1, 7, 13, 19, 25].includes(i) ? "c" : "")),
  },
];
const MONTHS: [string, number][] = [
  ["MONTH 1", 4], ["MONTH 2", 4], ["MONTH 3", 5], ["MONTH 4", 4], ["MONTH 5", 4], ["MONTH 6", 5],
];
const MARK_CLASS: Record<string, string> = { p: s.mProspect, d: s.mParked, f: s.mFollow, c: s.mCustomer };

export default function HomePage() {
  return (
    <div className={s.page}>
      {/* React hoists this stylesheet into <head>. */}
      <link rel="stylesheet" href={FONTS} precedence="default" />

      {/* Always-visible Login, top right, on every device. */}
      <Link href="/login" className={s.login}>
        Login
      </Link>

      {/* ============ HERO ============ */}
      <header className={s.darkField}>
        <div aria-hidden="true" className={s.mapGrid} />
        <div aria-hidden="true" className={s.ring} style={{ right: "-8%", top: "-18%", width: "62%" }} />
        <div aria-hidden="true" className={s.ring} style={{ right: "4%", top: "-4%", width: "40%", borderColor: "rgba(143,227,232,0.12)" }} />

        <nav aria-label="Main" className={`${s.container} ${s.nav}`}>
          <a href="#top" className={s.brand}>
            <Image src="/home/logo-mark-light.png" alt="" width={94} height={40} className={s.logoImg} priority />
            <span className={s.brandText}>
              <span className={s.wordmark}>
                Upfit<span className={s.wordmarkAccent}>Outreach</span>
              </span>
              <span className={s.byline}>by L2 Digital</span>
            </span>
          </a>
          <div className={s.navLinks}>
            <a href="#how">How it works</a>
            <a href="#visibility">Manager visibility</a>
            <a href="#pricing">Pricing</a>
            <a href="#demo" className={s.navCta}>Schedule a Demo</a>
          </div>
        </nav>

        <div id="top" className={`${s.container} ${s.heroBody}`}>
          <div className={s.heroText}>
            <p className={s.heroEyebrow}>
              <span aria-hidden="true" className={s.dash} />
              Proactive sales outreach for commercial vehicle upfitters
            </p>
            <h1 className={s.h1}>
              <span>More conversations.</span>
              <span>More quotes.</span>
              <span className={s.h1Accent}>Less prospect research.</span>
            </h1>
            <p className={s.heroSub}>
              We find the fleet prospects in your market and give your sales team a simple, daily system for reaching out, following up and staying in front of customers.
            </p>
            <div className={s.ctaRow}>
              <a href="#demo" className={s.btnPrimary}>
                Schedule a Demo
                <Arrow />
              </a>
              <a href="#how" className={s.btnLink}>See How It Works</a>
            </div>
          </div>

          {/* Signature visual: spreadsheet → queue */}
          <div
            role="img"
            aria-label="A VIO spreadsheet with three rows pulled out and ranked into a rep's phone queue"
            className={s.heroVisual}
          >
            <div className={s.stage}>
              <div aria-hidden="true" className={s.sheet}>
                <div className={s.sheetBar}>
                  <span className={s.sheetDot} />
                  <span className={s.sheetDot} />
                  <span className={s.sheetDot} />
                  <span style={{ marginLeft: 8 }}></span>
                </div>
                <div className={`${s.sheetRow} ${s.sheetHead}`}>
                  <span />
                  <span>COMPANY</span>
                  <span>FLEET</span>
                  <span>ZIP</span>
                  <span>MAKE</span>
                </div>
                {SHEET.map(([n, co, fleet, zip, make, hot], i) => (
                  <div key={i} className={`${s.sheetRow} ${hot ? `${s.sheetHot} ${s.hl}` : ""}`}>
                    <span>{n}</span>
                    <span>{co}</span>
                    <span>{fleet}</span>
                    <span>{zip}</span>
                    <span>{make}</span>
                  </div>
                ))}
                <div className={`${s.sheetRow} ${s.sheetMore}`}>
                  <span>12</span>
                  <span>…1,000+ more rows</span>
                  <span />
                  <span />
                  <span />
                </div>
              </div>

              <div aria-hidden="true" className={s.phone}>
                <div className={s.phoneScreen}>
                  <div className={s.phoneHead}>
                    <span className={s.phoneTitle}>Today</span>
                    <span className={s.phoneTime}>TUE · 7:02 AM</span>
                  </div>
                  <div className={s.tiles}>
                    <div className={`${s.tile} ${s.tileDark}`}>
                      <div className={s.tileNum}>4</div>
                      <div className={s.tileLabel}>Follow Ups</div>
                    </div>
                    <div className={s.tile}>
                      <div className={s.tileNum}>10</div>
                      <div className={s.tileLabel}>Prospects</div>
                    </div>
                    <div className={s.tile}>
                      <div className={s.tileNum}>3</div>
                      <div className={s.tileLabel}>Customers</div>
                    </div>
                  </div>
                  <div className={s.phoneSub}>NEXT UP</div>
                  <div className={s.queue}>
                    {QUEUE.map((q, i) => (
                      <div key={q.name} className={`${s.qItem} ${q.cls}`}>
                        <span className={s.qRank}>{i + 1}</span>
                        <div className={s.qBody}>
                          <div className={s.qName}>{q.name}</div>
                          <div className={s.qMeta}>{q.meta}</div>
                        </div>
                        <span className={s.qDial}>
                          <PhoneIcon />
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className={s.phoneSub} style={{ marginTop: 4 }}>LOG OUTCOME</div>
                  <div className={s.chips}>
                    <span className={s.chip}>No answer</span>
                    <span className={s.chip}>Voicemail</span>
                    <span className={`${s.chip} ${s.chipOn}`}>Reached DM</span>
                    <span className={s.chip}>Opportunity</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className={s.strip}>
          <ul aria-label="What's included" className={`${s.container} ${s.stripList}`}>
            <li>Researched prospects</li>
            <li aria-hidden="true" className={s.slash}>/</li>
            <li>Daily call lists</li>
            <li aria-hidden="true" className={s.slash}>/</li>
            <li>Follow-up reminders</li>
            <li aria-hidden="true" className={s.slash}>/</li>
            <li>Manager reporting</li>
          </ul>
        </div>
      </header>

      <main>
        {/* ============ THE PROBLEM ============ */}
        <section aria-labelledby="ladder-h" className={`${s.container} ${s.problem}`}>
          <div className={s.problemText}>
            <p className={s.eyebrow}>Typical sales rep priorities</p>
            <h2 id="ladder-h" className={s.h2}>Your reps don’t avoid prospecting.</h2>
            <p className={s.lead}>Your sales reps have competing priorities: quotes to prepare, customers to serve and incoming leads to handle.</p>
						<p className={s.lead}>Naturally, immediate sales opportunities take priority. Researching new prospects, tracking down contact information and figuring out who to call often get pushed to another day.</p>
            <p className={s.lead}>But, growing your market requires consistent proactive outreach.</p>
          </div>

          <ol aria-label="Where a rep's day goes, in order" className={s.ladder}>
            <li className={`${s.rung} ${s.r1}`}>
              <span className={s.rungNum}>01</span>
              <div className={s.rungText}>Quotes to prepare</div>
            </li>
            <li className={`${s.rung} ${s.r2}`}>
              <span className={s.rungNum}>02</span>
              <div className={s.rungText}>Incoming leads</div>
            </li>
            <li className={`${s.rung} ${s.r3}`}>
              <span className={s.rungNum}>03</span>
              <div className={s.rungText}>Customers to serve</div>
            </li>
            <li className={`${s.rung} ${s.r4}`}>
              <span className={s.rungNum}>04</span>
              <div className={s.rungText}>Cold prospects</div>
            </li>
          </ol>
        </section>

        <section aria-label="Our position" className={`${s.container} ${s.position}`}>
          <p className={s.statement}>
            You don’t need to change your sales team’s priorities.{" "}
            <span className={s.teal}>You need to make proactive outreach faster and easier.</span>
          </p>
        </section>

        {/* ============ EVERYTHING YOUR TEAM NEEDS ============ */}
        <section id="how" aria-labelledby="how-h" className={s.paper}>
          <div className={`${s.container} ${s.sectionPad}`}>
            <div className={`${s.twoCol} ${s.howHead}`}>
              <h2 id="how-h" className={s.h2Big}>Everything your team needs to proactively grow sales.</h2>
              <p className={s.lead} style={{ maxWidth: "30em" }}>
                We find the prospects. The platform prioritizes outreach. Managers see what’s working.<br /><br />
								All without apps to download or complicated software to learn.
              </p>
            </div>

            {/* 01 */}
            <article className={s.feature}>
              <div className={s.featureText}>
                <span aria-hidden="true" className={s.numeral}>01</span>
                <div className={s.featureCopy}>
                  <h3 className={s.h3}>We find the prospects.</h3>
                  <p>Stop spending valuable selling time researching companies and tracking down contact information.</p>
                  <p>
                    You define the market area. We deliver a researched, prioritized database of commercial fleet operators, with company details, fleet insights, contact information, and potential decision-makers.
                  </p>
                  <p className={s.tagline}>Less research. More time selling.</p>
                </div>
              </div>
              <div className={s.card} aria-label="Illustrative enriched company profile">
                <div className={s.cardHead}>
                  <span className={s.cardTitle}>Northgate HVAC Services</span>
                  <span className={s.priority}>PRIORITY A</span>
                </div>
                <dl className={s.facts}>
                  <div><dt>FLEET</dt><dd>22 vans · Transit, E-Series</dd></div>
                  <div><dt>INDUSTRY</dt><dd>HVAC contractor</dd></div>
                  <div><dt>DECISION-MAKERS</dt><dd>Fleet manager · Owner</dd></div>
                  <div><dt>CONTACT</dt><dd>Phone · web · address</dd></div>
                </dl>
                <p className={s.cardFoot}>Illustrative profile</p>
              </div>
            </article>

            {/* 02 */}
            <article className={s.feature}>
              <div className={s.featureText}>
                <span aria-hidden="true" className={s.numeral}>02</span>
                <div className={s.featureCopy}>
                  <h3 className={s.h3}>We make outreach simple.</h3>
                  <p>
                    Every morning, your sales reps receive a prioritized list of companies to call in their email. Prospects, scheduled follow-ups, and existing-customer check-ins are organized in one mobile-friendly system.
                  </p>
                  <p>
                    Your team knows who to call, has quick-access to relevant talking points, and can log the outcome in seconds.
                  </p>
                  <p className={s.tagline}>More consistent outreach. Less administrative work.</p>
                </div>
              </div>
              <div className={`${s.card} ${s.email}`} aria-label="Sample daily outreach email">
                <div className={s.emailMeta}>
                  <span>From: Your Company Outreach · 6:45 AM</span>
                  <span className={s.emailSubject}>Subject: Your 17 calls for Tuesday</span>
                </div>
                <div className={s.emailRows}>
                  <div className={s.emailRow}><span>Scheduled follow-ups</span><span className={s.emailNum}>4</span></div>
                  <div className={s.emailRow}><span>Prioritized prospects</span><span className={s.emailNum}>10</span></div>
                  <div className={s.emailRow}><span>Customer check-ins</span><span className={s.emailNum}>3</span></div>
                  <a href="#steps" className={s.emailBtn}>Open today’s list</a>
                </div>
              </div>
            </article>

            {/* 03 */}
            <article className={`${s.feature} ${s.featureLast}`}>
              <div className={s.featureText}>
                <span aria-hidden="true" className={s.numeral}>03</span>
                <div className={s.featureCopy}>
                  <h3 className={s.h3}>We make progress visible.</h3>
                  <p>
                    See who on your team is actively reaching out, how frequently they’re making contact, and which conversations are uncovering opportunities.
                  </p>
                  <p>
                    Managers get a clear view of proactive outreach activity across the team, with the ability to manage prospects, assign accounts, and monitor results.
                  </p>
                  <p className={s.tagline}>Less guesswork. More accountability.</p>
                </div>
              </div>
              <div className={s.card}>
                <div className={s.coverageHead}>
                  <span className={s.monoLabel}>PROSPECT COVERAGE · SAMPLE DATA</span>
                  <span className={s.coverageNum}>
                    382 <span className={s.coverageOf}>of 1,000 contacted</span>
                  </span>
                </div>
                <div role="img" aria-label="Dot field of 1,000 prospects, 38 percent contacted" className={s.dotField}>
                  <div className={s.dotFieldOn} />
                  <div className={s.dotMarker} />
                </div>
                <div className={s.legend}>
                  <span className={s.legendItem}>
                    <span aria-hidden="true" className={s.swatch} style={{ background: "var(--teal)" }} />
                    Reached out
                  </span>
                  <span className={s.legendItem}>
                    <span aria-hidden="true" className={s.swatch} style={{ background: "var(--line-strong)" }} />
                    Not yet contacted
                  </span>
                </div>
              </div>
            </article>
          </div>
        </section>

        {/* ============ EMAIL TO PHONE CALL ============ */}
        <section id="steps" aria-labelledby="steps-h" className={`${s.container} ${s.sectionPad}`}>
          <h2 id="steps-h" className={s.h2Steps}>From email to phone call in just a few taps.</h2>

          <ol className={s.steps}>
            <li className={s.step}>
              <span aria-hidden="true" className={s.stepDot} />
              <span className={s.stepLabel}>STEP 1</span>
              <h3 className={s.h3Step}>Open your daily email.</h3>
              <p className={s.stepCopy}>Your prioritized outreach list is ready.</p>
              <div aria-hidden="true" className={s.mini}>
                <span className={s.monoLabel} style={{ letterSpacing: 0 }}>Inbox · 6:45 AM</span>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Your 17 calls for Tuesday</span>
                <span className={s.miniBtn}>Open today’s list</span>
              </div>
            </li>
            <li className={s.step}>
              <span aria-hidden="true" className={s.stepDot} />
              <span className={s.stepLabel}>STEP 2</span>
              <h3 className={s.h3Step}>Select a company.</h3>
              <p className={s.stepCopy}>View company details, fleet information, contacts, and previous activity.</p>
              <div aria-hidden="true" className={s.mini} style={{ gap: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Hartwell Plumbing &amp; Heating</span>
                <span className={s.miniSmall}>14 vans · Ram ProMaster</span>
                <span className={s.miniSmall}>2 contacts · last call 3 weeks ago</span>
                <span className={s.miniSmall}>Note: “Expanding to a second location”</span>
              </div>
            </li>
            <li className={s.step}>
              <span aria-hidden="true" className={s.stepDot} />
              <span className={s.stepLabel}>STEP 3</span>
              <h3 className={s.h3Step}>Make the call.</h3>
              <p className={s.stepCopy}>Tap to dial directly from your phone.</p>
              <div aria-hidden="true" className={`${s.mini} ${s.miniDark}`}>
                <span className={s.bigDial}>
                  <PhoneIcon size={26} stroke={2.1} />
                </span>
                <span className={s.calling}>
                  <span className={s.callingLabel}>Calling</span>
                  <span className={s.callingWho}>Fleet manager</span>
                </span>
              </div>
            </li>
            <li className={s.step}>
              <span aria-hidden="true" className={`${s.stepDot} ${s.stepDotOrange}`} />
              <span className={s.stepLabel}>STEP 4</span>
              <h3 className={s.h3Step}>Save and move on.</h3>
              <p className={s.stepCopy}>Log the outcome, add notes, schedule a follow-up, and go to the next company.</p>
              <div aria-hidden="true" className={s.mini} style={{ gap: 10 }}>
                <div className={s.miniChips}>
                  <span className={s.miniChip}>Voicemail</span>
                  <span className={`${s.miniChip} ${s.miniChipOn}`}>Reached DM</span>
                  <span className={s.miniChip}>Opportunity</span>
                </div>
                <div className={s.miniRow}>
                  <span>Follow up: <strong>Thu</strong></span>
                  <span className={s.nextCo}>Next company →</span>
                </div>
              </div>
            </li>
          </ol>

          <div className={`${s.twoCol} ${s.noApp}`}>
            <p className={s.strikeLine}>
              <span className={s.strike}>No app to download.</span>{" "}
              <span className={s.strike}>No complicated CRM to manage.</span>
            </p>
            <p className={s.lead}>
              Your sales team focuses on conversations. <strong style={{ color: "var(--ink)" }}>UpfitOutreach keeps everything organized.</strong>
            </p>
          </div>
        </section>

        {/* ============ PROSPECT MAP (in-person visits) ============ */}
        <section id="map" aria-labelledby="map-h" className={s.paper}>
          <div className={`${s.container} ${s.sectionPad} ${s.twoCol} ${s.mapSection}`}>
            <div className={s.mapText}>
              <p className={s.eyebrow}>Prospect map</p>
              <h2 id="map-h" className={s.h2Big}>Make every sales visit count.</h2>
              <p className={s.lead}>
                Headed to a delivery, a customer site or a part of town you don’t get to often? Search the ZIP code and see every prospect in that area on a map.
              </p>
              <p className={s.lead}>
                Reps can plan a run of stops that makes sense and drop in on the best-fit fleets while they’re already nearby.
              </p>
              <ul className={s.mapPoints}>
                <li><strong>Search any ZIP.</strong> Every prospect in it, highest priority first.</li>
                <li><strong>See them on a map.</strong> Group nearby stops into one efficient trip.</li>
                <li><strong>Tap for directions.</strong> Turn-by-turn driving directions open right on the rep’s phone.</li>
              </ul>
              <p className={`${s.lead} ${s.tagline}`}>Fewer wasted miles. More face-to-face conversations.</p>
            </div>

            <div className={`${s.card} ${s.mapCard}`} aria-label="Sample prospect map for one ZIP code">
              <div className={s.cardHead}>
                <span className={s.monoLabel}>PROSPECT MAP · SAMPLE</span>
              </div>
              <div aria-hidden="true" className={s.zipBar}>
                <span className={s.zipInput}>43215</span>
                <span className={s.zipBtn}>Search</span>
              </div>
              <span aria-hidden="true" className={s.zipCount}>6 prospects in 43215</span>
              <svg aria-hidden="true" viewBox="0 0 400 240" className={s.mapSvg}>
                <rect width="400" height="240" fill="#eaf2f3" />
                <path d="M-10 182 C 80 160, 150 210, 240 186 S 360 150, 410 168" fill="none" stroke="#a9d4d8" strokeWidth="14" />
                <rect x="250" y="24" width="74" height="52" rx="4" fill="#d6ecee" />
                <g stroke="#ffffff" strokeLinecap="round">
                  <path d="M0 60 H400 M0 120 H400 M60 0 V240 M150 0 V240 M240 0 V240 M340 0 V240" strokeWidth="9" />
                  <path d="M0 30 L400 230" strokeWidth="12" />
                  <path d="M0 90 H400 M105 0 V240 M195 0 V240 M290 0 V240" strokeWidth="4" />
                </g>
                <rect x="28" y="16" width="344" height="208" rx="6" fill="none" stroke="#008e97" strokeWidth="1.5" strokeDasharray="5 5" />
                <path d="M86 196 L150 150 L240 104 L290 52" fill="none" stroke="#003a50" strokeWidth="2.5" strokeDasharray="6 5" strokeLinecap="round" />
                {[[110, 60], [330, 140], [200, 200]].map(([x, y]) => (
                  <circle key={`${x}-${y}`} cx={x} cy={y} r="6" fill="#008e97" stroke="#fff" strokeWidth="2" />
                ))}
                <circle cx="86" cy="196" r="9" fill="#003a50" opacity="0.18" />
                <circle cx="86" cy="196" r="5" fill="#003a50" stroke="#fff" strokeWidth="2" />
                {([[150, 150, "1"], [240, 104, "2"], [290, 52, "3"]] as const).map(([x, y, n]) => (
                  <g key={n}>
                    <circle cx={x} cy={y} r="13" fill="#fc4c02" stroke="#fff" strokeWidth="2.5" />
                    <text x={x} y={y + 4.5} textAnchor="middle" fontSize="13" fontWeight="700" fill="#0b1418" fontFamily="var(--font-mono)">{n}</text>
                  </g>
                ))}
              </svg>
              <ol aria-hidden="true" className={s.stops}>
                {[
                  ["Northgate HVAC Services", "22 vans · Ford Transit"],
                  ["Hartwell Plumbing & Heating", "14 vans · Ram ProMaster"],
                  ["Ridgeline Electric Co.", "8 vans · Ford E-Transit"],
                ].map(([name, meta], i) => (
                  <li key={name} className={s.stop}>
                    <span className={s.stopRank}>{i + 1}</span>
                    <span className={s.stopBody}>
                      <span className={s.stopName}>{name}</span>
                      <span className={s.stopMeta}>{meta}</span>
                    </span>
                    <span className={s.stopDir}>Directions</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* ============ STAY IN FRONT (cadence) ============ */}
        <section aria-labelledby="cad-h" className={s.ruled}>
          <div className={`${s.container} ${s.sectionPad}`}>
            <div className={`${s.twoCol} ${s.cadHead}`}>
              <h2 id="cad-h" className={s.h2Cad}>Stay in front of prospects and customers.</h2>
              <div className={s.cadCopy}>
                <p className={s.lead}>
                  Commercial vehicle needs don’t always follow a predictable schedule. A prospect may not need an upfit today, but could have a project next month. An existing customer might go six months without purchasing another vehicle.
                </p>
                <p className={s.lead}>UpfitOutreach helps your team proactively stay in front of both.</p>
              </div>
            </div>

            <div className={s.scroller}>
              <div
                role="img"
                aria-label="Six months of contact. New prospects are worked in short bursts, follow-ups land on schedule, and existing customers get a recurring check-in. When the next project arrives, your team has been in touch recently."
                className={s.timeline}
              >
                <div className={s.tMonths}>
                  <span />
                  {MONTHS.map(([m, span]) => (
                    <span key={m} style={{ gridColumn: `span ${span}` }}>{m}</span>
                  ))}
                </div>
                {TIMELINE.map((row) => (
                  <div key={row.title} className={s.tRow}>
                    <div className={s.tLabel}>
                      <span className={s.tLabelTitle}>{row.title}</span>
                      <span className={s.tLabelSub}>{row.sub}</span>
                    </div>
                    {row.marks.map((m, i) => (
                      <span key={i} className={s.cell}>
                        {m && <span className={MARK_CLASS[m]} />}
                      </span>
                    ))}
                  </div>
                ))}
                <div className={s.tFoot}>
                  <span />
                  <span className={s.tNote}>
                    <span aria-hidden="true" className={s.tNoteBar} />
                    <span><strong>Their next project lands.</strong> You called last week.</span>
                  </span>
                </div>
                <div aria-hidden="true" className={s.tMarker} />
              </div>
            </div>

            <div className={s.cadLegend}>
              <div className={s.cadLegendItem}>
                <span aria-hidden="true" className={s.lgProspect} />
                <p><strong>New prospects:</strong> Work prioritized companies and uncover new opportunities.</p>
              </div>
              <div className={s.cadLegendItem}>
                <span aria-hidden="true" className={s.lgFollow} />
                <p><strong>Follow-ups:</strong> Keep conversations moving with timely reminders.</p>
              </div>
              <div className={s.cadLegendItem}>
                <span aria-hidden="true" className={s.lgCustomer} />
                <p><strong>Existing customers:</strong> Stay connected through recurring touch-base schedules.</p>
              </div>
            </div>

            <p className={s.never}>
              Never hear, <span className={s.orange}>“I wish you called last week.”</span> again
            </p>
          </div>
        </section>

        {/* ============ MANAGER VISIBILITY ============ */}
        <section id="visibility" aria-labelledby="vis-h" className={`${s.darkField} ${s.visField} ${s.onDark}`}>
          <div className={`${s.container} ${s.sectionPad}`}>
            <div className={`${s.twoCol} ${s.visHead}`}>
              <div className={s.visTitle}>
                <p className={s.eyebrow}>For owners and managers</p>
                <h2 id="vis-h" className={s.h2Vis}>Know who’s proactively growing your business.</h2>
              </div>
              <p className={`${s.lead} ${s.visLead}`}>
								UpfitOutreach gives owners and managers visibility into who is doing the proactive outreach to prospects and customers that will build tomorrow's business.
              </p>
            </div>

            <div className={s.panels}>
              <div className={s.panelLight} aria-label="Sample chart: outreach attempts by salesperson this month">
                <div className={s.panelHead}><span>OUTREACH ATTEMPTS BY SALESPERSON</span><span>THIS MONTH · SAMPLE</span></div>
                <div className={s.bars}>
                  {[["Rep A", 100, 212], ["Rep B", 93, 198], ["Rep C", 41, 87]].map(([name, pct, val]) => (
                    <div key={name} className={s.bar}>
                      <span className={s.barName}>{name}</span>
                      <span className={s.barFill} style={{ width: `${pct}%` }} />
                      <span className={s.barVal}>{val}</span>
                    </div>
                  ))}
                </div>
                <p className={s.panelFoot}>Outreach consistency, prospect coverage and lead assignments sit alongside.</p>
              </div>

              <div className={s.panelDark} aria-label="Sample funnel: from outreach to opportunity">
                <div className={s.panelHead}><span>FROM OUTREACH TO OPPORTUNITY</span><span>SAMPLE</span></div>
                <div className={s.funnel}>
                  {(
                    [
                      ["Outreach attempts", 497, "100%", "#3c7f8f", ""],
                      ["Decision-makers identified", 164, "33%", "#3c9aa4", ""],
                      ["Decision-makers reached", 119, "24%", "#008e97", ""],
                      ["New opportunities uncovered", 21, "5%", "#8fe3e8", "8px"],
                      ["Companies receiving quotes", 12, "2.4%", "#fc4c02", "6px"],
                    ] as const
                  ).map(([label, n, w, color, min], i) => (
                    <div key={label} className={s.fStep}>
                      <div className={s.fLine}>
                        <span>{label}</span>
                        <strong className={i === 4 ? s.fQuoted : undefined}>{n}</strong>
                      </div>
                      <span className={s.fBar} style={{ width: w, background: color, minWidth: min || undefined }} />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className={`${s.twoCol} ${s.visClose}`}>
              <p className={s.visCloseCopy}>
                See what’s happening across your team, manage lead assignments, and reinforce the activities that create future opportunities.
              </p>
              <p className={s.visCloseLine}>
                Track proactive growth — <span className={s.orange}>not just incoming business.</span>
              </p>
            </div>
          </div>
        </section>

        {/* ============ PRICING ============ */}
        <section id="pricing" aria-labelledby="price-h" className={`${s.container} ${s.sectionPad}`}>
          <h2 id="price-h" className={s.h2Price}>Not another tool no one will use. We do the heavy lifting. Your team makes the calls.</h2>

          <div className={s.plans}>
            <div className={`${s.plan} ${s.planOutline}`}>
              <p className={s.planLabel}>ONE-TIME ONBOARDING</p>
              <p className={s.price}>$5,000</p>
              <p className={s.planLead}>We prepare the prospects, configure your system, and get your team ready.</p>
              <ul className={s.planList}>
                <li>
                  <strong>1,000+ targeted fleet prospects</strong>
                  <br />
                  <span className={s.planItemSub}>A typical target based on available market data and geographic coverage.</span>
                </li>
                <li>
                  <strong>Researched and prioritized company profiles</strong>
                  <br />
                  <span className={s.planItemSub}>Fleet insights, industry, contact details, and potential decision-makers.</span>
                </li>
                <li>
                  <strong>Your fully configured sales outreach platform</strong>
                  <br />
                  <span className={s.planItemSub}>Branded and ready for your team to use.</span>
                </li>
              </ul>
              <p className={s.planNote}>
                <strong>Also included:</strong> Data consolidation, cleanup, validation, prospect scoring, customer imports,
                rep accounts, outreach settings, lead assignments, and team training.
              </p>
            </div>

            <div className={`${s.plan} ${s.planDark}`}>
              <p className={s.planLabel}>ONGOING PLATFORM &amp; SUPPORT</p>
              <p className={s.price}>
                $500<span className={s.per}>/month</span>
              </p>
              <p className={s.planLead}>Give your team the tools to make proactive outreach a consistent part of every day.</p>
              <ul className={s.planList}>
                <li>Daily prioritized call lists for your sales reps</li>
                <li>Automated follow-ups and customer check-in reminders</li>
                <li>Manager reporting, outreach tracking, and lead management</li>
              </ul>
              <p className={s.planNote}>
                <strong>Also included:</strong> Activity history, decision-maker tracking, manager email summaries, ongoing platform maintenance, routine technical support, and sales insights.
              </p>
              <p className={s.reps}>Includes up to 3 sales reps. Additional reps are $85/month each.</p>
            </div>
          </div>
          <p className={s.footnote}>Major new market research or data refresh projects are scoped separately.</p>
        </section>
      </main>

      {/* ============ FINAL CTA ============ */}
      <section id="demo" aria-labelledby="cta-h" className={s.darkField}>
        <div aria-hidden="true" className={s.ring} style={{ left: "-10%", bottom: "-40%", width: "50%" }} />
        <div className={`${s.container} ${s.ctaBody}`}>
          <h2 id="cta-h" className={s.h2Cta}>
            Make proactive outreach a <span className={s.orange}>consistent part</span> of your business.
          </h2>
          <div className={s.ctaSide}>
            <p>Keep your reps focused on the sales opportunities in front of them while building more opportunities for tomorrow.</p>
            <div className={s.formCard}>
              <HubSpotForm portalId="7321079" formId="7d59dd13-1d08-463b-978b-730dae2e8d79" region="na1" />
            </div>
          </div>
        </div>
        <footer className={s.footer}>
          <div className={`${s.container} ${s.footerInner}`}>
            <span className={s.footerBrand}>
              <Image src="/home/logo-mark-light.png" alt="UpfitOutreach" width={70} height={30} className={s.footerLogo} />
              <span>
                <em>UpfitOutreach is a managed prospecting and outreach solution from L2 Digital, built for commercial vehicle upfitters.</em>
              </span>
            </span>
            <span>© 2026 L2 Digital</span>
          </div>
        </footer>
      </section>
    </div>
  );
}
