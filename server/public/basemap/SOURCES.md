# Drawn map data sources

`national.json` is built by `tools/build_basemap.py`, and the street tiles in `streets/` by
`tools/build_streets.py`, from the sources below. The drawn map credits each source on the map when
it shows data from it.

| Data | Used for | Source | License |
|---|---|---|---|
| Land, rivers, built-up areas, major roads, state lines | Country and region zoom | [Natural Earth](https://www.naturalearthdata.com) 1:10m (`ne_10m_land`, `ne_10m_rivers_north_america`, `ne_10m_rivers_lake_centerlines`, `ne_10m_urban_areas`, `ne_10m_roads`, `ne_10m_admin_1_states_provinces_lines`), GeoJSON from [nvkelso/natural-earth-vector](https://github.com/nvkelso/natural-earth-vector) | Public domain |
| Lakes, including the Lake Michigan shoreline at about 10 m | All zooms | [simonepri/geo-maps](https://github.com/simonepri/geo-maps) release v0.6.0 `earth-lakes-10m.geo.json`, derived from OpenStreetMap | ODbL 1.0, © OpenStreetMap contributors |
| Streets (name, road type), water areas, parks, cemeteries, airports, shoreline-accurate county outlines, for any US county | Street tiles built with `--states` | US Census Bureau TIGER/Line: All Roads, Area Hydrography (per county), Area Landmarks (per state), cartographic boundary counties 1:500k, from www2.census.gov/geo/tiger | Public domain (US government work) |
| Every Chicago street centerline, with class and name; Chicago River centerlines | Street tiles for Chicago (`tools/city-chicago.json`) | [Chicago/osd-street-center-line](https://github.com/Chicago/osd-street-center-line) `data/Transportation.geojson` | MIT, Copyright (c) 2013 City of Chicago |

**OpenStreetMap (ODbL).** The lake layers (national.json, and the Chicago tiles' water) are derived from OpenStreetMap data. Keep
the "© OpenStreetMap contributors" credit on the map, and if you publish the files or a changed
version, share the OpenStreetMap-derived parts under the ODbL
(https://opendatacommons.org/licenses/odbl/1.0/).

**City of Chicago (MIT).** Copyright (c) 2013 City of Chicago. Permission is hereby granted, free of
charge, to any person obtaining a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to the following conditions: The
above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Rebuilding

`pip install shapely pyshp`, then:

- national.json: put the Natural Earth and geo-maps files in one folder and run `python3 tools/build_basemap.py THAT_FOLDER`.
- Census street tiles: `python3 tools/build_streets.py --states PA` (downloads what it needs; see the README).
- Chicago street tiles: put `Transportation.geojson` and `earth-lakes-10m.geo.json` next to a copy of `tools/city-chicago.json` and run `python3 tools/build_streets.py --city THAT_COPY`.

## Known limits

- **Shipped street tiles cover Philadelphia County (Census TIGER/Line 2024) and Chicago (city data).**
  Build any other county, or the whole country, with `tools/build_streets.py`.
- **No buildings.** TIGER/Line has no building footprints. The Chicago tiles have no parks (the city's
  park file is only on its data portal); Census-built tiles do.
- **Where no tiles exist,** coastlines come from Natural Earth 1:10m, which is coarse at street zoom.
