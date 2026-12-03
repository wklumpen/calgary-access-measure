# Calgary Access Measure

Transit access to jobs, people, grocery stores, hospitals and downtown across Calgary on an H3 resolution 9 hex grid.

**Explorer:** https://wklumpen.github.io/calgary-access-measure/ (interactive map of every measure; click a hex to compare it with its community and the city).

## Measures

- **Access to jobs**: travel time matrices from [r5py](https://github.com/r5py/r5py), access calculated with [traccess](https://github.com/wklumpen/traccess).
- **Transit service intensity**: unique trips stopping within 400 m of each hex centre, per time window.

## Time windows

| Window | Day | Hours |
|---|---|---|
| AM peak | Weekday | 07:00–09:00 |
| Midday | Weekday | 11:00–13:00 |
| PM peak | Weekday | 16:00–18:00 |
| Saturday morning | Saturday | 09:00–11:00 |
| Sunday morning | Sunday | 09:00–11:00 |

## Data

Not tracked in git. Raw inputs live in `data/raw/`, derived files in `data/processed/`.

| File | Source | Notes |
|---|---|---|
| `StatCan Employment Counts DA Level/EO4114_Table 1_English.csv` | StatCan custom tabulation EO4114 (2021 Census, place of work by commute mode) | Latin-1 encoded. Calgary CSD total 370,990; 185 of 1,675 DAs suppressed (1,780 jobs). |
| `data/raw/calgary_da_2021.geojson` | `na_ca_ab_cgy.dissemination_areas_2021` on munin PostGIS | 1,675 DAs; DAUID in `dauid`. |
| `data/raw/calgary_city_boundary.geojson` | City of Calgary Open Data, City Boundary (`erra-cqp9`) | 851 km². |
| `data/raw/calgary_transit_gtfs.zip` | City of Calgary Open Data, Calgary Transit Scheduling Data (`npk7-z3bj`), downloaded 2026-12-02 | Service 2026-11-30 to 2027-03-14. |
| `data/raw/alberta-latest.osm.pbf` | Geofabrik, downloaded 2026-12-02 | MD5 `64aad59d30b85b743a4542b96ca6f388`. |

## Scripts

Run from the repo root with the `calgary-access` environment active.

| Script | Output |
|---|---|
| `scripts/00_clip_osm.py` | `data/processed/calgary.osm.pbf`: Alberta OSM clipped to the city plus a 3 km buffer. |
| `scripts/01_build_hex_grid.py` | `data/processed/hex_grid.parquet`: 8,798 H3 res 9 cells overlapping the city, with centroid `lat`/`lon` and `city_share`. |
| `scripts/02_apportion_jobs.py` | `data/processed/hex_jobs.parquet`: DA jobs (total and by commute mode) apportioned to hexes by area. Suppressed DAs get the residual by area. |
| `scripts/03_travel_time_matrix.py` | `data/processed/ttm/<window>/part-*.parquet`: transit + walk travel times between hex centres (`from_id`, `to_id` as H3 int64; `travel_time` in minutes). Reachable pairs only. |
| `scripts/04_service_intensity.py` | `data/processed/hex_service_intensity.parquet`: `stops_400m` and `trips_<window>`, unique trips departing stops within 400 m of each hex centre. |
| `scripts/05_apportion_population.py` | `data/processed/hex_population.parquet`: 2021 DA population apportioned to hexes by area. |
| `scripts/06_grocery_stores.py` | `data/processed/grocery_stores.geojson` (217 stores) and `hex_grocery.parquet` (count per hex). OSM `shop=supermarket/grocery/greengrocer` plus Costco, excluding Bulk Barn; node/building duplicates merged. |
| `scripts/06b_hospitals.py` | `data/processed/hospitals.geojson` and `hex_hospitals.parquet`: the four acute-care hospitals (Foothills, Peter Lougheed, Rockyview, South Health Campus) from OSM `amenity=hospital` / `healthcare=hospital`, matched by name. |
| `scripts/07_access.py` | `data/processed/hex_access.parquet`: access measures per hex and window (see below). |
| `scripts/08_export_web.py` | `docs/data/`: `hexes.csv` (all measures per hex, plus the community containing its centre), `routes.geojson` (one line per route: its most-used shape on Tue 2027-01-19), `grocery.geojson`, `destinations.geojson` (hospitals and the Calgary Tower, for map markers), `communities.geojson` (City of Calgary community boundaries, from `na_ca_ab_cgy.community_boundaries_2025` on munin). |

## Explorer (`docs/`)

A static MapLibre page served by GitHub Pages from `docs/`. Hex geometry is rebuilt in the browser from the H3 IDs with h3-js. Re-run `scripts/08_export_web.py` after changing any measure, `app.js` or `style.css` (it stamps content hashes on the asset URLs in `index.html`).

Views:

- **Value**: each measure on a continuous single-hue ramp (linear or percentile scale). `pop_density` is residents per km² of the whole hex, so edge hexes partly outside the city read low.
- **vs population density** (access measures only): each populated hex's access percentile minus its population-density percentile, on a diverging red–grey–blue ramp. Red is denser than its access would suggest; blue has more access than its density. A scatter of the two percentiles separates the four quadrants (high/low access by high/low density); click a dot to select its hex.

To preview locally:

```
python -m http.server 8765 --directory docs
```

## Access measures

Computed with traccess from the travel time matrices. Columns are `<measure>_<window>`.

| Measure | Definition |
|---|---|
| `jobs_c45`, `pop_c45` | Jobs / population reachable within 45 min (hard cutoff) |
| `jobs_exp30`, `pop_exp30` | Jobs / population weighted by `exp(-ln2 * t / 30)`, i.e. weight 0.5 at 30 min |
| `grocery_3rd` | Travel time (min) to the 3rd closest grocery store; NaN if fewer than 3 within 90 min |
| `hospital_1st` | Travel time (min) to the nearest of the four acute-care hospitals; NaN if none within 90 min |
| `tower` | Travel time (min) to the hex containing the Calgary Tower (51.04427, -114.06306), i.e. an isochrone from downtown; NaN if over 90 min |

Caveat: the matrices stop at 90 min, so the decay measures leave out destinations beyond that (weight ≤ 0.125). On a 200-origin AM peak sample run to 180 min, the cap removed a median 17.6% of each hex's `jobs_exp30` score, rising to 76% at the 90th percentile (low-access hexes, mostly at the city edge).

## Travel time matrix settings

- r5py 1.1.7, transit + walk, snapped to the walk network (R5 default radius; all 8,798 points snapped)
- Analysis dates: Tue 2027-01-19 (weekday windows), Sat 2027-01-16, Sun 2027-01-17
- Departures every minute across each 2-hour window; travel time is the 50th percentile
- Maximum trip time 90 min, walking speed 4.8 km/h
- R5 returns some direct walk-only trips over the maximum (0.15% of pairs, up to 150 min); the script drops anything over 90 min
- Full run: about 17 min per window on 20 cores with `--max-memory 16G`; roughly 24–27 million reachable pairs per window

## Environment

```
conda activate calgary-access
pip install -e external/r5py -e external/traccess
```
