// UI smoke test: runs the real public/app.js in jsdom against the real server. Run with: npm run test:ui
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

process.env.RATE_LIMIT = 'off';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sat-smoke-'));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { openDb } = await import(`${root}/src/db.js`);
const { seed } = await import(`${root}/src/seed.js`);
const { createApp } = await import(`${root}/src/app.js`);

const db = openDb(':memory:'); seed(db);
const { app, ctx } = createApp(db);
const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const fd = new FormData();
fd.append('description', 'Large pothole on Main Street with cracked asphalt, deep enough that it damaged my tire. It is in the right lane near the bus stop.');
fd.append('lat', '39.9526'); fd.append('lng', '-75.1652'); fd.append('address', '1400 John F Kennedy Blvd');
fd.append('media', new Blob([PNG], { type: 'image/png' }), 'p.png');
const { code } = await (await fetch(`${base}/api/incidents`, { method: 'POST', body: fd })).json();
await ctx.jobs.idle();
const login = async (email) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'demo1234' }) })).json()).token;
const tokens = { staff: await login('staff.philadelphia@demo.test'), vendor: await login('paving1.philadelphia@demo.test'), admin: await login('admin@demo.test') };

async function openPage(hash, token) {
  const html = (await (await fetch(`${base}/`)).text()).replace(/<script[^>]*><\/script>/, '');
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(`jsdomError: ${e.message}`));
  vc.on('error', (e) => errors.push(`console.error: ${e}`));
  const dom = new JSDOM(html, { url: `${base}/${hash}`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  if (token) w.sessionStorage.setItem('sat_token', token);
  w.fetch = (u, o) => fetch(new URL(u, base), o);
  w.EventSource = class {
    constructor(u) { this.l = {}; fetch(new URL(u.replace('/stream', ''), base)).then(async (r) => { if (!r.ok) return this.onerror?.(); this.l.update?.({ data: JSON.stringify(await r.json()) }); }); }
    addEventListener(t, f) { this.l[t] = f; } close() {}
  };
  w.eval(fs.readFileSync(`${root}/public/app.js`, 'utf8'));
  await sleep(500);
  return w;
}
const text = (w, sel) => [...w.document.querySelectorAll(sel)].map((e) => e.textContent.trim());
const choose = async (w, sel, value) => { const el = w.document.querySelector(sel); el.value = value; el.dispatchEvent(new w.Event('change')); await sleep(300); };
let pass = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ok  ', name); } else { errors.push(`FAILED: ${name} ${extra}`); console.log('  FAIL', name, extra); } };

console.log('Report page');
let w = await openPage('#/report');
check('headline renders', text(w, 'h1')[0] === 'Report a problem. Watch it get fixed.');
check('coverage line lists all sizes', /all 50 states and DC: \d+ major cities, \d+ large cities, [\d,]+ cities, [\d,]+ smaller cities and towns, and [\d,]+ counties/.test(w.document.querySelector('.sign').textContent));
check('51 states in picker', w.document.querySelectorAll('#loc-state option').length === 52);
check('place picker waits for a state', w.document.querySelector('#loc-place').disabled);
await choose(w, '#loc-state', 'TX');
const groups = text(w, '#loc-place optgroup').length ? [...w.document.querySelectorAll('#loc-place optgroup')].map((g) => g.label) : [];
check('Texas places grouped by size', groups.length === 5 && /^Major cities/.test(groups[0]) && /^Counties/.test(groups[4]), JSON.stringify(groups));
check('Houston listed first', w.document.querySelector('#loc-place optgroup option').textContent === 'Houston');
check('Marfa is selectable', [...w.document.querySelectorAll('#loc-place option')].some((o) => o.textContent === 'Marfa'));
const vid = w.document.querySelector('#how video');
check('demo video on the main page', vid && vid.getAttribute('src') === 'demo.mp4' && vid.getAttribute('poster') === 'demo-poster.jpg' && vid.hasAttribute('controls'));
check('video is the first thing on the main page, with text steps', w.document.querySelector('main').firstElementChild.id === 'how' && w.document.querySelectorAll('#demo-steps li').length === 6);
const mp4 = await fetch(`${base}/demo.mp4`, { headers: { Range: 'bytes=0-99' } });
check('captions track points at the narration', vid.querySelector('track[kind=captions]')?.getAttribute('src') === 'demo-captions.vtt');
const vtt = await fetch(`${base}/demo-captions.vtt`);
check('captions file served', vtt.ok && /^WEBVTT/.test(await vtt.text()));
check('server streams the video with range requests', mp4.status === 206 && mp4.headers.get('content-type') === 'video/mp4');
w.document.querySelector('form button[type=submit]').click(); await sleep(100);
check('empty submit shows error', text(w, '.notice.error').length === 1);

console.log('Live maps');
w = await openPage('#/report');
check('problems map section on the report page', !!w.document.querySelector('#problem-map') && /Live map of reported problems/.test(w.document.querySelector('#problem-map h2').textContent));
check('map degrades to a message when the map library is missing', /could not load/.test(w.document.querySelector('#problem-map .map-canvas').textContent));
check('problem filters present', w.document.querySelectorAll('#problem-map select').length === 2);
const lf = await fetch(`${base}/vendor/leaflet/leaflet.js`);
check('Leaflet served locally', lf.ok && /leaflet/i.test((await lf.text()).slice(0, 400)));
const csp = (await fetch(`${base}/`)).headers.get('content-security-policy');
check('without a Google key the policy stays strict and Google-free', /script-src 'self'/.test(csp) && !/\*\.googleapis|google\.com|unsafe/.test(csp), csp);
w = await openPage('#/crime');
check('crime map section on the crime page', /Live crime map/.test(w.document.querySelector('#crime-map h2')?.textContent || '') && /650 m/.test(w.document.querySelector('#crime-map').textContent));

console.log('Report a crime');
w = await openPage('#/crime');
check('nav has Report a crime', [...w.document.querySelectorAll('header nav a')].some((a) => a.textContent === 'Report a crime'));
const rest = w.document.querySelector('#crime-type').closest('div[hidden]');
check('form hidden until the danger question is answered', !!rest);
const pickRadio = async (name, value) => { const el = w.document.querySelector(`input[name="${name}"][value="${value}"]`); el.checked = true; el.dispatchEvent(new w.Event('change')); await sleep(100); };
await pickRadio('happening', 'yes');
check('"yes" shows call 911 and keeps the form hidden', /Call 911 now/.test(w.document.querySelector('.call911')?.textContent || '') && rest.hidden);
await pickRadio('happening', 'no');
check('"no" shows the form', !rest.hidden && !w.document.querySelector('.call911'));
await choose(w, '#crime-type', 'vehicle_crime');
w.document.querySelector('#occurred').value = '2026-12-14T23:30';
await choose(w, '#cloc-state', 'PA');
const chi = [...w.document.querySelectorAll('#cloc-place option')].find((o) => o.textContent === 'Philadelphia');
await choose(w, '#cloc-place', chi.value);
w.document.querySelector('#crime-desc').value = 'Someone smashed my car window overnight and took a backpack with a laptop inside.';
await pickRadio('rtype', 'anonymous');
check('anonymous tip explains what can still identify you', /can still identify you/.test(w.document.querySelector('main').textContent) && !w.document.querySelector('#c-name'));
await pickRadio('rtype', 'formal');
w.document.querySelector('#c-name').value = 'Sam Rivera'; w.document.querySelector('#c-phone').value = '555-0100';
await choose(w, '#c-rel', 'victim');
w.document.querySelector('#c-sign').value = 'Sam R';
w.document.querySelector('#attest').checked = true;
w.document.querySelector('form button[type=submit]').click(); await sleep(150);
check('signature must match the name', /Sign by typing your full name exactly/.test(w.document.querySelector('.notice.error')?.textContent || ''));
w.document.querySelector('#c-sign').value = 'sam rivera';
w.document.querySelector('#attest').checked = false;
w.document.querySelector('form button[type=submit]').click(); await sleep(200);
check('must confirm the statement before sending', /Confirm the statement/.test(w.document.querySelector('.notice.error')?.textContent || ''));
w.document.querySelector('#attest').checked = true;
w.document.querySelector('form button[type=submit]').click(); await sleep(400); await ctx.jobs.idle(); await sleep(300);
w.dispatchEvent(new w.Event('hashchange')); await sleep(500);
const main = w.document.querySelector('main').textContent;
check('tracker shows evidence file sent to police', [...w.document.querySelectorAll('.steps li.done strong')].some((e) => e.textContent === 'Evidence file sent to police'), main.slice(0, 200));
check('tracker says it is not an official police report', /not an official police report/.test(main));
const evLink = w.document.querySelector('a[href^="#/evidence/"]');
check('link to the reporter\u2019s evidence file', !!evLink);
w.location.hash = evLink.getAttribute('href').slice(1); await sleep(600);
check('evidence file opens as a formal, signed report', /^Evidence file SAT-/.test(text(w, 'h1')[0] || '') && /Formal resident report/.test(w.document.querySelector('.lede')?.textContent || '') && /Signed\s*sam rivera/i.test(w.document.querySelector('.facts').textContent));

check('site is named SAT.ai with its slogan', w.document.querySelector('.plaque')?.textContent === 'SAT.ai' && w.document.querySelector('.slogan')?.textContent === 'If you see something wrong just Send About That' && !/CivicFix/.test(w.document.body.textContent));
console.log('Directory');
w = await openPage('#/directory');
check('directory lists contractors', w.document.querySelectorAll('.rows > li').length > 5);
check('sample listings are labeled', /Sample listing, not a real business/.test(w.document.querySelector('.rows').textContent));
check('no emails leaked into DOM', !/@/.test(w.document.querySelector('main').textContent));
check('service area shown in miles', text(w, '.rows .meta span').some((t) => /^Serves \d+ miles around base$/.test(t)) && !text(w, '.rows .meta span').some((t) => / km /.test(t)));
await choose(w, '#dir-state', 'WY'); await sleep(300);
check('state filter narrows to Wyoming', text(w, '.rows .meta span').filter((t) => /, [A-Z]{2}$/.test(t)).every((t) => t.endsWith(', WY')));

console.log('Tracker');
w = await openPage(`#/track/${code}`);
check('tracker shows category', text(w, 'h1')[0] === 'Pothole or road damage', text(w, 'h1')[0]);
check('handled by Philadelphia, PA', /Public Works, Philadelphia, PA/.test(w.document.querySelector('.meta').textContent));
check('status open for bids', text(w, '.status').includes('Open for bids'));
check('no stray false/null text on the tracker', !/false|null|undefined/.test(w.document.querySelector('main').textContent));
check('8 progress steps, 4 done', w.document.querySelectorAll('.steps li').length === 8 && w.document.querySelectorAll('.steps li.done').length === 4);
w = await openPage('#/track/SAT-NOPE-0000');
check('unknown code shows a clear error', text(w, '.notice.error').some((t) => /No report found/.test(t)));

console.log('Agency console');
w = await openPage('#/agency');
check('demo accounts span every size', ['major city', 'large city', '(city)', 'small town', 'county', 'state'].every((k) => w.document.querySelector('main').textContent.includes(k)));
w = await openPage('#/agency', tokens.staff);
check('console heading', text(w, 'h1')[0] === 'Philadelphia, PA reports', text(w, 'h1')[0]);
w.document.querySelectorAll('.tabs button')[1].click(); await sleep(400);
w.document.querySelector('.queue button').click(); await sleep(500);
check('AI assessment with threshold meter renders', !!w.document.querySelector('.meter'));

// Philadelphia's own $34,000 limit on a report staff must decide on (no photo, so it waits for review).
const fd2 = new FormData();
fd2.append('description', 'Large pothole on Spring Garden Street with cracked asphalt, deep enough that it damaged my tire. It is in the right lane near the bus stop.');
fd2.append('lat', '39.9700'); fd2.append('lng', '-75.1800');
await fetch(`${base}/api/incidents`, { method: 'POST', body: fd2 });
await ctx.jobs.idle();
w = await openPage('#/agency', tokens.staff);
w.document.querySelector('.queue button').click(); await sleep(500);
check("Philadelphia's limit shown under the budget", /Under \$34,000 this is a small order purchase/.test(w.document.querySelector('main').textContent));
const capEl = w.document.querySelector('#cap'); capEl.value = '34000'; capEl.dispatchEvent(new w.Event('input'));
const openBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent === 'Open for bids');
check('Open for bids is off at $34,000, pointing to the city bid sites', openBtn?.disabled && [...w.document.querySelectorAll('.notice a')].some((a) => a.textContent === 'PHLContracts'));
capEl.value = '33999'; capEl.dispatchEvent(new w.Event('input'));
check('and on again just under it', openBtn && !openBtn.disabled);

