"""Builds server/geodata/places.json and server/geodata/us-states.json.

Inputs (download into one folder, then run: python3 -I tools/build_places.py <folder>):
  us_cities.csv   https://github.com/kelvins/US-Cities-Database (csv/us_cities.csv), MIT
  top1k.csv       https://github.com/plotly/datasets (us-cities-top-1k.csv), MIT
  us-states.json  https://github.com/PublicaMundi/MappingAPI (data/geojson/us-states.json),
                  derived from US Census Bureau state boundaries

What it does:
  * keeps the 50 states plus DC
  * attaches populations to the ~1,000 largest cities and assigns a size tier:
      metro >= 500k, large >= 100k, mid (the rest of the top 1,000, roughly 37k-100k),
      town = every other place (population unknown in these sources)
  * adds top-1,000 cities missing from the place list (it is built from postal names)
  * drops postal names that sit inside a larger city of the same state (neighborhoods such as
    a borough's own postal name) so they do not steal reports from the city that serves them
  * derives one county record per (state, county) from member places
"""
import csv, json, math, re, sys, collections, os

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'geodata')

rows = list(csv.DictReader(open(os.path.join(SRC, 'us_cities.csv'), encoding='utf-8')))
top = list(csv.DictReader(open(os.path.join(SRC, 'top1k.csv'), encoding='utf-8')))
geo = json.load(open(os.path.join(SRC, 'us-states.json'), encoding='utf-8'))

names = {r['STATE_CODE']: r['STATE_NAME'] for r in rows}
KEEP = {c for c in names if c != 'PR'}            # 50 states + DC
assert len(KEEP) == 51, len(KEEP)
code_of = {v: k for k, v in names.items()}

def km(a, b, c, d):
    p = math.pi / 180
    x = math.sin((c - a) * p / 2) ** 2 + math.cos(a * p) * math.cos(c * p) * math.sin((d - b) * p / 2) ** 2
    return 12742 * math.asin(math.sqrt(x))

def norm(s):
    s = s.lower().replace('’', "'")
    s = re.sub(r'\bst\.?\s', 'saint ', s)
    s = re.sub(r'\bft\.?\s', 'fort ', s)
    s = re.sub(r'\bmt\.?\s', 'mount ', s)
    s = re.sub(r"[^a-z0-9 ]", '', s)
    s = re.sub(r'\s+(city|town|village|borough)$', '', s.strip())
    return re.sub(r'\s+', ' ', s).strip()

def radius_for(pop):
    # Rough built-up radius: larger cities are denser. Clamped to keep circles sane.
    if not pop:
        return 5.0
    density = 600 * (pop / 50000) ** 0.45
    return round(max(2.5, min(25.0, math.sqrt(pop / (math.pi * density)))), 2)

def size_for(pop):
    if not pop:
        return 'town'
    return 'metro' if pop >= 500000 else 'large' if pop >= 100000 else 'mid'

places = []
for r in rows:
    if r['STATE_CODE'] not in KEEP:
        continue
    places.append({'state': r['STATE_CODE'], 'name': r['CITY'].strip(), 'county': (r['COUNTY'] or '').strip() or r['CITY'].strip(),
                   'lat': float(r['LATITUDE']), 'lng': float(r['LONGITUDE']), 'pop': 0})

by_key = collections.defaultdict(list)
for p in places:
    by_key[(p['state'], norm(p['name']))].append(p)

added = matched = 0
for t in top:
    st = code_of.get(t['State'])
    if st not in KEEP:
        continue
    lat, lng, pop = float(t['lat']), float(t['lon']), int(t['Population'])
    cands = []
    for variant in {t['City'], re.split(r'[-/]', t['City'])[0]}:
        cands += by_key.get((st, norm(variant)), [])
    cands = [c for c in cands if km(lat, lng, c['lat'], c['lng']) < 30]
    if cands:
        c = min(cands, key=lambda c: km(lat, lng, c['lat'], c['lng']))
        if c['pop'] and c['pop'] >= pop:
            continue
        c.update(pop=pop, lat=lat, lng=lng)
        if norm(c['name']) != norm(t['City']) and '-' not in t['City'] and '/' not in t['City']:
            c['name'] = t['City']
        matched += 1
    else:
        same = [p for p in places if p['state'] == st]
        near = min(same, key=lambda p: km(lat, lng, p['lat'], p['lng']))
        name = re.sub(r'\s+(city)$', '', t['City']) if t['City'].endswith(' City') and t['City'] not in ('Oklahoma City', 'Kansas City', 'Carson City', 'Salt Lake City', 'Jersey City', 'New York City', 'Rapid City', 'Iowa City', 'Bay City', 'Union City', 'Daly City', 'Bossier City', 'Ellicott City', 'Panama City', 'Texas City', 'Lake Havasu City', 'Johnson City', 'Bullhead City', 'Redwood City', 'Culver City', 'Foster City', 'National City', 'Suisun City', 'Yuba City', 'Dodge City', 'Garden City', 'Junction City', 'Traverse City', 'Ocean City', 'Atlantic City', 'Michigan City', 'Siloam Springs') else t['City']
        places.append({'state': st, 'name': name, 'county': near['county'], 'lat': lat, 'lng': lng, 'pop': pop})
        added += 1

