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

Not tracked in git; downloaded into `data/raw/`.

- StatCan 2021 Census place-of-work counts by dissemination area (custom table EO4114)
- StatCan 2021 dissemination area boundaries
- City of Calgary boundary (City of Calgary Open Data)
- Calgary Transit GTFS
- OpenStreetMap extract for Alberta (Geofabrik), clipped to Calgary

## Environment

```
conda activate calgary-access
pip install -e external/r5py -e external/traccess
```
