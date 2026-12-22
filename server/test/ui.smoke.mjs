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
console.log('Drivers report');
w = await openPage('#/drivers');
check('nav has a separate Drivers report link', [...w.document.querySelectorAll('header nav a')].some((a) => a.textContent === 'Drivers report' && a.getAttribute('href') === '#/drivers'));
const dRest = w.document.querySelector('#d-type').closest('div[hidden]');
const dRadio = async (name, value) => { const el = w.document.querySelector(`input[name="${name}"][value="${value}"]`); el.checked = true; el.dispatchEvent(new w.Event('change')); await sleep(100); };
check('form hidden until the safety questions are answered', !!dRest && dRest.hidden);
await dRadio('rplace', 'driving');
check('"I am driving" asks to pull over and keeps the form hidden', /don\u2019t use your phone while driving/.test(w.document.querySelector('.call911')?.textContent || '') && dRest.hidden);
await dRadio('rplace', 'passenger');
await dRadio('dnow', 'yes');
check('driver still near or anyone hurt shows call 911 with a tel: link', /Call 911 now/.test(w.document.querySelector('.call911')?.textContent || '') && !!w.document.querySelector('.call911 a[href="tel:911"]') && dRest.hidden);
await dRadio('dnow', 'no');
check('"no" shows the form', !dRest.hidden && !w.document.querySelector('.call911'));
await choose(w, '#d-type', 'crash');
await dRadio('hurt', 'yes');
check('crash with someone hurt shows call 911', /Call 911 now/.test(w.document.querySelector('.call911')?.textContent || ''));
await dRadio('hurt', 'no'); await dRadio('tow', 'no');
check('crash with no one hurt and no tow can go on', !w.document.querySelector('.call911'));
await choose(w, '#d-type', 'impaired_driving');
const roadIn = w.document.querySelector('#d-road'); roadIn.value = 'I-95 northbound near exit 22'; roadIn.dispatchEvent(new w.Event('input')); await sleep(50);
check('typing I-95 suggests a highway', w.document.querySelector('#d-roadtype').value === 'highway');
await choose(w, '#dloc-state', 'PA');
const dPhl = [...w.document.querySelectorAll('#dloc-place option')].find((o) => o.textContent === 'Philadelphia');
await choose(w, '#dloc-place', dPhl.value);
w.document.querySelector('#d-desc').value = 'A car drifted across two lanes at high speed and nearly hit the median wall several times.';
w.document.querySelector('#d-plate').value = 'abc 1234';
await dRadio('drtype', 'anonymous');
w.document.querySelector('#d-attest').checked = true;
w.document.querySelector('form button[type=submit]').click(); await sleep(400); await ctx.jobs.idle(); await sleep(300);
w.dispatchEvent(new w.Event('hashchange')); await sleep(500);
const dMain = w.document.querySelector('main').textContent;
check('tracker: matched to the police for that road (State Police Troop K, saved with its phone)', /Matched to the police for that road/.test(dMain) && /Troop K/.test(dMain) && /215-452-5216/.test(dMain), dMain.slice(0, 300));
const dEv = w.document.querySelector('a[href^="#/evidence/"]');
w.location.hash = dEv.getAttribute('href').slice(1); await sleep(600);
check('evidence file lists the road and plate', /Drivers report/.test(w.document.querySelector('.facts').textContent) && /ABC 1234/.test(w.document.querySelector('.facts').textContent));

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

console.log('Contractor portal');
w = await openPage('#/vendor', tokens.vendor);
check('open Philadelphia job listed', text(w, '.rows .meta span').some((t) => t.startsWith('Philadelphia, PA')));
check('job distance shown in miles', text(w, '.rows .meta span').some((t) => /^\d+(\.\d)? mi from your base$/.test(t)), text(w, '.rows .meta span').join(' | ').slice(0, 200));
w = await openPage('#/vendor');
check('registration has state and base pickers', !!w.document.querySelector('#vc-state') && !!w.document.querySelector('#vc-place'));
check('travel distance asked in miles', w.document.querySelector('label[for=vr]')?.textContent === 'How far will you travel (miles)?' && w.document.querySelector('#vr').value === '15', w.document.querySelector('label[for=vr]')?.textContent);

console.log('Admin');
w = await openPage('#/agency', tokens.admin);
check('admin ledger shows coverage', /Smaller cities and towns/.test(w.document.querySelector('.money').textContent));

server.close();
console.log(`\n${pass} checks passed`);
if (errors.length) { console.log('\nPROBLEMS:\n' + errors.join('\n')); process.exit(1); }
process.exit(0);
