# Calgary Access Measure

Transit access to jobs across Calgary on an H3 resolution 9 hex grid, with a focus on Marda Loop.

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

## Environment

```
conda activate calgary-access
pip install -e external/r5py -e external/traccess
```
