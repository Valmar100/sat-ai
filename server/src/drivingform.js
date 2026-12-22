import { DRIVING_CATEGORIES } from './ai.js';
import { validateReporter } from './crimeform.js';

// Drivers report: dangerous driving, DUI, wrong-way driving and crashes seen on city streets or highways.
// Pure, so the in-browser preview uses it too.
//
// Safety comes first, so three things stop the form and point to 911 or to pulling over:
//  - the driver is still on the road near you, or anyone is hurt or in danger (call 911);
//  - a crash where anyone is hurt or a vehicle cannot be driven away (call 911: in Pennsylvania, 75 Pa.C.S. 3746
//    requires telling police right away, and an online report does not do that);
//  - the reporter is driving. Holding a phone while driving is against the law in Pennsylvania (75 Pa.C.S. 3316.1)
//    and many other states, so the form is only for someone who has stopped, a passenger, or someone on foot.

export const ROAD_TYPES = {
  local: 'City or town street',
  highway: 'Highway, interstate or expressway',
  toll: 'Toll road or turnpike',
  bridge: 'Bridge or tunnel',
};
export const REPORTER_PLACES = {
  stopped: 'I was driving and have now pulled over or parked',
  passenger: 'I am a passenger',
  not_in_vehicle: 'I was walking, cycling or nearby, not in a vehicle',
};
export const DIRECTIONS = ['northbound', 'southbound', 'eastbound', 'westbound'];

// Suggests a road type from a road name, so people can confirm rather than guess. The person's choice wins.
const TOLL = /\b(turnpike|tpke?|toll ?(road|way)|I-276|northeast extension|expressway authority)\b/i;
const BRIDGE = /\b(bridge|tunnel)\b/i;
const HIGHWAY = /\b(interstate|I-?\s?\d+|expressway|expy|freeway|fwy|parkway|pkwy|beltway|bypass|highway \d+|state route \d+|SR[- ]?\d+|US[- ]?\d+ (expressway|freeway))\b/i;
export function suggestRoadType(road) {
  const r = String(road || '');
  if (!r.trim()) return '';
  if (TOLL.test(r)) return 'toll';
  if (BRIDGE.test(r)) return 'bridge';
  if (HIGHWAY.test(r)) return 'highway';
  return 'local';
}

export const CALL_911_DRIVING = 'If the driver is still on the road near you, or anyone is hurt or in danger, call 911 now. This site cannot send help, and reports here are not watched around the clock.';
export const CALL_911_CRASH = 'If anyone is hurt or a vehicle cannot be driven away, call 911 now. Police must be told right away (in Pennsylvania this is the law), and an online report does not do that.';
export const PULL_OVER = 'Please do not fill this in while driving. Pull over somewhere safe and stop first, or let a passenger send it. Holding a phone while driving is against the law in Pennsylvania and many other states.';

export function validateDrivingForm(b, nowMs = Date.now()) {
  const fail = (status, message, code) => ({ error: { status, message, code } });
  if (b.happening_now !== 'no') return fail(422, CALL_911_DRIVING, 'call_911');
  if (!REPORTER_PLACES[b.reporter_place]) return fail(422, PULL_OVER, 'pull_over');
  if (!DRIVING_CATEGORIES.includes(b.driving_type)) return fail(400, 'Choose what you saw');
  if (b.driving_type === 'crash') {
    if (b.injuries !== 'no' || b.towing !== 'no') return fail(422, CALL_911_CRASH, 'call_911');
  }
  if (!ROAD_TYPES[b.road_type]) return fail(400, 'Choose what kind of road it was');
  const occurred = Date.parse(b.occurred_at || '');
  if (!Number.isFinite(occurred)) return fail(400, 'Enter when it happened');
  if (occurred > nowMs + 10 * 60 * 1000) return fail(400, 'The time it happened cannot be in the future');
  const clip = (v, n) => String(v || '').trim().slice(0, n) || null;
  const plate = String(b.plate || '').toUpperCase().replace(/[^A-Z0-9 -]/g, '').trim().slice(0, 12) || null;
  const plateState = /^[A-Za-z]{2}$/.test(String(b.plate_state || '').trim()) ? String(b.plate_state).trim().toUpperCase() : null;
  const direction = DIRECTIONS.includes(b.direction) ? b.direction : null;
  const who = validateReporter(b);
  if (who.error) return who;
  const { reportType, contact, email, relationship, signature } = who.value;
  return {
    value: {
      // Stored with the incident like a crime form, so the evidence file, tracker and police console reuse it.
      crime: {
        form: 'driving', type: b.driving_type, report_type: reportType, relationship, signature,
        occurred_at: new Date(occurred).toISOString(), attested_at: new Date(nowMs).toISOString(),
        road_type: b.road_type, road: clip(b.road, 120), direction,
        vehicle: clip(b.vehicle, 300), plate, plate_state: plateState, transit_vehicle: b.transit_vehicle === 'yes',
        reporter_place: b.reporter_place,
        crash: b.driving_type === 'crash' ? { injuries: 'no', towing: 'no' } : null,
      },
      contact, email,
    },
  };
}
