# SAT.ai

**If you see something wrong, just Send About That.**

A B2G platform where people report everyday problems (potholes, dead streetlights, graffiti, dumping, broken equipment, theft), AI triages and routes each report to the right local, county or state office, local contractors bid on the repair, the agency picks one, and the whole journey is visible to the citizen in real time, from first photo to contractor payout. The platform takes a 1% commission on each completed contract.

```
mobile/   Simple Expo (React Native) app for iPhone + Android: report a problem, dangerous driving, my reports
server/   Node 20+ API, AI pipeline, vendor index, contract ledger, and the web app (served from server/public)
```

**Try it:** the interactive preview, with street detail for every US city and town, is at https://valmar100.github.io/sat-ai/ (a simulated server runs in the page; nothing is sent anywhere).

## Run it

```bash
cd server
npm install
npm start            # http://localhost:3000, seeds all 50 states + DC on first run (under a second)
npm test             # 69 tests: API end to end (real places of every size, crime reports, Drivers reports, public police addresses) and contact matching
npm run import:police  # fetch public police addresses from OpenStreetMap and Wikidata (needs internet)
npm run test:ui      # 60 checks: renders the real web client in jsdom against the real server
```

Demo logins (password `demo1234`, shown on the sign-in pages only while `NODE_ENV` is not `production`) cover every size of government:

| Account | Who |
|---|---|
| `staff.philadelphia@demo.test` | Philadelphia, PA (major city; the pilot city) |
| `staff.boise@demo.test` | Boise, ID (large city) |
| `staff.burlington@demo.test` | Burlington, VT (city) |
| `staff.barharbor@demo.test` | Bar Harbor, ME (small town) |
| `staff.presidio@demo.test` | Presidio County, TX (county) |
| `staff.txdot@demo.test` | Texas Department of Transportation (state) |
| `paving1.philadelphia@demo.test`, `paving2.philadelphia@demo.test` | Two competing Philadelphia paving contractors |
| `admin@demo.test` | Platform ledger and CSV import |

If you ran the earlier four-town version, delete `server/data/` and `server/uploads/` first; the server refuses to start on the old database and says so.

**Try the full loop:** on `/`, pick *Pennsylvania* then *Philadelphia*, attach any photo, and write a detailed description of 120+ characters (for example: "Large pothole on Main Street with cracked asphalt that damaged my tire, right lane near the bus stop, and it is getting worse each week."). That scores about 0.91 and opens bidding automatically. Then bid as both demo contractors, accept one as staff, fund, mark complete as the contractor, approve as staff, and watch the tracker update live throughout.

Also try the other path: the same report with a shorter description (about 0.84) or without a photo (about 0.79) lands in the staff **Needs review** queue instead, because the engine only auto-opens bids when it is confident. Picking a city instead of sharing GPS lowers the location signal, so on the web GPS-shared reports clear the bar more easily than city-picked ones.

**Demo video.** The report page has a narrated 1:42 walkthrough (`server/public/demo.mp4`, poster `demo-poster.jpg`, captions `demo-captions.vtt`) of one pothole going from report to payout, plus a "Read the steps instead" text version. It was filmed from the real web client when Chicago was the pilot city, so it shows Chicago; re-record it for Philadelphia (and whenever the screens change). The narration is a synthetic voice generated locally with the Kokoro text-to-speech model (Apache-2.0, voice `af_heart`); say so if you publish it where viewers might assume a human narrator. The pothole picture in it is an illustration, not a real photo.

## How each requirement is built

