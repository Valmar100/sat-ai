#!/usr/bin/env python3
"""Street-level map tiles for the drawn map, for any US city, from US Census TIGER/Line.

Writes public/basemap/streets/12/{x}/{y}.json: one file per zoom-12 tile (about 10 x 10 km), each
holding that tile's streets (class and name), water areas, parks and other land marks, and the
shoreline-accurate land outline. The browser loads only the tiles in view. index.json lists which
areas have tiles.

Sources (all US Census Bureau, public domain):
  ROADS      TIGER/Line All Roads, per county       tl_{YEAR}_{SSCCC}_roads.zip
  AREAWATER  TIGER/Line Area Hydrography, per county tl_{YEAR}_{SSCCC}_areawater.zip
  AREALM     TIGER/Line Area Landmarks, per state   tl_{YEAR}_{SS}_arealm.zip  (parks, cemeteries, airports)
  COUNTY     Cartographic boundary counties 1:500k  cb_{YEAR}_us_county_500k.zip (clipped to the shoreline)

Usage:
  python3 tools/build_streets.py --states PA                 # downloads to raw/tiger, builds Pennsylvania
  python3 tools/build_streets.py --states PA,NJ,DE --counties 42101,34007   # only some counties
  python3 tools/build_streets.py --states all                # every state, DC and Puerto Rico (hours, ~2-4 GB)
  python3 tools/build_streets.py --raw DIR --no-download ... # use files already in DIR

City street files can be added too (they replace nothing; tiles merge):
  python3 tools/build_streets.py --city chicago.json         # see tools/city-chicago.json for the format

Whole country on GitHub Actions: .github/workflows/streets.yml builds each state in parallel, then
tools/pack_streets.py merges and gzips the tiles for hosting (see README).

Needs: pip install shapely pyshp
"""
import argparse, json, math, os, re, sys, time, urllib.error, urllib.request, zipfile
from collections import defaultdict
import shapefile
from shapely.geometry import shape, box, mapping
from shapely.ops import linemerge

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'basemap', 'streets')
Z = 12
SCALE = 1e5
TIGER = 'https://www2.census.gov/geo/tiger'
STATES = {'AL': '01', 'AK': '02', 'AZ': '04', 'AR': '05', 'CA': '06', 'CO': '08', 'CT': '09', 'DE': '10', 'DC': '11', 'FL': '12', 'GA': '13', 'HI': '15', 'ID': '16', 'IL': '17', 'IN': '18', 'IA': '19', 'KS': '20', 'KY': '21', 'LA': '22', 'ME': '23', 'MD': '24', 'MA': '25', 'MI': '26', 'MN': '27', 'MS': '28', 'MO': '29', 'MT': '30', 'NE': '31', 'NV': '32', 'NH': '33', 'NJ': '34', 'NM': '35', 'NY': '36', 'NC': '37', 'ND': '38', 'OH': '39', 'OK': '40', 'OR': '41', 'PA': '42', 'RI': '44', 'SC': '45', 'SD': '46', 'TN': '47', 'TX': '48', 'UT': '49', 'VT': '50', 'VA': '51', 'WA': '53', 'WV': '54', 'WI': '55', 'WY': '56', 'PR': '72'}

# Road classes used by the map: 1 expressway, 2 main road, 3 secondary road, 4 local street, 5 ramp.
# TIGER: S1100 primary (limited access), S1200 secondary (main highways), S1400 local, S1630 ramp,
# S1640 service drive, S1740 private road. Signed routes on local roads count as main/secondary roads.
def tiger_class(mtfcc, rttyp):
    if mtfcc == 'S1100': return 1
    if mtfcc == 'S1200': return 2
    if mtfcc == 'S1630': return 5
    if mtfcc == 'S1400': return 2 if rttyp in ('U', 'S', 'I') else 3 if rttyp == 'C' else 4
    if mtfcc in ('S1640', 'S1740'): return 4
    return None          # trails, walkways, alleys, parking lots, bike paths: not drawn

# Area landmarks drawn on the map. K218x parks, K2561 golf course, K2582 cemetery, K2451 airport.
def landmark_kind(mtfcc):
    if mtfcc.startswith('K218') or mtfcc == 'K2561': return 'park'
    if mtfcc == 'K2582': return 'cemetery'
    if mtfcc == 'K2451': return 'airport'
    return None