console.log('Contractor portal');
w = await openPage('#/vendor', tokens.vendor);
check('open Philadelphia job listed', text(w, '.rows .meta span').some((t) => t.startsWith('Philadelphia, PA')));
check('job distance shown in miles', text(w, '.rows .meta span').some((t) => /^\d+(\.\d)? mi from your base$/.test(t)), text(w, '.rows .meta span').join(' | ').slice(0, 200));
w = await openPage('#/vendor');
check('registration has state and base pickers', !!w.document.querySelector('#vc-state') && !!w.document.querySelector('#vc-place'));
check('travel distance asked in miles', w.document.querySelector('label[for=vr]')?.textContent === 'How far will you travel (miles)?' && w.document.querySelector('#vr').value === '15', w.document.querySelector('label[for=vr]')?.textContent);

// Subcontractors on an awarded contract, then the payout and the Stripe estimate.
const j = async (method, url, token, json) => (await fetch(`${base}${url}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: json ? JSON.stringify(json) : undefined })).json();
const opp = (await j('GET', '/api/vendor/opportunities', tokens.vendor)).opportunities.find((o) => o.jurisdiction === 'Philadelphia, PA');
await j('POST', `/api/bid-requests/${opp.id}/bids`, tokens.vendor, { amount_cents: 500000, days: 4 });
const active = (await j('GET', '/api/agency/incidents?bucket=active', tokens.staff)).incidents.find((i) => i.code === code);
const bidId = (await j('GET', `/api/agency/incidents/${active.id}`, tokens.staff)).bids[0].id;
const { contractId } = await j('POST', `/api/bids/${bidId}/accept`, tokens.staff, {});
await j('POST', `/api/contracts/${contractId}/subcontracts`, tokens.vendor, { name: 'Ridge Ave Concrete', amount_cents: 100000 });
w = await openPage('#/vendor', tokens.vendor);
[...w.document.querySelectorAll('.tabs button')].find((b) => b.textContent === 'My contracts').click(); await sleep(500);
const mc = w.document.querySelector('main').textContent;
check('contract lists the subcontractor and what the prime keeps', /Ridge Ave Concrete: \$1,000\.00/.test(mc) && /You keep\$3,950\.00/.test(mc) && /The agency pays you\$5,000\.00/.test(mc), mc.slice(0, 300));
check('subcontractor form offered before work is done', !!w.document.querySelector(`#sn${contractId}`) && [...w.document.querySelectorAll('button')].some((b) => b.textContent === 'Remove'));
check('work can be marked complete without any funding step', [...w.document.querySelectorAll('button')].some((b) => b.textContent === 'Mark work complete') && !/fund/i.test(mc));
await j('POST', `/api/contracts/${contractId}/complete`, tokens.vendor, { note: 'Patched' });
await j('POST', `/api/contracts/${contractId}/approve`, tokens.staff);
w = await openPage('#/agency', tokens.staff);
[...w.document.querySelectorAll('.tabs button')].find((b) => b.textContent.startsWith('In progress')).click(); await sleep(400);
[...w.document.querySelectorAll('.queue button')].find((b) => b.textContent.startsWith('Pothole')).click(); await sleep(500);
const payRefEl = w.document.querySelector('#payref');
check('after approval the agency records its own payment to the contractor', !!payRefEl && [...w.document.querySelectorAll('button')].some((b) => b.textContent === 'Record payment to contractor'));
payRefEl.value = 'CHK-004512';
[...w.document.querySelectorAll('button')].find((b) => b.textContent === 'Record payment to contractor').click(); await sleep(700);
w = await openPage('#/vendor', tokens.vendor);
[...w.document.querySelectorAll('.tabs button')].find((b) => b.textContent === 'My contracts').click(); await sleep(500);
const payBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent === 'Pay fee (test mode)');
check('contractor sees the 1% fee billed and can pay it', !!payBtn && /SAT\.ai's fee of \$50\.00 is due/.test(w.document.querySelector('main').textContent));
payBtn?.click(); await sleep(600);
w = await openPage('#/agency', tokens.staff);
[...w.document.querySelectorAll('.tabs button')].find((b) => b.textContent.startsWith('Closed')).click(); await sleep(400);
[...w.document.querySelectorAll('.queue button')].find((b) => b.textContent.startsWith('Pothole')).click(); await sleep(500);
const ac = w.document.querySelector('main').textContent;
check('agency sees what it pays and who the subcontractor is', /You pay the contractor\$5,000\.00/.test(ac) && /Subcontractor Ridge Ave Concrete, paid by the contractor\$1,000\.00/.test(ac) && /Your payment reference: CHK-004512/.test(ac), ac.slice(0, 300));

console.log('Admin');
w = await openPage('#/agency', tokens.admin);
check('admin ledger shows coverage', /Smaller cities and towns/.test(w.document.querySelector('.money').textContent));
const adm = w.document.querySelector('main').textContent;
check('Stripe cost estimate with a net figure', /Stripe costs, estimated/.test(adm) && /Net to SAT\.ai/.test(adm) && w.document.querySelectorAll('h2 + .money, .money').length >= 2);
check('ledger shows the fee paid and what agencies paid contractors', /Platform fee paid/.test(adm) && /Agencies paid contractors \(recorded\)\$5,000\.00/.test(adm) && /Fees paid to SAT\.ai \(1%\)\$50\.00/.test(adm), adm.slice(0, 400));
check('no stray false/null text on the admin page', !/\bfalse\b|\bnull\b|undefined|NaN/.test(adm));

server.close();
console.log(`\n${pass} checks passed`);
if (errors.length) { console.log('\nPROBLEMS:\n' + errors.join('\n')); process.exit(1); }
process.exit(0);