| Requirement | Where | What it does |
|---|---|---|
| Report issues, AI routes to the right body | `ai.js`, `routing.js`, `pipeline.js` | Triage (Claude if `ANTHROPIC_API_KEY` is set, otherwise a conservative keyword engine) → jurisdiction lookup by coordinates (smallest local government first, state agency for state highways) → department by category → email to that office |
| Works from small towns to metros | `geodata/`, `catalog.js`, `geoindex.js`, `routing.js` | All 50 states and DC: 34 major cities, 259 large cities, 707 cities, ~28,300 smaller cities and towns, and 3,156 counties. Department structure and purchasing thresholds scale with size. See **Nationwide coverage** |
| Local Vendor Database, zero-latency matching | `vendors.js` | All vendors live in an in-memory per-trade spatial grid. A match is a few hash lookups plus a distance filter, well under a millisecond (the test asserts < 5 ms). "Zero" is physically unachievable; "no I/O on the hot path" is what's built |
| Autonomous Verification Engine, 90% threshold | `verify.js` | Explainable score (below). At or above 0.90 and eligible, it opens bidding automatically. Below, the report goes to a staff review queue |
| Contractors notified by email | `notify.js` | Matched vendors are emailed with scope, distance and budget. Every email carries an unsubscribe link and postal address, is capped per vendor per day, and is recorded in `outbox` |
| Contractors bid, agency accepts | `app.js`, `contracts.js` | Sealed bids (citizens only see a count), agency compares ratings and prices, accepts one |
| All transactions on-platform, 1% fee | `contracts.js`, `payments.js` | Fee is `round(amount × 1%)` in integer cents, deducted from the contractor payout. Ledger entries: funding, platform fee, vendor payout. A test asserts funding = fee + payout to the cent |
| Drivers report: dangerous driving, DUI, wrong-way, crashes | `drivingform.js`, `drivingroute.js`, `trafficagencies.js`, `mobile/src/DrivingScreen.js` | 911 and pull-over stops, then routing to city police, state police, toll road, bridge or transit police; evidence file emailed only to confirmed addresses. See **Drivers report** |
| Real-Time Incident Tracker | `pipeline.js#buildTracker`, SSE in `app.js` | `/api/incidents/:code/stream` pushes a fresh snapshot on every change: triage → routing → bids → award → funding → completion → payout |
| Mobile apps with photo upload | `mobile/` | One home screen with three big buttons; camera + library + GPS → same `/api/incidents` endpoint; triage runs in the background so the app returns instantly. Store listing, privacy answers and screenshots in `mobile/store/` |
| Company directory | `GET /api/vendors`, `vendors.js#importVendorsCsv` | Searchable by trade and area, with emails hidden. Populated from licensed data (see next section) |

## Nationwide coverage

Every report is resolved by location, in this order:

1. **State** by its border (point-in-polygon on simplified Census outlines; coastal and island points that fall just outside fall back to the nearest place within 20 km). Anything outside the 50 states and DC is declined.
2. **City or town** whose area contains the point. City areas are circles sized from population; towns without a population use 5 km.
3. **County** of the nearest known place, so rural spots outside any town still have an owner.

The report then goes to the first of *city or town → county → state* that has an office for that category. A report naming an interstate or state highway goes to the state DOT first. A theft in a small town goes to the county sheriff, because towns get a single town office.

| Size | Count | Offices created | Purchasing threshold* |
|---|---|---|---|
| Major city (500k+) | 34 | 7: Public Works, Street Lighting, Sanitation and Graffiti, Water, Facilities, Police, Code Enforcement | $25,000 |
| Large city (100k-500k) | 259 | 6 | $25,000 |
| City (other top-1,000) | 707 | 3: Public Works, Police, Community Development | $10,000 |
| Smaller city or town | ~28,300 | 1: Town Office and Public Works | $5,000 |
| County | 3,156 | 3: Public Works, Sheriff, Planning and Code Enforcement | $10,000 |
| State and DC | 51 | Department of Transportation | $50,000 |

\*Placeholders. Real offices, emails and thresholds come from each agency at onboarding.

About 13,500 **sample contractors** are generated so every area has bidders: per-trade firms in each city with a population, and two regional firms per county for rural areas. They are labeled "Sample listing, not a real business" in the directory and use `.test` email addresses. Remove them (`DELETE FROM vendors WHERE source='demo'`) before onboarding real contractors.

**Data and its limits.** Place names, counties and coordinates are from an MIT-licensed U.S. cities list; populations exist only for the 1,000 largest cities and are dated (early 2010s), so every other place is tiered "smaller city or town" even if it has 30,000 people. City limits are circles, not real boundaries. On a sample of 2,940 places, 99.6% resolved to their own state and own place; misses cluster along state borders. Full sources, licenses and caveats are in `server/geodata/SOURCES.md`. For production, replace with Census TIGER/Line place and county polygons and current population estimates; `tools/build_places.py` shows the shape of the data the app expects.

## Crime reports ("Report a crime")

Residents can send a **resident crime report with evidence** (not an official police report) for crimes that already happened: theft, burglary or break-in, vehicle break-in or theft, vandalism, fraud or scams, or other crimes.