def nice_name(n):
    n = (n or '').strip()
    if not n: return ''
    n = re.sub(r'\bI- ?(\d+)', r'I-\1', n)
    return re.sub(r'\s+', ' ', n)

# ---- tile math (Web Mercator) ----
def tile_xy(lng, lat, z=Z):
    n = 2 ** z; s = math.sin(math.radians(max(-85, min(85, lat))))
    return int((lng + 180) / 360 * n), int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n)

def tile_box(x, y, z=Z, pad=0.0):
    n = 2 ** z
    def lat(yy): return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * yy / n))))
    w = x / n * 360 - 180; e = (x + 1) / n * 360 - 180
    dx = (e - w) * pad; nn = lat(y); ss = lat(y + 1); dy = (nn - ss) * pad
    return box(w - dx, ss - dy, e + dx, nn + dy)

def tiles_for(bounds):
    w, s, e, n = bounds
    x0, y0 = tile_xy(w, n); x1, y1 = tile_xy(e, s)
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]

def enc(coords):
    out = []; px = py = 0
    for i, c in enumerate(coords):
        ix, iy = round(c[0] * SCALE), round(c[1] * SCALE)
        if i == 0: out += [ix, iy]
        elif ix != px or iy != py: out += [ix - px, iy - py]
        else: continue
        px, py = ix, iy
    return out

def parts(g, kind):
    if g.is_empty: return []
    if g.geom_type == kind: return [g]
    if hasattr(g, 'geoms'): return [p for q in g.geoms for p in parts(q, kind)]
    return []

def rings(p):
    out = [enc(p.exterior.coords)] + [enc(r.coords) for r in p.interiors if len(r.coords) >= 4]
    return out if len(out[0]) >= 6 else None

class Tiles:
    """Collects features per tile in memory; flush() merges them into the tile files on disk."""
    def __init__(self):
        self.t = defaultdict(lambda: {'names': {}, 'roads': [], 'water': [], 'parks': [], 'land': [], 'rivers': []})
        self.written = set()     # every tile flushed so far in this run
        self.has_land = set()    # tiles whose file already holds the shoreline outline

    def add_line(self, g, cls, name, layer='roads'):
        for (x, y) in tiles_for(g.bounds):
            tb = tile_box(x, y, pad=0.03)
            clip = g if tb.contains(g) else g.intersection(tb)
            for l in parts(clip, 'LineString'):
                l = l.simplify(0.000005)
                e = enc(l.coords)
                if len(e) < 4: continue
                t = self.t[(x, y)]
                if layer == 'rivers': t['rivers'].append(e); continue
                ix = t['names'].setdefault(name, len(t['names']))
                t['roads'].append([cls, ix, e])

    def add_area(self, g, layer, kind=None, tol=0.00001, only=None):
        if not g.is_valid: g = g.buffer(0)
        for (x, y) in tiles_for(g.bounds):
            if only is not None and (x, y) not in only: continue
            tb = tile_box(x, y, pad=0.01)
            clip = g if tb.contains(g) else g.intersection(tb)
            for p in parts(clip.simplify(tol, preserve_topology=True), 'Polygon'):
                r = rings(p)
                if not r: continue
                self.t[(x, y)][layer].append([kind, r] if kind else r)

    def flush(self, credit):
        for (x, y), t in self.t.items():
            path = os.path.join(OUT, str(Z), str(x), f'{y}.json')
            names = [n for n, _ in sorted(t['names'].items(), key=lambda kv: kv[1])]
            data = {'v': 1, 'scale': SCALE, 'names': names, 'roads': t['roads'], 'water': t['water'], 'parks': t['parks'], 'credits': [credit]}
            if t['land']: data['land'] = t['land']
            if t['rivers']: data['rivers'] = t['rivers']
            if os.path.exists(path):
                with open(path) as f: old = json.load(f)
                shift = len(old['names'])
                old['names'] += names
                old['roads'] += [[c, i + shift, e] for c, i, e in data['roads']]
                for k in ('water', 'parks', 'land', 'rivers'):
                    if data.get(k): old[k] = old.get(k, []) + data[k]
                old['credits'] = sorted(set(old.get('credits', [])) | {credit})
                data = old
            if data.get('land'): self.has_land.add((x, y))
            self.written.add((x, y))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'w') as f: json.dump(data, f, separators=(',', ':'))
        n = len(self.t); self.t.clear(); return n

