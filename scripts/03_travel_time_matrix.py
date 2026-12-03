"""Transit + walk travel time matrices between H3 hex centres, per time window.

Settings
- Modes: transit + walk
- Departures: every minute within each window; travel time = 50th percentile
- Max trip time 90 min; walking speed 4.8 km/h
- Points snapped to the walk network (R5 default search radius)

Origins are processed in batches so memory stays bounded. Only reachable pairs
(travel time <= max) are written. IDs are H3 cells as int64 (h3.str_to_int).

Output: data/processed/ttm/<window>/part-XXXX.parquet  (from_id, to_id, travel_time)

Usage
    python scripts/03_travel_time_matrix.py                  # all windows
    python scripts/03_travel_time_matrix.py --window am_peak --sample 200
"""

import argparse
import datetime as dt
import sys
import time
from pathlib import Path

import geopandas as gpd
import h3
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"

WINDOWS = {
    "am_peak": (dt.datetime(2027, 1, 19, 7, 0), dt.timedelta(hours=2)),
    "midday": (dt.datetime(2027, 1, 19, 11, 0), dt.timedelta(hours=2)),
    "pm_peak": (dt.datetime(2027, 1, 19, 16, 0), dt.timedelta(hours=2)),
    "sat_morning": (dt.datetime(2027, 1, 16, 9, 0), dt.timedelta(hours=2)),
    "sun_morning": (dt.datetime(2027, 1, 17, 9, 0), dt.timedelta(hours=2)),
}
MAX_TIME = dt.timedelta(minutes=90)
SPEED_WALKING = 4.8  # km/h
PERCENTILES = [50]
BATCH_SIZE = 1000

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--window", choices=list(WINDOWS), action="append",
                    help="Window(s) to run; repeatable. Default: all.")
parser.add_argument("--sample", type=int, default=None,
                    help="Use only N random origins (test run); destinations stay complete.")
parser.add_argument("--batch-size", type=int, default=BATCH_SIZE)
parser.add_argument("--overwrite", action="store_true", help="Recompute batches that already exist.")
args, r5py_args = parser.parse_known_args()

# Hand remaining args (e.g. --max-memory 16G) to r5py, which reads sys.argv on import
sys.argv = [sys.argv[0], *r5py_args]
if "--max-memory" not in r5py_args:
    sys.argv += ["--max-memory", "16G"]

import r5py  # noqa: E402


def load_points() -> gpd.GeoDataFrame:
    grid = gpd.read_parquet(PROCESSED / "hex_grid.parquet")
    pts = gpd.GeoDataFrame(
        {"id": [h3.str_to_int(c) for c in grid["h3_id"]]},
        geometry=gpd.points_from_xy(grid["lon"], grid["lat"]),
        crs=4326,
    )
    return pts


def main() -> None:
    windows = args.window or list(WINDOWS)
    points = load_points()
    origins = points.sample(args.sample, random_state=42) if args.sample else points
    out_root = PROCESSED / ("ttm_sample" if args.sample else "ttm")

    t0 = time.time()
    network = r5py.TransportNetwork(PROCESSED / "calgary.osm.pbf", [RAW / "calgary_transit_gtfs.zip"])
    print(f"Network ready in {time.time() - t0:.0f}s", flush=True)

    # Snap once against the network; report points that could not be snapped
    snapped = network.snap_to_network(points.geometry)
    unsnapped = snapped.isna().sum()
    print(f"Points: {len(points):,}  origins: {len(origins):,}  could not snap: {unsnapped:,}", flush=True)

    for name in windows:
        departure, window = WINDOWS[name]
        out_dir = out_root / name
        out_dir.mkdir(parents=True, exist_ok=True)
        n_batches = -(-len(origins) // args.batch_size)
        print(f"\n[{name}] departure {departure:%a %Y-%m-%d %H:%M}, window {window}, {n_batches} batches", flush=True)

        rows = 0
        tw = time.time()
        for b in range(n_batches):
            part = out_dir / f"part-{b:04d}.parquet"
            if part.exists() and not args.overwrite:
                continue
            batch = origins.iloc[b * args.batch_size:(b + 1) * args.batch_size]
            tb = time.time()
            ttm = r5py.TravelTimeMatrix(
                network,
                origins=batch,
                destinations=points,
                departure=departure,
                departure_time_window=window,
                transport_modes=[r5py.TransportMode.TRANSIT, r5py.TransportMode.WALK],
                max_time=MAX_TIME,
                speed_walking=SPEED_WALKING,
                percentiles=PERCENTILES,
                snap_to_network=True,
            )
            df = pd.DataFrame(ttm).dropna(subset=["travel_time"])
            # R5 doesn't strictly cap direct walk-only trips at max_time (seen up to
            # 150 min for 2-7 km walks), so enforce the maximum here.
            df = df[df["travel_time"] <= MAX_TIME.total_seconds() / 60]
            df = df.astype({"from_id": "int64", "to_id": "int64", "travel_time": "int16"})
            df.to_parquet(part, index=False)
            rows += len(df)
            print(f"  batch {b + 1}/{n_batches}: {len(df):,} reachable pairs, {time.time() - tb:.0f}s", flush=True)

        print(f"[{name}] done: {rows:,} new pairs in {(time.time() - tw) / 60:.1f} min", flush=True)


if __name__ == "__main__":
    main()
