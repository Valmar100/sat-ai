#!/usr/bin/env python3
"""Builds the drawn map's basemap (public/basemap/*.json) from open data.

national.json  whole-country layers for zooms 3-10: ocean, large lakes, rivers, built-up areas,
               major roads, state borders. Natural Earth (public domain) + lakes from geo-maps
               (derived from OpenStreetMap, ODbL).
Street-level detail is built separately, as tiles, by tools/build_streets.py.

Encoding: each line or ring is a flat list of integers, coordinates scaled (1e5 for Chicago, 1e4
national), first point absolute and the rest as deltas: [x0, y0, dx1, dy1, ...] with x = lng.

Usage: python3 tools/build_basemap.py RAW_DIR   (RAW_DIR holds the downloads listed in SOURCES)
"""
import json, os, sys
from shapely.geometry import shape, box, mapping, Point
from shapely.ops import linemerge, unary_union

RAW = sys.argv[1] if len(sys.argv) > 1 else 'raw'
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'basemap')
# The 50 states and Puerto Rico, as a few boxes so Canada's Arctic coastline doesn't bloat the file.
US_BOX = unary_union([box(-128, 23.5, -65, 50.5), box(-170, 51, -129, 71.5), box(-161, 18.5, -154, 22.5), box(-68, 17.5, -65, 18.7)])
CHI_BOX = box(-88.05, 41.55, -87.35, 42.15)  # Chicago and its lakefront

def load(name):
    with open(os.path.join(RAW, name)) as f:
        return json.load(f)

def enc(coords, scale):
    out = []; px = py = 0
    for i, (x, y) in enumerate(coords):
        ix, iy = round(x * scale), round(y * scale)
        if i == 0: out += [ix, iy]
        else:
            if ix == px and iy == py: continue
            out += [ix - px, iy - py]
        px, py = ix, iy
    return out

def polys(geom):
    if geom.is_empty: return []
    if geom.geom_type == 'Polygon': return [geom]
    if hasattr(geom, 'geoms'): return [p for g in geom.geoms for p in polys(g)]
    return []

def lines(geom):
    if geom.is_empty: return []
    if geom.geom_type == 'LineString': return [geom]
    if hasattr(geom, 'geoms'): return [l for g in geom.geoms for l in lines(g)]
    return []

def poly_rings(p, scale, min_pts=4):
    rings = [enc(p.exterior.coords, scale)] + [enc(r.coords, scale) for r in p.interiors if len(r.coords) >= min_pts]
    return rings if len(rings[0]) >= 6 else None

def area_layer(geoms, clip, tol, scale, min_area=0.0):
    out = []
    for g in geoms:
        g = g.buffer(0) if not g.is_valid else g
        if not g.intersects(clip): continue
        g = g.intersection(clip).simplify(tol, preserve_topology=True)
        for p in polys(g):
            if p.area < min_area: continue
            r = poly_rings(p, scale)
            if r: out.append(r)
    return out

def size(path): return f'{os.path.getsize(path) / 1024:.0f} KB'

def lakes_from_geomaps(clip, min_area):
    gc = load('earth-lakes-10m.geo.json')['geometries'][0]
    out = []
    for coords in gc['coordinates']:
        xs = [c[0] for c in coords[0]]; ys = [c[1] for c in coords[0]]
        b = box(min(xs), min(ys), max(xs), max(ys))
        if not b.intersects(clip): continue
        p = shape({'type': 'Polygon', 'coordinates': coords})
        if p.area >= min_area: out.append(p)
    return out

# Land is drawn on a water background: detailed for the US, rough for the rest of North America.
NA_BOX = box(-180, 5, -50, 75)