class Rejected(Exception): pass

def fetch(url, dest, download, optional=False, alternates=()):
    """Download url to dest (kept for re-runs). census.gov's firewall refuses a few files outright
    ("Request Rejected", the same every time); then the alternates are tried in order: the same file
    on ftp2.census.gov, then the same county from a neighbouring year's release."""
    if os.path.exists(dest): return dest
    if not download:
        if optional: print(f'  (no {os.path.basename(dest)}: skipping that layer)'); return None
        raise SystemExit(f'missing {dest} (run without --no-download, or download {url})')
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tried = []
    for u in [url, *alternates]:
        try:
            get(u, dest)
            if u != url: print(f'  used {u}', flush=True)
            return dest
        except Rejected as e:
            tried.append(u); print(f'  refused: {u}', flush=True)
        except urllib.error.HTTPError as e:
            if e.code != 404: raise
            tried.append(u)
            if u == url and optional and not alternates: print(f'  (not published: {os.path.basename(dest)})'); return None
    if optional: print(f'  (could not get {os.path.basename(dest)}: skipping that layer)'); return None
    raise SystemExit(f'could not download {os.path.basename(dest)}; tried {tried}')

def mirrors(url, year):
    """ftp2.census.gov copy of a www2 URL, then the neighbouring years' releases of the same file."""
    ftp = url.replace('https://www2.census.gov/', 'https://ftp2.census.gov/')
    out = [ftp]
    for other in (int(year) + 1, int(year) - 1):
        alt = url.replace(f'TIGER{year}', f'TIGER{other}').replace(f'tl_{year}_', f'tl_{other}_')
        out += [alt, alt.replace('https://www2.census.gov/', 'https://ftp2.census.gov/')]
    return out

