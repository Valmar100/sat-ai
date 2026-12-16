#!/usr/bin/env python3
"""Makes a tiny TIGER/Line-format fixture for tests (test/fixtures/tiger), from a slice of the City
of Chicago street file (MIT). Roads get TIGER fields (MTFCC, RTTYP, FULLNAME); the water, park and
county shapes are simple rectangles near the real places, for tests only, never for the map."""
import json, os, sys, zipfile, io
import shapefile
from shapely.geometry import shape, box
src, out = sys.argv[1], sys.argv[2]
B = box(-87.64, 41.87, -87.61, 41.89)          # the Loop and Grant Park
MT = {'1': ('S1100', 'I'), '2': ('S1400', 'S'), '3': ('S1400', 'C'), '4': ('S1400', 'M'), '9': ('S1630', 'M')}
def zipshp(path, build):
    shp, shx, dbf = io.BytesIO(), io.BytesIO(), io.BytesIO()
    w = shapefile.Writer(shp=shp, shx=shx, dbf=dbf); build(w); w.close()
    with zipfile.ZipFile(path, 'w') as z:
        base = os.path.basename(path)[:-4]
        for ext, b in (('shp', shp), ('shx', shx), ('dbf', dbf)): z.writestr(f'{base}.{ext}', b.getvalue())
feats = [f for f in json.load(open(src))['features'] if f['geometry'] and f['properties'].get('CLASS') in MT and shape(f['geometry']).intersects(B)]
def roads(w):
    w.field('LINEARID', 'C', 22); w.field('FULLNAME', 'C', 100); w.field('RTTYP', 'C', 1); w.field('MTFCC', 'C', 5)
    for i, f in enumerate(feats):
        p = f['properties']; m, r = MT[p['CLASS']]
        name = ' '.join(x for x in [p.get('PRE_DIR'), (p.get('STREET_NAM') or '').title(), (p.get('STREET_TYP') or '').title()] if x)
        w.line([f['geometry']['coordinates']]); w.record(str(i), name, r, m)
    w.line([[[-87.62, 41.872], [-87.618, 41.872]]]); w.record('x1', 'Lakefront Trail', 'M', 'S1710')   # walkway: must be skipped
    county_line(w)
# A road on a county line is listed in both counties' files, with the same LINEARID: drawn once.
def county_line(w): w.line([[[-87.6260, 41.8752], [-87.6240, 41.8752]]]); w.record('cl1', 'County Line Rd', 'M', 'S1400')
def neighbour_roads(w):
    w.field('LINEARID', 'C', 22); w.field('FULLNAME', 'C', 100); w.field('RTTYP', 'C', 1); w.field('MTFCC', 'C', 5)
    county_line(w)
    w.line([[[-87.6262, 41.8860], [-87.6242, 41.8860]]]); w.record('n1', 'Test Neighbor St', 'M', 'S1400')
def rect(w0, s0, e0, n0): return [[[w0, s0], [w0, n0], [e0, n0], [e0, s0], [w0, s0]]]
def water(w):
    w.field('HYDROID', 'C', 22); w.field('FULLNAME', 'C', 100); w.field('MTFCC', 'C', 5)
    w.poly(rect(-87.612, 41.870, -87.600, 41.890)); w.record('h1', 'Lake Michigan (test shape)', 'H2051')
def arealm(w):
    w.field('MTFCC', 'C', 5); w.field('FULLNAME', 'C', 100)
    w.poly(rect(-87.625, 41.871, -87.617, 41.884)); w.record('K2186', 'Park (test shape)')
    w.poly(rect(-87.639, 41.871, -87.637, 41.873)); w.record('K1231', 'Hospital (test shape, not drawn)')
def county(w):
    w.field('STATEFP', 'C', 2); w.field('COUNTYFP', 'C', 3); w.field('NAME', 'C', 50)
    w.poly(rect(-87.70, 41.80, -87.612, 41.95)); w.record('17', '031', 'Cook (test shape)')
    w.poly(rect(-87.80, 41.80, -87.70, 41.95)); w.record('17', '043', 'DuPage (test shape)')
os.makedirs(os.path.join(out, 'IL'), exist_ok=True)
zipshp(os.path.join(out, 'IL', 'tl_2024_17031_roads.zip'), roads)
zipshp(os.path.join(out, 'IL', 'tl_2024_17043_roads.zip'), neighbour_roads)
zipshp(os.path.join(out, 'IL', 'tl_2024_17031_areawater.zip'), water)
zipshp(os.path.join(out, 'IL', 'tl_2024_17_arealm.zip'), arealm)
zipshp(os.path.join(out, 'cb_2024_us_county_500k.zip'), county)
open(os.path.join(out, 'roads-listing-2024.html'), 'w').write('<a href="tl_2024_17031_roads.zip">tl_2024_17031_roads.zip</a> <a href="tl_2024_17043_roads.zip">tl_2024_17043_roads.zip</a>')
print(len(feats), 'roads in fixture')