- **911 first.** The form opens with "Is it happening now, or is anyone hurt or in danger?" A "yes" shows *Call 911 now* and hides the rest of the form; the API refuses such reports too (`call_911`).
- **Two kinds of report.** The resident chooses:
  - **Formal report:** full name, phone and/or email, whether they are the victim, a witness or reporting for someone else, and a typed signature that must match the name. Police can follow up. Original photos are kept as sent, since their time and location data can be evidence.
  - **Anonymous tip:** no name or contact details, and nothing identifying in the evidence file or the email to police. Hidden data (GPS location, time, camera and phone model, comments) is removed from photos twice: the browser redraws JPEG, PNG and WebP photos before upload, and the server strips JPEG and PNG again (`src/metadata.js`). The form warns that videos and other formats may still contain location, and that what people write or show can still identify them. An optional email for the reporter's own copy is stored by SAT.ai but never sent to police.
  - Both are clearly labeled ("Formal resident report" or "Anonymous tip") in the email subject, the evidence file and the police console, and both still say they are not an official police report.
- **What is collected:** crime type, when, where, description, up to 6 photos or videos, and optional property/value and people/vehicle details (the hint asks for actions, clothing, vehicle and plate only).
- **Evidence file:** each report becomes a PDF (`src/packet.js`) with the details, embedded photos, links to videos, and a SHA-256 fingerprint of every file so police can tell it was not altered. It is clearly marked as resident-submitted, not an official police report, and not verified by SAT.ai. The reporter gets a copy and an evidence-file link; photos are not shown on the public tracker.
- **Routing:** city police for cities with a police office, otherwise the county sheriff (small towns and unincorporated areas). Fraud reports also point people to ic3.gov and ReportFraud.ftc.gov.
- **Who gets emailed.** An evidence file is emailed to a police office only if SAT.ai has an address for it from one of two places: an address the office **confirmed** to you, or an address the office **publishes in open data** (see *Public police addresses*). Offices with neither are never emailed: the report is saved for them, and the reporter is told plainly and told to contact the department directly for an official report or case number. In the demo, Philadelphia police counts as confirmed (still a `.test` address, so nothing real is sent).
- **Adding offices by hand:** platform admin → *Connect police and sheriff offices*, or `POST /api/admin/agency-contacts` with a CSV: `state,place,email` plus optional `office,phone,report_url,status,source,source_url`. Leave `status` empty for an address the office confirmed; use `status=public` with `source` and `source_url` for an address from an open dataset, such as a state open-data portal.
- **Police side:** agency staff see the reporter's details (if they agreed to contact), the evidence file and PDF, and can mark the report *reviewed* with a note such as a case number, which the reporter sees.

### Public police addresses (open data only)

`npm run import:police` (`tools/import_police_contacts.mjs`) builds `server/geodata/police-contacts.json` from two public, openly licensed sources:

| Source | What it uses | License |
|---|---|---|
| [OpenStreetMap](https://www.openstreetmap.org/copyright), via the Overpass API | `amenity=police` places in the U.S. tagged `email` or `contact:email` | ODbL 1.0, © OpenStreetMap contributors |
| [Wikidata](https://www.wikidata.org/wiki/Wikidata:Licensing), via its SPARQL endpoint | U.S. law enforcement agencies with an email address (P968) and coordinates (P625) | CC0 1.0 |

**Matching is strict, because a wrong match sends someone's crime report to the wrong office.** A record is used only if:
- its name says police, sheriff, public safety, constable or marshal;
- it isn't state police, highway patrol, campus, transit, airport, federal or similar;
- it sits in one of the 50 states or DC;
- its own name includes the city or town (and it sits within 1.5 times that city's radius, at least 5 km), or the county for a sheriff.

Headquarters are preferred over district stations, and agency-level Wikidata records over OpenStreetMap stations. No-reply and malformed addresses are dropped. The tool prints what it skipped and why. A small town with a public police address gets its own police office; otherwise its crime reports go to the county sheriff.

**Safeguards for addresses an office hasn't confirmed:**
- **Clear labeling.** Each email says where the address came from and that the office hasn't confirmed it.
- **Opt-out.** Each email has a one-click opt-out link (`/api/agencies/optout/:token`), after which that office is never emailed again.
- **Daily limit.** An office gets at most `PUBLIC_AGENCY_DAILY_CAP` reports a day (default 10).
- **Honest status.** Residents see whether their report went to a confirmed or a publicly listed address.

**Licensing note.** `police-contacts.json` is derived from OpenStreetMap, so if you publish or share that file (or a database built from it), the ODbL requires you to credit OpenStreetMap and offer the data under the ODbL. Keep the attribution shown in the admin screen. Wikidata needs no attribution.

**Not run yet.** The import needs network access to `overpass-api.de` and `query.wikidata.org`, which the build environment did not have. The matching rules are tested against sample data in the same formats (`test/fixtures/`), but how many real offices will match is unknown until it runs. Coverage of email tags in both sources is patchy, so expect many offices to have no public address; those reports are saved, not emailed. Re-run the import regularly, since addresses change.

### Why reports aren't emailed to every police department

Research done for this feature (December 2026) found:

- **No free national list of police email addresses exists.** There are about 14,700 local police departments and sheriff's offices (BJS, 2020). The FBI agency list and the BJS census have names and locations but no emails. The only directory offering emails is commercial, sold under restricted one-time or one-year licenses ([NPSIB](https://www.safetysource.com/lists/index.cfm?fuseaction=LEA)).
- **Departments take online reports through their own portals,** which issue case numbers after staff review (for example [Houston](https://www.houstontx.gov/police/online-report), [LA County Sheriff](https://lasd.org/file-police-reports-online/), [Greensboro](https://www.greensboro-nc.gov/departments/police/i-want-to/file-a-police-report-online)). Many say their system email addresses don't accept mail. An email from SAT.ai does not create a case number.
- **Unsolicited forwarding has a poor track record:** Nextdoor removed its "Forward to Police" feature in 2020 after only a small share of agencies used it.
- **False reports are a crime** in every state (for example California PC 148.5, Texas PC 37.08), hence the attestation. If SAT.ai ever connects directly into police records systems, the FBI CJIS Security Policy applies ([CJIS vendor rules example](https://cbi.colorado.gov/criminal-justice/cjis-security/cjis-vendor-management-program/cjis-access-vendors)).

The practical path: sign up departments one at a time (largest first), record each office's confirmed intake email, phone and online-report link, and re-check them regularly. Get legal review before launch, especially for privacy and data retention.

## Drivers report

A separate **Drivers report** link (web `#/drivers`, and *Dangerous driving* in the phone app, which sends anonymous tips only) for people on city streets or highways who see **aggressive or reckless driving, possible drunk or drugged driving (DUI), wrong-way driving, other unsafe or illegal driving, or a crash**. Each report becomes an evidence file (the same one as *Report a crime*, plus the road, direction, vehicle and plate) for the police who patrol that road.

**Safety first.** The form is for after the fact, never for while driving:

- **911 first.** "Is the driver still on the road near you, or is anyone hurt or in danger?" A "yes" shows *Call 911* and hides the form; the API refuses such reports too (`call_911`). Wrong-way and DUI drivers who are still on the road are 911 calls.
- **Crashes with injuries or a tow.** The form asks both. Either "yes" means *Call 911*: in Pennsylvania a driver must tell police "immediately by the quickest means" when anyone is hurt or a vehicle has to be towed (75 Pa.C.S. § 3746), and an online report does not do that. Philadelphia police respond in person to those crashes and to suspected DUI.
- **Not while driving.** The first question is "Where are you right now?" ("I am driving" stops the form; the API refuses anything but *stopped*, *passenger* or *not in a vehicle*: `pull_over`). Pennsylvania's hands-free law (Paul Miller's Law, 75 Pa.C.S. § 3316.1, in force since June 5, 2025) counts holding a phone, or pressing *more than a single button* to dial, as using it while driving, and allows contacting emergency services.
  - **Phone app:** while the phone moves faster than about 10 mph the screen locks and shows only two one-tap buttons: **Call 911** and **Mark this spot** (saves the place and time on the phone so the report can be finished once stopped). A passenger can unlock it with one tap.
  - **Web:** when the browser's location shows the device moving, the form asks the person to pull over before it can be sent.
- Dashcam clips are welcome, but the hint asks for files from a camera that was already recording or taken after stopping.

**Who gets it** (`src/drivingroute.js`, agencies in `src/trafficagencies.js`):

1. An agency with its own roads or vehicles, checked first: **SEPTA Transit Police** when the reporter ticks "public bus, trolley or other transit vehicle" in SEPTA's five counties; **Delaware River Port Authority Police** on the Ben Franklin, Walt Whitman, Betsy Ross and Commodore Barry bridges (by name, or by location with "bridge"); **State Police Troop T** on the Pennsylvania Turnpike (by name, or any toll road in Pennsylvania); **State Police Troop K, Philadelphia station** for highways in Philadelphia.
2. Highways, interstates, toll roads and bridges elsewhere: the state's **state police or highway patrol** (all 49 states that have one; Hawaii and DC go to local police).
3. City and town streets: the **city or town police**. Where a town has no police department: in Pennsylvania the **State Police** (which patrol towns without their own police), elsewhere the **county sheriff**.

The reporter picks the kind of road (city or town street, highway, toll road, bridge or tunnel); typing a road name such as "I-95" or "PA Turnpike" suggests one.

**Delivery follows the crime-report rules** (`notify.js`): an evidence file is emailed only to an address an agency confirmed, or one it publishes in open data. **None of the state, toll-road, bridge or transit police above publishes an email address for driving reports**, so their addresses in the seed are `.test` placeholders and every report for them is **saved, not emailed**; the reporter sees the agency's own phone number and contact page instead. In the demo, Philadelphia police counts as confirmed (still a `.test` address, as for crime reports), so Philadelphia city-street reports show the "emailed" path. To connect an agency once it gives you an intake address: platform admin → *Connect police and sheriff offices* with a CSV row such as `PA,Pennsylvania,"Pennsylvania State Police, Troop K (Philadelphia station)",intake@example.gov` (a state name reaches state-level offices).

Driving reports never appear on either public map, and the AI triage model is never asked to classify a problem report as a driving report.

### How these agencies take reports today (checked December 2026)

| Agency | What its own site lists | Email intake? |
|---|---|---|
| Philadelphia Police | Crime in progress or emergency: 911. Tips: online form, tips@phillypolice.com, call or text (215) 686-TIPS (8477) ([phila.gov](https://www.phila.gov/services/crime-law-justice/report-a-crime-or-concern/submit-a-tip-to-the-police/)). Property-damage-only crashes: by phone or in person at the police district ([crash explainer](https://www.phila.gov/media/20240514095026/Vehicular-Accidents-Explainer-.pdf)) | A tip address exists, but SAT.ai does not use it until the department agrees |
| Pennsylvania State Police | Troop K Philadelphia station, 2201 Belmont Ave, 215-452-5216 ([Troop K](https://www.pa.gov/agencies/psp/contact-psp/psp-troop-directory/troop-k)); PSP Tips 1-800-4PA-TIPS for investigations ([PSP](https://www.pa.gov/services/psp/report-criminal-activity-to-pennsylvania-state-police)) | No (tips@pa.gov is for terrorism, fugitive and trafficking tips only) |
| PSP Troop T (Pennsylvania Turnpike) | Stations listed, King of Prussia 610-279-1605 ([Troop T](https://pa.gov/en/agencies/psp/contact-psp/psp-troop-directory/troop-t.html)); *11 is the Turnpike's assistance number | No |
| DRPA Police | Emergencies 911; Ben Franklin (856) 968-3301, Walt Whitman (215) 218-3701, Betsy Ross (856) 317-5901, Commodore Barry (856) 241-4801 ([drpa.org](https://www.drpa.org/police/)) | No |
| SEPTA Transit Police | 215-580-8111, Text-a-Tip 215-234-1911, online at go.elerts.com/septa and in the SEPTA app ([septa.org](https://wwww.septa.org/safety/security/)) | No |

The practical path is the same as for crime reports: sign agencies up one at a time, starting with Philadelphia Police and PSP Troop K for the pilot, and record each one's confirmed intake address.

**Not verified yet:** the agency names for states other than Pennsylvania are general knowledge, not checked one by one; which highways each Pennsylvania State Police station covers is not published on its page (news coverage shows Troop K working crashes on I-76 and I-676 in Philadelphia); the phone app's speed lock has not been run on a phone.

## Live maps

Two interactive maps update live over server-sent events (`/api/map/stream`):

- **Report a problem page: live map of reported problems.** Each report is a dot colored by status (staff review, open for bids, contractor selected, funded, work done, paid). The map updates as reports arrive and move along. Clicking a dot shows its status, the office handling it and its bid count. Clicking the map sets the report's location. Filters: open or done, and problem type. The map shows only a dot, the problem type, status, city and office. It never shows the description, address, photos, tracking code or reporter. Reports marked as duplicates, rejected, unrouted or "other" stay off the map, along with housing-code reports and reports located only to a city.
- **Report a crime page: live crime map.** Reports are counted in areas about 650 m across (`CRIME_CELL_DEG` in `src/maplayers.js`), by crime type, for the last day, 7 days or 30 days. The map never shows exact spots, times, descriptions or anything about the person who reported. The live list says only "Vehicle break-in reported in Philadelphia, PA, within the last hour". Clicking the map sets the report's location.

**Map service: Google Maps, Apple Maps or Azure Maps.** Both maps can run on any of the three. `MAP_PROVIDER=google|apple|azure|drawn` picks one. Left empty, the first service with credentials is used, in that order. If you name a service whose credentials are missing, the server logs a warning and uses the drawn map. Every service gets the same dots, crime areas, pop-ups, filters, live updates and click-to-set-location, and follows the site's light or dark theme. Moving the map takes two fingers, or Ctrl plus scroll, so the page still scrolls past it.

- **Google Maps** (Maps JavaScript API, Advanced Markers):
  1. In Google Cloud, turn on billing and enable the Maps JavaScript API.
  2. Create an API key. Restrict it to that API and, under website restrictions, to your site's address. The key goes to every visitor's browser, so that restriction is what protects it.
  3. Set `GOOGLE_MAPS_API_KEY`. `GOOGLE_MAPS_MAP_ID` defaults to Google's `DEMO_MAP_ID`, which is for testing. Create your own map ID for production.
- **Apple Maps** (MapKit JS 5):
  1. You need a paid Apple Developer membership. In the account, create a Maps ID and a key with MapKit JS enabled, and download the key's `.p8` file.
  2. Set `APPLE_MAPS_TEAM_ID`, `APPLE_MAPS_KEY_ID` and `APPLE_MAPS_PRIVATE_KEY_FILE` (or `APPLE_MAPS_PRIVATE_KEY` with the file's contents).
  3. The server signs a fresh 30-minute token for each visitor at `/api/map/apple-token`, so the private key never reaches browsers. The token is locked to `PUBLIC_URL`'s origin, which must exactly match the address people use, including `https://` and with no trailing slash.
  4. Instead of a key, you can make a domain-restricted token in the developer account and set `APPLE_MAPS_TOKEN`.
- **Azure Maps** (Microsoft; Azure Maps Web SDK v3):
  1. Bing Maps for Enterprise is being retired, and Microsoft points users to Azure Maps, so this is the Microsoft option.
  2. Create an Azure Maps account in the Azure portal and set `AZURE_MAPS_KEY` to one of its keys.
  3. The key goes to every visitor's browser. Set the account's allowed origins (CORS) to your site's address. That stops other websites from using the key in a browser, but not other programs. For production, Microsoft recommends Microsoft Entra ID or SAS tokens over shared keys (change the map's `authOptions` in `public/app.js`). Until then, rotate keys and watch usage.

All three charge for map loads past their free usage, on different terms. Check current pricing and set a budget alert.

**Security policy.** With a map service on, the page uses a strict, nonce-based security policy. Page scripts carry a per-request nonce and may load that service's scripts, and the policy adds only that service's hosts: Google's from its CSP guide, `*.apple-mapkit.com` and `*.ls.apple.com` for Apple, `atlas.microsoft.com` for Azure. Styles allow inline styles while a service is on, because all three SDKs style their markers inline. Cross-site requests send your site's origin as the referrer so the services can check it. With no service, the policy stays `'self'` only. The code is in `src/mapproviders.js`.

**Without a service: the drawn map.** With no credentials, or if the service can't load or turns down the credentials, the maps use SAT.ai's own Google-style map, drawn in the browser from open data. If a service failed, a note under the map says so. Reports, filters and live updates work the same.

- **What it shows:** land, lakes and rivers, built-up areas, highways, state lines and place names at country zoom. Closer in, wherever street tiles have been built, it shows every street with its name, plus parks, cemeteries, airports, water areas and an exact shoreline.
- **How it looks:** it uses Google's light and night colors, Google-style pins, numbered circles that group nearby pins when zoomed out, info cards and zoom buttons.
- **Limits:** no buildings, and street detail only where tiles have been built. Real Google, Apple or Azure maps remain the better choice for a live site.

**Street detail for every US city: street tiles.** `tools/build_streets.py` turns the US Census Bureau's TIGER/Line files (public domain) into street tiles: one small JSON file per zoom-12 tile, about 10 km across.

- **What a tile holds:** every street with its name and road type, the county's water areas, parks, cemeteries and airports, and a shoreline-accurate land outline.
- **Road types:** expressways, main roads, secondary roads, local streets and ramps. US and state routes count as main roads.
- **How the browser uses them:** it loads only the tiles in view, from zoom 11 in, and `streets/index.json` tells it where tiles exist.
- **Setup:** `pip install shapely pyshp`, then build with one of these:

```bash
python3 tools/build_streets.py --states PA --counties 42101   # Philadelphia only (one county)
python3 tools/build_streets.py --states PA,NJ,DE              # whole states
python3 tools/build_streets.py --states all                   # every state, DC and Puerto Rico
```

- **What it downloads:** the Census files, to `raw/tiger` (re-runs reuse them).
- **Size and time:** a single county takes seconds. The whole country is about 3,200 counties and takes a few hours. The download runs to several GB, and the finished tiles to roughly 2–4 GB.
- **Whole country, built and hosted for you:** the GitHub workflow `.github/workflows/streets.yml` downloads the Census files on GitHub's build machines and builds each state in its own job, in parallel. Then `tools/pack_streets.py` merges the states (tiles on a state line are joined), gzips every tile and publishes the set on GitHub Pages, which serves it from a CDN. Run it from the repository's **Actions** tab ("Street tiles (whole country)"); you can also enter a list of states to test a build: that run packs them as a download and publishes nothing, so the live nationwide set is never replaced by a partial one. The published set covers all 50 states, DC and Puerto Rico: about 190,000 tiles, 0.96 GB compressed (2.7 GB uncompressed), at `https://valmar100.github.io/sat-ai/streets`. The same GitHub Pages site serves the interactive preview at its root (`site/index.html`, built from the web client). The packed tiles are also kept as the `streets` release, so the "Preview site" workflow can republish the preview alone in a minute or two. The server uses the tiles by default; `BASEMAP_STREETS_URL=/basemap/streets` switches back to the small set in this repo. GitHub Pages allows about 1 GB per site, so if a later Census release grows past that, host the packed folder on another CDN or bucket and point `BASEMAP_STREETS_URL` there.
- **Other hosting:** any static host or bucket with CORS allowed works: copy the packed folder and set `BASEMAP_STREETS_URL` to its address. The security policy allows that host automatically. Packed tiles are stored gzip-compressed (`*.json.gz`) and the browser unpacks them itself, so the host needs no special settings.
- **Tile list:** `index.json` records which tiles exist (a small mask per zoom-8 area), so the map never requests a tile that isn't there.
- **City data:** a city's own street file can be added the same way. `tools/city-chicago.json` builds Chicago from the city's MIT-licensed centerlines. This repo also ships a small local set (Philadelphia from Census, Chicago from city data), used offline or with `BASEMAP_STREETS_URL=/basemap/streets`.
- **Sources and licenses:** listed in `public/basemap/SOURCES.md`.

**Pilot city.** The pilot city is Philadelphia: demo accounts, the demo-connected police office, sample activity in the preview and the simulated GPS. Philadelphia's street tiles are included, built from the Census files for Philadelphia County (streets, water, parks and county outlines) with `python3 tools/build_streets.py --states PA --counties 42101`. Numbered routes show as shields (blue interstates, white US and state routes) rather than names like "State Rte 3".

**Preview.** The in-browser preview can't load any of the map services, so it always uses the drawn map and says so. The basemap data is embedded in the page. It also adds simulated "sample activity", labeled on the page, so the maps have something to show. Those reports exist only on the maps and never enter queues, the tracker or email. The real server shows only real reports.

## The Verification Engine (90%)

```
score = 0.55 × AI classification confidence
      + 0.20 × evidence        (1.0 with a photo/video, 0.4 without)
      + 0.15 × location        (1.0 GPS, 0.5 city-level only)
      + 0.10 × description detail (reaches 1.0 at 120 characters)
```

Auto-bid requires `score ≥ 0.90` **and** a contractor-eligible category, no emergency flag, no duplicate within 40 m, and a successful route. In practice that means a photo is needed: a perfect text-only report tops out near 0.86 and goes to review. When Claude is the classifier, its confidence is shaved by 25% if the independent keyword engine disagrees, because model self-reported confidence is not calibrated.

**What the engine can and cannot do:** it can open a *request for bids*. It cannot award a contract, spend money, or release a payment. Those always need an agency employee. That boundary is deliberate: public purchasing is regulated, and an unreviewed model decision should never commit public funds. Reports above a department's purchasing threshold additionally require a formal procurement reference before acceptance (`formal_procurement_required`).

Before relying on 0.90, measure it: log decisions, have staff label a few hundred, and tune the weights and threshold against false-positive rate. The weights here are reasonable defaults, not calibrated values.

## Contractor directory: why not Yellow Pages

I did **not** build a scraper for yellowpages.com. Directory sites generally restrict automated collection in their terms and treat their compilations as protected data. I couldn't read their current terms directly, so check them or ask them about licensing, but building a commercial product on scraped listings is a legal risk I would not default you into.

Instead, `importVendorsCsv` (and the admin CSV import screen) loads any dataset you have the right to use. Good sources, usually better than a consumer directory for this purpose because they carry license status: state contractor-licensing board exports, city business-license registries on open-data portals, purchased or licensed data, and your own outreach lists. Contractors can also self-register, which is the cleanest path. If you get a Yellow Pages data license, convert its feed to the CSV columns and import. The columns are `name, email, phone, website, trades (;-separated), lat, lng, city, state, service_radius_miles, license_no`; a `service_radius_km` column is also accepted. Contractors give their travel distance in miles (3–100, default 15). It's stored in kilometres, and contractors see miles everywhere: the directory, job distances and invitation emails. Be careful with map/places APIs too: their terms often restrict storing results in your own database.

## Money flow

`contracts.js` implements: pending funding → funded (held) → work submitted → approved → paid out. Every transition is a conditional `UPDATE`, so double-clicks, retries and concurrent approvals cannot double-fund or double-pay (a test fires two simultaneous approvals and expects exactly one success).

`PAYMENT_PROVIDER=mock` keeps the ledger only. `payments.js` contains a Stripe "separate charges and transfers" adapter plus webhook-signature verification, **written but not run against Stripe**. Treat it as a starting point.

## Mobile app

See `mobile/README.md`. It is a complete Expo project (SDK 58): `npm install`, point it at your server, and build for both stores with EAS. The privacy policy both stores ask for is `server/public/privacy.html`, also published with the preview site.

## Scaling path

The prototype is one Node process with SQLite and in-memory pieces so it runs anywhere. To serve a large metro:

1. SQLite → Postgres + PostGIS (the schema is portable SQL; replace lat/lng pairs with `geography`).
2. Several stateless API instances behind a load balancer; swap the in-process `events.js` bus for Redis pub/sub (SSE fan-out) and `createJobs()` for a real queue (BullMQ, SQS, Cloud Tasks).
3. Uploads → S3-compatible storage with signed URLs, plus magic-byte sniffing and malware scanning.
4. Vendor matching → keep the in-memory grid per instance (rebuilt from the DB) up to hundreds of thousands of vendors; beyond that, Redis GEO or PostGIS.
5. Agency login → SSO (SAML/OIDC) with MFA per jurisdiction; add audit logging for every staff action.

## Before real agencies or real money

These are outside what code can settle. Get advice on each:

- **Money transmission.** Holding funds between a city and a contractor and taking a cut can make you a regulated money transmitter in some states unless structured through a licensed processor (e.g. Stripe Connect configured correctly). Decide this *before* turning on real payments.
- **Public procurement law.** Thresholds, competitive-bid rules, prevailing wage, insurance and bonding vary by agency. The 1% fee must also be permissible under each agency's purchasing rules. The seed thresholds ($5k / $10k / $25k / $50k) are placeholders.
- **Email law.** The CAN-SPAM basics are in place (unsubscribe, postal address, honest subject). Emailing contractors you never had contact with is treated differently elsewhere (GDPR, CASL). Set `POSTAL_ADDRESS`.
- **Privacy and public records.** Citizen photos can contain faces, plates and home interiors. Decide retention, redaction and what is public. Agency data may be subject to public-records requests.
- **Accessibility.** Government customers typically require WCAG 2.1 AA / Section 508. The web client is built with labels, focus states and semantic markup, but it has not been audited.
- **Emergencies.** Reports are not monitored 24/7. The UI says to call 911, and anything flagged as an emergency skips automation and goes to staff, but the keyword emergency detector is a safety net, not a guarantee.

## What has and hasn't been verified

Verified by the included tests: formal reports (signature must match, relationship required) and anonymous tips (no identity sent, GPS and camera data removed from a real GPS-tagged photo); the crime report flow (911 stop, validation, anonymous reports, evidence file and PDF with fingerprints, emailing only connected offices, saving for others, admin connecting an office, police review notes); coverage of all 50 states and DC with every size tier; that each state's largest city routes pothole and theft reports inside its own state; routing at every level (Philadelphia, Boise, Burlington, Bar Harbor, rural Presidio County, the Texas DOT); place search; both live maps (privacy filtering, the 650 m crime areas, live updates over the stream, and clicking the map to set a location); the full report → triage → route → verify → bid → accept → fund → complete → payout flow; the fee math and ledger balance; duplicates; state-highway routing; emergency hold-back; threshold enforcement; tenant isolation (agencies can't see each other's reports; vendors can't act as agencies); unsubscribe and email throttling; CSV import; upload validation; live SSE across a whole lifecycle; and that every web view renders real data without script errors.

**Not verified:** the Claude triage path (needs an API key; the code falls back to keywords on any error), real SMTP delivery, the Stripe adapter, the mobile app on a device or as a store build (its bundles build, its forms pass the server's checks and its screens were run in a phone-sized browser), the real Google, Apple and Azure map services (their servers are blocked from the build machine: each engine was checked in Chrome against a stand-in that implements the same API calls, along with the security policy, the Apple token and every fallback, but not against the services themselves), and load or security testing. Do those before a pilot.

## License

MIT. See [LICENSE](LICENSE). Map data and public police addresses keep their own licenses; see `server/public/basemap/SOURCES.md`.