def get(url, dest):
    print('  downloading', url, flush=True)
    req = urllib.request.Request(url, headers={'User-Agent': 'SAT.ai basemap builder (https://github.com/Valmar100/sat-ai)'})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=300) as r, open(dest + '.part', 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b: break
                    f.write(b)
            if dest.endswith('.zip') and not zipfile.is_zipfile(dest + '.part'):
                with open(dest + '.part', 'rb') as f: head = f.read(200)
                os.remove(dest + '.part')
                if b'Request Rejected' in head: raise Rejected(url)
                raise ConnectionError(f'got a web page, not a zip file ({head[:60]!r})')   # busy: try again
            os.replace(dest + '.part', dest)
            return
        except urllib.error.HTTPError as e:
            if e.code == 404 or attempt == 5: raise
            print(f'  retry {attempt + 1} after HTTP {e.code}', flush=True); time.sleep(min(300, 15 * 2 ** attempt))
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if attempt == 5: raise
            print(f'  retry {attempt + 1} after {e}', flush=True); time.sleep(min(300, 15 * 2 ** attempt))

def county_codes(year, fips, raw, download):
    listing = os.path.join(raw, f'roads-listing-{year}.html')
    if not download and not os.path.exists(listing):
        # No listing saved: use the county road files that are in the folder.
        html = ' '.join(os.listdir(raw)) + ' ' + ' '.join(f for d in os.listdir(raw) if os.path.isdir(os.path.join(raw, d)) for f in os.listdir(os.path.join(raw, d)))
        return sorted(set(re.findall(rf'tl_{year}_({fips}\d{{3}})_roads\.zip', html)))
    fetch(f'{TIGER}/TIGER{year}/ROADS/', listing, download)
    with open(listing) as f: html = f.read()
    return sorted(set(re.findall(rf'tl_{year}_({fips}\d{{3}})_roads\.zip', html)))

def shapes(path):
    r = shapefile.Reader(path)
    fields = [f[0] for f in r.fields[1:]]
    for sr in r.iterShapeRecords():
        if not sr.shape.points: continue
        yield dict(zip(fields, sr.record)), shape(sr.shape.__geo_interface__)

def build_tiger(args):
    states = list(STATES) if args.states == 'all' else [s.strip().upper() for s in args.states.split(',')]
    only = set(args.counties.split(',')) if args.counties else None
    raw = args.raw; y = args.year; credit = 'US Census Bureau TIGER/Line'
    counties_zip = fetch(f'{TIGER}/GENZ{y}/shp/cb_{y}_us_county_500k.zip', os.path.join(raw, f'cb_{y}_us_county_500k.zip'), args.download, optional=True)
    land = defaultdict(list)
    for rec, g in shapes(counties_zip) if counties_zip else []:
        land[rec['STATEFP'] + rec['COUNTYFP']].append(g)
    all_land = [g for gs in land.values() for g in gs]
    tiles = Tiles(); covered = {}   # county -> bounds of its roads, used when the county outline is missing
    seen = set()                    # TIGER LINEARIDs already drawn: roads on a county line are in both counties' files
    skipped = []                    # counties whose files could not be downloaded at all
    for st in states:
        fips = STATES[st]
        codes = [c for c in county_codes(y, fips, raw, args.download) if not only or c in only]
        print(f'{st}: {len(codes)} counties', flush=True)
        for c in codes:
            u = f'{TIGER}/TIGER{y}/ROADS/tl_{y}_{c}_roads.zip'
            try:
                roads = fetch(u, os.path.join(raw, st, f'tl_{y}_{c}_roads.zip'), args.download, alternates=mirrors(u, y))
            except SystemExit as e:
                if not args.download: raise
                print(f'  WARNING: skipping county {c}: {e}', flush=True); skipped.append(c); continue
            # Census roads come block by block; joining each street's pieces gives the map room for names.
            n = 0; groups = defaultdict(list)
            for rec, g in shapes(roads):
                cb = covered.get(c); b = g.bounds
                covered[c] = b if not cb else (min(cb[0], b[0]), min(cb[1], b[1]), max(cb[2], b[2]), max(cb[3], b[3]))
                cls = tiger_class(rec.get('MTFCC', ''), rec.get('RTTYP', ''))
                if cls is None: continue
                lid = rec.get('LINEARID')
                if lid:
                    if lid in seen: continue
                    seen.add(lid)
                groups[(cls, nice_name(rec.get('FULLNAME')))] += parts(g, 'LineString')
                n += 1
            for (cls, name), ls in groups.items():
                for l in (parts(linemerge(ls), 'LineString') if name else ls): tiles.add_line(l, cls, name)
            u = f'{TIGER}/TIGER{y}/AREAWATER/tl_{y}_{c}_areawater.zip'
            water = fetch(u, os.path.join(raw, st, f'tl_{y}_{c}_areawater.zip'), args.download, optional=True, alternates=mirrors(u, y))
            for rec, g in shapes(water) if water else []:
                if g.area > 2e-8: tiles.add_area(g, 'water')
            print(f'  {c}: {n} roads, {tiles.flush(credit)} tiles', flush=True)   # flushed per county to keep memory low
        u = f'{TIGER}/TIGER{y}/AREALM/tl_{y}_{fips}_arealm.zip'
        lm = fetch(u, os.path.join(raw, st, f'tl_{y}_{fips}_arealm.zip'), args.download, optional=True, alternates=mirrors(u, y))
        area = [g for c in codes for g in land.get(c, [])] or [box(*covered[c]) for c in codes if c in covered]
        for rec, g in shapes(lm) if lm else []:
            kind = landmark_kind(rec.get('MTFCC', ''))
            if kind and (not only or any(g.intersects(a) for a in area)):
                tiles.add_area(g, 'parks', kind)
        # Shoreline-accurate land for every tile built, from every county touching it (also across
        # state lines and rivers), so a neighbour's shore is never drawn as water.
        tiles.flush(credit)
        built = tiles.written - tiles.has_land
        if built and all_land:
            xs = [k[0] for k in built]; ys = [k[1] for k in built]
            w, _, _, n = tile_box(min(xs), min(ys)).bounds; _, s_, e, _ = tile_box(max(xs), max(ys)).bounds
            reach = box(w, s_, e, n)
            for g in all_land:
                if g.intersects(reach): tiles.add_area(g, 'land', tol=0.00003, only=built)
            tiles.has_land |= built
        print(f'  wrote {tiles.flush(credit)} tiles', flush=True)
    if skipped:
        with open(os.path.join(OUT, f'skipped-{"-".join(states) if len(states) < 4 else "all"}.txt'), 'w') as f: f.write('\n'.join(skipped) + '\n')
        print(f'WARNING: {len(skipped)} counties skipped: {", ".join(skipped)}', flush=True)

def build_city(spec_path):
    """A city's own street file, e.g. City of Chicago street centerlines (see tools/city-chicago.json)."""
    with open(spec_path) as f: spec = json.load(f)
    base = os.path.dirname(os.path.abspath(spec_path))
    with open(os.path.join(base, spec['streets'])) as f: feats = json.load(f)['features']
    cmap = {str(k): v for k, v in spec['class_map'].items()}
    tiles = Tiles(); groups = defaultdict(list); rivers = []
    for ft in feats:
        p = ft['properties']; c = str(p.get(spec['class_field']))
        if not ft['geometry']: continue
        if c in spec.get('river_classes', []): rivers += parts(shape(ft['geometry']), 'LineString'); continue
        cls = cmap.get(c)
        if not cls: continue
        name = ' '.join(fix_case(str(p.get(k))) for k in spec['name_fields'] if p.get(k) not in (None, '', 'None')).strip()
        groups[(cls, name)] += parts(shape(ft['geometry']), 'LineString')
    for (cls, name), ls in groups.items():
        for l in parts(linemerge(ls), 'LineString'): tiles.add_line(l, cls, name)
    for l in parts(linemerge(rivers), 'LineString'): tiles.add_line(l, 0, '', layer='rivers')
    clip = box(*spec['bounds'])
    for wf in spec.get('water', []):
        with open(os.path.join(base, wf)) as f: d = json.load(f)
        geoms = d['geometries'][0]['coordinates'] if d.get('type') == 'GeometryCollection' else [ft['geometry']['coordinates'] for ft in d['features']]
        for coords in geoms:
            xs = [q[0] for q in coords[0]]; ys = [q[1] for q in coords[0]]
            if not box(min(xs), min(ys), max(xs), max(ys)).intersects(clip): continue
            g = shape({'type': 'Polygon', 'coordinates': coords})
            tiles.add_area(g.intersection(clip), 'water', tol=0.00003)
    print('city tiles:', tiles.flush(spec['credit']))

SMALL = {'OF', 'THE', 'AND', 'DE', 'LA'}
def fix_case(s):
    if not s or s in ('N', 'S', 'E', 'W'): return s
    out = []
    for w in s.split():
        if w in SMALL: out.append(w.lower())
        elif w[:1].isdigit(): out.append(w.lower())
        elif len(w) > 3 and w.lower().startswith('mc'): out.append('Mc' + w[2:].capitalize())
        else: out.append(w.capitalize())
    return ' '.join(out)

def write_index():
    from pack_streets import tile_files, write_index as pack_index
    keys = []; credits = set(); size = 0
    for x, y, p in tile_files(OUT):
        keys.append((x, y)); size += os.path.getsize(p)
        with open(p) as f: credits |= set(json.load(f).get('credits', []))
    idx = pack_index(OUT, keys, credits, False, size)
    print(f'index.json: {idx["tiles"]} tiles in {len(idx["coverage8"])} zoom-8 areas')

if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--states', help='comma-separated postal codes, or "all"')
    ap.add_argument('--counties', help='only these 5-digit county FIPS codes')
    ap.add_argument('--year', default='2024')
    ap.add_argument('--raw', default=os.path.join(HERE, '..', 'raw', 'tiger'))
    ap.add_argument('--no-download', dest='download', action='store_false')
    ap.add_argument('--city', action='append', default=[], help='city street spec JSON (repeatable)')
    ap.add_argument('--clean', action='store_true', help='delete existing tiles first')
    ap.add_argument('--out', help='output folder (default public/basemap/streets)')
    a = ap.parse_args()
    if a.out: OUT = a.out
    if a.clean and os.path.isdir(OUT):
        import shutil; shutil.rmtree(OUT)
    os.makedirs(OUT, exist_ok=True)
    if a.states: build_tiger(a)
    for c in a.city: build_city(c)
    write_index()
