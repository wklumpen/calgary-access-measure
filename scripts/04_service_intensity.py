"""Transit service intensity per H3 hex and time window.

Service intensity = number of unique trips that stop at any stop within 400 m
(straight line) of the hex centre, with a departure at that stop inside the
time window on the analysis date. A trip serving several nearby stops counts
once.

Active services on each date come from calendar.txt (day of week + date range)
with calendar_dates.txt exceptions applied.

Output: data/processed/hex_service_intensity.parquet
    h3_id, stops_400m, trips_<window> for each window
"""

import datetime as dt
import zipfile
from pathlib import Path

import geopandas as gpd
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"
GTFS = RAW / "calgary_transit_gtfs.zip"

AREA_CRS = 3401  # NAD83 / Alberta 10-TM (Forest)
RADIUS_M = 400

# Same windows as the travel time matrices
WINDOWS = {
    "am_peak": (dt.datetime(2027, 1, 19, 7, 0), dt.timedelta(hours=2)),
    "midday": (dt.datetime(2027, 1, 19, 11, 0), dt.timedelta(hours=2)),
    "pm_peak": (dt.datetime(2027, 1, 19, 16, 0), dt.timedelta(hours=2)),
    "sat_morning": (dt.datetime(2027, 1, 16, 9, 0), dt.timedelta(hours=2)),
    "sun_morning": (dt.datetime(2027, 1, 17, 9, 0), dt.timedelta(hours=2)),
}
DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def read(z: zipfile.ZipFile, name: str, **kw) -> pd.DataFrame:
    return pd.read_csv(z.open(name), dtype=str, **kw)


def active_services(cal: pd.DataFrame, cal_dates: pd.DataFrame, date: dt.date) -> set[str]:
    d = date.strftime("%Y%m%d")
    day = DAYS[date.weekday()]
    on = cal[(cal[day] == "1") & (cal.start_date <= d) & (cal.end_date >= d)].service_id
    services = set(on)
    exc = cal_dates[cal_dates.date == d]
    services |= set(exc[exc.exception_type == "1"].service_id)
    services -= set(exc[exc.exception_type == "2"].service_id)
    return services


def to_seconds(t: pd.Series) -> pd.Series:
    hms = t.str.split(":", expand=True).astype(int)
    return hms[0] * 3600 + hms[1] * 60 + hms[2]


def main() -> None:
    z = zipfile.ZipFile(GTFS)
    stops = read(z, "stops.txt")
    stops = stops[stops.get("location_type", "0").fillna("0").isin(["0", ""])]
    trips = read(z, "trips.txt", usecols=["trip_id", "service_id"])
    st = read(z, "stop_times.txt", usecols=["trip_id", "stop_id", "departure_time"])
    st["dep_s"] = to_seconds(st.departure_time)
    st = st.merge(trips, on="trip_id")
    cal = read(z, "calendar.txt")
    cal_dates = read(z, "calendar_dates.txt")

    # Hex centre -> stops within 400 m
    grid = gpd.read_parquet(PROCESSED / "hex_grid.parquet")
    centres = gpd.GeoDataFrame(
        grid[["h3_id"]], geometry=gpd.points_from_xy(grid.lon, grid.lat), crs=4326
    ).to_crs(AREA_CRS)
    stop_pts = gpd.GeoDataFrame(
        stops[["stop_id"]],
        geometry=gpd.points_from_xy(stops.stop_lon.astype(float), stops.stop_lat.astype(float)),
        crs=4326,
    ).to_crs(AREA_CRS)
    pairs = gpd.sjoin(
        centres, stop_pts, how="inner", predicate="dwithin", distance=RADIUS_M
    )[["h3_id", "stop_id"]]

    out = grid[["h3_id"]].copy()
    out = out.merge(pairs.groupby("h3_id").size().rename("stops_400m"), on="h3_id", how="left")

    for name, (start, length) in WINDOWS.items():
        services = active_services(cal, cal_dates, start.date())
        t0 = start.hour * 3600 + start.minute * 60
        t1 = t0 + int(length.total_seconds())
        events = st[st.service_id.isin(services) & (st.dep_s >= t0) & (st.dep_s < t1)]
        events = events[["stop_id", "trip_id"]].drop_duplicates()
        hex_trips = pairs.merge(events, on="stop_id").groupby("h3_id").trip_id.nunique()
        out = out.merge(hex_trips.rename(f"trips_{name}"), on="h3_id", how="left")
        print(f"{name:12s} {start:%a %Y-%m-%d} services {len(services):2d}  "
              f"trips in window {events.trip_id.nunique():,}  "
              f"hex median {hex_trips.reindex(out.h3_id).fillna(0).median():.0f}  "
              f"max {hex_trips.max():,}")

    cols = [c for c in out.columns if c != "h3_id"]
    out[cols] = out[cols].fillna(0).astype("int32")
    out.to_parquet(PROCESSED / "hex_service_intensity.parquet", index=False)
    print(f"\nHexes with a stop within {RADIUS_M} m: {(out.stops_400m > 0).sum():,} of {len(out):,}")


if __name__ == "__main__":
    main()
