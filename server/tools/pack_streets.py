#!/usr/bin/env python3
"""Merge street-tile folders built by build_streets.py (for example one per state) into one set
ready to host on a CDN.

  python3 tools/pack_streets.py --out site/streets --gzip build/PA build/NJ build/DE ...

Each input folder holds 12/{x}/{y}.json. A tile found in several inputs (one that straddles a state
line) is merged: roads, water, parks and rivers are combined, and the shoreline outline is taken from
the first input that has one (each build already takes it from every county touching the tile).

With --gzip each tile is written gzip-compressed as 12/{x}/{y}.json.gz and index.json says so; the
web client decompresses them itself, so any static host works (GitHub Pages, S3, R2, a CDN).

index.json lists which tiles exist (a 256-bit mask per zoom-8 area), so the map never asks for a
tile that isn't there.
"""
import argparse, gzip, json, os, sys
from collections import defaultdict

Z = 12

def tile_files(root):
    zdir = os.path.join(root, str(Z))
    if not os.path.isdir(zdir): return
    for xd in os.listdir(zdir):
        for fn in os.listdir(os.path.join(zdir, xd)):
            if fn.endswith('.json'): yield int(xd), int(fn[:-5]), os.path.join(zdir, xd, fn)

def merge(a, b):
    shift = len(a['names'])
    a['names'] += b['names']
    a['roads'] += [[c, i + shift, e] for c, i, e in b['roads']]
    for k in ('water', 'parks', 'rivers'):
        if b.get(k): a[k] = a.get(k, []) + b[k]
    if b.get('land') and not a.get('land'): a['land'] = b['land']
    a['credits'] = sorted(set(a.get('credits', [])) | set(b.get('credits', [])))
    return a

def masks(keys):
    """{'cx:cy': 64 hex chars}: bit (y % 16) * 16 + (x % 16) is set when tile (x, y) exists."""
    bits = defaultdict(int)
    for x, y in keys:
        bits[f'{x >> (Z - 8)}:{y >> (Z - 8)}'] |= 1 << ((y & 15) * 16 + (x & 15))
    out = {}
    for k, v in bits.items():
        out[k] = ''.join('%x' % ((v >> (4 * i)) & 15) for i in range(64))
    return out

def write_index(out, keys, credits, gz, total_bytes):
    m = masks(keys)
    idx = {'z': Z, 'coverage8': sorted(m), 'tiles8': dict(sorted(m.items())), 'tiles': len(keys),
           'credits': sorted(credits), 'gzip': gz, 'bytes': total_bytes}
    with open(os.path.join(out, 'index.json'), 'w') as f: json.dump(idx, f, separators=(',', ':'))
    return idx

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('inputs', nargs='+', help='folders built by build_streets.py --out')
    ap.add_argument('--out', required=True)
    ap.add_argument('--gzip', action='store_true')
    a = ap.parse_args()
    where = defaultdict(list)
    for root in a.inputs:
        for x, y, p in tile_files(root): where[(x, y)].append(p)
    print(f'{len(where)} tiles from {len(a.inputs)} folders ({sum(len(v) > 1 for v in where.values())} straddle a boundary)', flush=True)
    credits = set(); total = 0; raw_total = 0
    for n, ((x, y), paths) in enumerate(sorted(where.items()), 1):
        with open(paths[0]) as f: t = json.load(f)
        for p in paths[1:]:
            with open(p) as f: t = merge(t, json.load(f))
        credits |= set(t.get('credits', []))
        body = json.dumps(t, separators=(',', ':')).encode()
        raw_total += len(body)
        d = os.path.join(a.out, str(Z), str(x)); os.makedirs(d, exist_ok=True)
        if a.gzip:
            body = gzip.compress(body, 9, mtime=0)
            path = os.path.join(d, f'{y}.json.gz')
        else:
            path = os.path.join(d, f'{y}.json')
        with open(path, 'wb') as f: f.write(body)
        total += len(body)
        if n % 20000 == 0: print(f'  {n} tiles, {total / 1e6:.0f} MB so far', flush=True)
    idx = write_index(a.out, list(where), credits, a.gzip, total)
    print(f'wrote {idx["tiles"]} tiles in {len(idx["coverage8"])} zoom-8 areas: {total / 1e6:.1f} MB'
          + (f' (gzip; {raw_total / 1e6:.1f} MB uncompressed)' if a.gzip else ''))

if __name__ == '__main__':
    sys.exit(main())
