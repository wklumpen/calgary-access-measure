"""Export compact data files for the GitHub Pages explorer (docs/).

Outputs (docs/data/):
    hexes.csv        one row per H3 cell: land use, service intensity and access
                     measures, rounded for size. Geometry is rebuilt in the
                     browser from h3_id with h3-js.
    routes.geojson   one line per route: the shape used by the most trips on
                     the weekday analysis date (Tue 2027-01-19), simplified.
    grocery.geojson  grocery store points.
"""

import datetime as dt
import json
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString, mapping

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"
OUT = ROOT / "docs" / "data"
GTFS = RAW / "calgary_transit_gtfs.zip"

ROUTE_DATE = dt.date(2027, 1, 19)
AREA_CRS = 3401
SIMPLIFY_M = 5
DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def export_hexes() -> None:
    grid = pd.read_parquet(PROCESSED / "hex_grid.parquet", columns=["h3_id", "city_share"])
    jobs = pd.read_parquet(PROCESSED / "hex_jobs.parquet", columns=["h3_id", "jobs"])
    pop = pd.read_parquet(PROCESSED / "hex_population.parquet")
    groc = pd.read_parquet(PROCESSED / "hex_grocery.parquet")
    svc = pd.read_parquet(PROCESSED / "hex_service_intensity.parquet")
    acc = pd.read_parquet(PROCESSED / "hex_access.parquet").drop(columns=["lat", "lon"])

    df = grid
    for other in (jobs, pop, groc, svc, acc):
        df = df.merge(other, on="h3_id", how="left", validate="1:1")
    assert len(df) == len(grid)

    df["city_share"] = df["city_share"].round(2)
    for c in df.columns:
        if c in ("h3_id", "city_share"):
            continue
        if c.startswith("grocery_3rd"):
            df[c] = df[c].round(0).astype("Int64")  # NaN = fewer than 3 reachable
        else:
            df[c] = df[c].round(0).astype("int64")
    df.to_csv(OUT / "hexes.csv", index=False)
    print(f"hexes.csv: {len(df):,} rows x {len(df.columns)} cols, "
          f"{(OUT / 'hexes.csv').stat().st_size / 1e6:.1f} MB")


def active_services(cal: pd.DataFrame, cal_dates: pd.DataFrame, date: dt.date) -> set[str]:
    d = date.strftime("%Y%m%d")
    on = cal[(cal[DAYS[date.weekday()]] == "1") & (cal.start_date <= d) & (cal.end_date >= d)]
    services = set(on.service_id)
    exc = cal_dates[cal_dates.date == d]
    services |= set(exc[exc.exception_type == "1"].service_id)
    services -= set(exc[exc.exception_type == "2"].service_id)
    return services


def export_routes() -> None:
    z = zipfile.ZipFile(GTFS)
    rd = lambda n: pd.read_csv(z.open(n), dtype=str)  # noqa: E731
    routes, trips, shapes = rd("routes.txt"), rd("trips.txt"), rd("shapes.txt")
    services = active_services(rd("calendar.txt"), rd("calendar_dates.txt"), ROUTE_DATE)

    trips = trips[trips.service_id.isin(services)].merge(
        routes[["route_id", "route_short_name", "route_long_name", "route_type"]], on="route_id"
    )
    # Most common shape per route (by short name, so seasonal route_id variants merge)
    counts = trips.groupby(["route_short_name", "shape_id"]).size().rename("n").reset_index()
    best = counts.sort_values("n", ascending=False).drop_duplicates("route_short_name")
    totals = trips.groupby("route_short_name").agg(
        trips=("trip_id", "size"), long_name=("route_long_name", "first"), route_type=("route_type", "first")
    )
    best = best.merge(totals, on="route_short_name")

    shapes["shape_pt_sequence"] = shapes.shape_pt_sequence.astype(int)
    shapes = shapes[shapes.shape_id.isin(best.shape_id)].sort_values(["shape_id", "shape_pt_sequence"])
    lines = shapes.groupby("shape_id").apply(
        lambda s: LineString(zip(s.shape_pt_lon.astype(float), s.shape_pt_lat.astype(float))),
        include_groups=False,
    )
    gdf = gpd.GeoDataFrame(best, geometry=best.shape_id.map(lines), crs=4326)
    gdf["geometry"] = gdf.to_crs(AREA_CRS).simplify(SIMPLIFY_M).to_crs(4326)
    gdf["mode"] = np.where(gdf.route_type == "0", "lrt", "bus")

    features = []
    for r in gdf.sort_values("trips").itertuples():
        geom = mapping(r.geometry)
        geom["coordinates"] = [[round(x, 5), round(y, 5)] for x, y in geom["coordinates"]]
        features.append({
            "type": "Feature",
            "properties": {"route": r.route_short_name, "name": r.long_name, "mode": r.mode,
                           "trips": int(r.trips)},
            "geometry": geom,
        })
    with open(OUT / "routes.geojson", "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"))
    print(f"routes.geojson: {len(features)} routes ({(gdf["mode"] == "lrt").sum()} LRT), "
          f"{(OUT / 'routes.geojson').stat().st_size / 1e6:.1f} MB")


def export_grocery() -> None:
    g = gpd.read_file(PROCESSED / "grocery_stores.geojson")
    features = [{
        "type": "Feature",
        "properties": {"name": r.name or "Unnamed"},
        "geometry": {"type": "Point", "coordinates": [round(r.geometry.x, 5), round(r.geometry.y, 5)]},
    } for r in g.itertuples()]
    with open(OUT / "grocery.geojson", "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"),
                  ensure_ascii=False)
    print(f"grocery.geojson: {len(features)} stores")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    export_hexes()
    export_routes()
    export_grocery()