for p in places:
    p['size'] = size_for(p['pop'])
    p['r'] = radius_for(p['pop'])

# Counties come from every place (including ones dropped below) so rural coverage stays complete.
county_members = collections.defaultdict(list)
for p in places:
    county_members[(p['state'], p['county'])].append(p)

# Drop postal names inside a bigger same-state city.
populated = collections.defaultdict(list)
for p in places:
    if p['pop']:
        populated[p['state']].append(p)
kept, dropped = [], 0
for p in places:
    # Inside a bigger city, or a same-name postal spillover of one (e.g. Houston's Fort Bend County ZIPs).
    if not p['pop'] and any(km(p['lat'], p['lng'], c['lat'], c['lng']) <= (3 if norm(c['name']) == norm(p['name']) else 0.85) * c['r'] for c in populated[p['state']]):
        dropped += 1
        continue
    kept.append(p)

# Collapse exact duplicates (same state, name and county within 5 km).
seen, final = [], []
for p in sorted(kept, key=lambda p: (-p['pop'], p['state'], p['name'])):
    if any(q['state'] == p['state'] and q['name'] == p['name'] and q['county'] == p['county'] and km(p['lat'], p['lng'], q['lat'], q['lng']) < 5 for q in seen):
        continue
    seen.append(p)
    final.append(p)

states = sorted(KEEP, key=lambda c: names[c])
sidx = {c: i for i, c in enumerate(states)}
counties = sorted(county_members, key=lambda k: (sidx[k[0]], k[1]))
cidx = {k: i for i, k in enumerate(counties)}
county_rows = []
for (st, name) in counties:
    m = county_members[(st, name)]
    lat = sum(p['lat'] for p in m) / len(m)
    lng = sum(p['lng'] for p in m) / len(m)
    spread = max(km(lat, lng, p['lat'], p['lng']) for p in m)
    county_rows.append([sidx[st], name, round(lat, 4), round(lng, 4), round(max(10, min(120, spread + 10)), 1)])

RANK = {'metro': 0, 'large': 1, 'mid': 2, 'town': 3}
final.sort(key=lambda p: (sidx[p['state']], RANK[p['size']], -p['pop'], p['name']))
place_rows = [[sidx[p['state']], cidx[(p['state'], p['county'])], p['name'], round(p['lat'], 4), round(p['lng'], 4), p['pop']] for p in final]

# State borders, coordinates rounded to ~10 m.
polys = {}
for f in geo['features']:
    code = code_of.get(f['properties']['name'])
    if code not in KEEP:
        continue
    g = f['geometry']
    parts = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    polys[code] = [[[[round(x, 4), round(y, 4)] for x, y in ring] for ring in poly] for poly in parts]
missing = KEEP - set(polys)
assert not missing, missing

os.makedirs(OUT, exist_ok=True)
json.dump({'version': 1, 'note': 'see SOURCES.md', 'states': [[c, names[c]] for c in states], 'counties': county_rows,
           'places': place_rows}, open(os.path.join(OUT, 'places.json'), 'w'), separators=(',', ':'))
json.dump(polys, open(os.path.join(OUT, 'us-states.json'), 'w'), separators=(',', ':'))

tiers = collections.Counter(p['size'] for p in final)
print(f"states {len(states)}  counties {len(county_rows)}  places {len(final)}  tiers {dict(tiers)}")
print(f"top-1000 matched {matched}, added {added}; neighborhood names dropped {dropped}")
print('bytes', os.path.getsize(os.path.join(OUT, 'places.json')), os.path.getsize(os.path.join(OUT, 'us-states.json')))