def national():
    land = [shape(f['geometry']) for f in load('ne_10m_land.geojson')['features'] if f['geometry']]
    lakes = lakes_from_geomaps(US_BOX, 0.004)          # about 40 km2 and up
    urban = [shape(f['geometry']) for f in load('ne_10m_urban_areas.geojson')['features'] if f['geometry']]
    roads, rivers, states = [], [], []
    for f in load('ne_10m_roads.geojson')['features']:
        p = f['properties']
        if not f['geometry'] or p.get('continent') != 'North America' or p.get('type') not in ('Major Highway', 'Secondary Highway'): continue
        g = shape(f['geometry'])
        if not g.intersects(US_BOX): continue
        cls = 1 if p.get('type') == 'Major Highway' else 2
        g = g.intersection(US_BOX)
        for l in lines(g.simplify(0.004)):
            roads.append([cls, enc(l.coords, 1e4)])
    for f in load('ne_10m_rivers_north_america.geojson')['features'] + load('ne_10m_rivers_lake_centerlines.geojson')['features']:
        if not f['geometry']: continue
        g = shape(f['geometry'])
        if not g.intersects(US_BOX): continue
        rank = f['properties'].get('scalerank') or 10
        if rank > 9: continue
        g = g.intersection(US_BOX)
        for l in lines(g.simplify(0.003)):
            rivers.append([int(rank), enc(l.coords, 1e4)])
    for f in load('ne_10m_admin_1_states_provinces_lines.geojson')['features']:
        if not f['geometry'] or f['properties'].get('ADM0_A3') != 'USA': continue
        for l in lines(shape(f['geometry']).simplify(0.002)):
            states.append(enc(l.coords, 1e4))
    data = {
        'scale': 1e4,
        'land': area_layer(land, US_BOX, 0.006, 1e4, min_area=0.002) + area_layer(land, NA_BOX.difference(US_BOX), 0.04, 1e4, min_area=0.05),
        'water': area_layer(lakes, US_BOX, 0.004, 1e4),
        'urban': area_layer(urban, US_BOX, 0.003, 1e4, min_area=0.0004),
        'roads': roads, 'rivers': rivers, 'states': states,
        'attribution': 'Natural Earth; lakes © OpenStreetMap contributors (geo-maps, ODbL)',
    }
    path = os.path.join(OUT, 'national.json')
    with open(path, 'w') as f: json.dump(data, f, separators=(',', ':'))
    print('national.json', size(path), {k: len(v) for k, v in data.items() if isinstance(v, list)})

# Chicago street classes (City of Chicago CLASS field): 1 expressway, 2 arterial, 3 collector,
# 4 local, 9 ramp. RIV rows are river centerlines. Others (lower levels, runways, alleys) are skipped.
CLASSES = {'1': 1, '2': 2, '3': 3, '4': 4, '5': 4, 'E': 4, 'S': 4, '9': 5}
TYPES = {'AVE': 'Ave', 'ST': 'St', 'BLVD': 'Blvd', 'DR': 'Dr', 'RD': 'Rd', 'PKWY': 'Pkwy', 'PL': 'Pl', 'CT': 'Ct', 'TER': 'Ter', 'EXPY': 'Expy', 'HWY': 'Hwy', 'LN': 'Ln', 'WAY': 'Way', 'SQ': 'Sq', 'PLZ': 'Plaza', 'ROW': 'Row', 'CIR': 'Cir', 'TOLL': 'Tollway'}
SMALL = {'OF', 'THE', 'AND', 'DE', 'LA'}

def nice_name(p):
    n = (p.get('STREET_NAM') or '').strip()
    if not n or n == 'None': return ''
    words = [w if w in ('II', 'III') else (w.lower() if w in SMALL else w.capitalize()) for w in n.split()]
    words = [w if not (w[:1].isdigit()) else w.lower() for w in words]
    words = ['Mc' + w[2:].capitalize() if len(w) > 3 and w.lower().startswith('mc') else w for w in words]
    pre = p.get('PRE_DIR') or ''
    t = TYPES.get((p.get('STREET_TYP') or '').strip(), (p.get('STREET_TYP') or '').strip().capitalize())
    return ' '.join(x for x in [pre, ' '.join(words), t] if x)

def chicago():
    streets = load('Transportation.geojson')['features']
    groups, rivers = {}, []
    for f in streets:
        p = f['properties']; c = p.get('CLASS')
        if c == 'RIV':
            rivers.append(shape(f['geometry'])); continue
        cls = CLASSES.get(c)
        if not cls or not f['geometry']: continue
        groups.setdefault((cls, nice_name(p)), []).extend(lines(shape(f['geometry'])))
    names, name_ix, roads = [''], {'': 0}, []
    for (cls, name), ls in sorted(groups.items()):
        merged = linemerge(ls)
        for l in lines(merged):
            l = l.simplify(0.00001)
            if name not in name_ix: name_ix[name] = len(names); names.append(name)
            roads.append([cls, name_ix[name], enc(l.coords, 1e5)])
    river_lines = [[0, enc(l.simplify(0.00001).coords, 1e5)] for l in lines(linemerge(rivers))]
    lakes = lakes_from_geomaps(CHI_BOX, 0.0000005)
    data = {
        'scale': 1e5, 'bounds': [-87.94, 41.64, -87.52, 42.03], 'detail': list(CHI_BOX.bounds),
        'water': area_layer(lakes, CHI_BOX, 0.00003, 1e5),
        'roads': roads, 'rivers': river_lines, 'names': names,
        'attribution': 'Streets: City of Chicago (MIT); water © OpenStreetMap contributors (geo-maps, ODbL)',
    }
    path = os.path.join(OUT, 'chicago.json')
    with open(path, 'w') as f: json.dump(data, f, separators=(',', ':'))
    print('chicago.json', size(path), {k: len(v) for k, v in data.items() if isinstance(v, list)})

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    national()
