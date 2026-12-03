"""Export compact data files for the GitHub Pages explorer (docs/).

Outputs (docs/data/):
    hexes.csv        one row per H3 cell: land use, service intensity and access
                     measures, rounded for size. Geometry is rebuilt in the
                     browser from h3_id with h3-js.
    routes.geojson   one line per route: the shape used by the most trips on
                     the weekday analysis date (Tue 2027-01-19), simplified.
    grocery.geojson  grocery store points.
    destinations.geojson  the four hospitals and the Calgary Tower.
    communities.geojson  City of Calgary community boundaries (simplified) plus
                     one label point per community.

Each hex is assigned the community containing its centre (`community` in
hexes.csv); hexes whose centre is outside every community get none.
"""

import datetime as dt
import hashlib
import json
import re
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


def load_communities() -> gpd.GeoDataFrame:
    comm = gpd.read_file(RAW / "calgary_communities_2025.geojson").to_crs(4326)
    comm["name"] = comm["name"].str.title()
    return comm


def export_hexes(comm: gpd.GeoDataFrame) -> None:
    grid = pd.read_parquet(PROCESSED / "hex_grid.parquet", columns=["h3_id", "city_share", "lat", "lon", "area_m2"])
    centres = gpd.GeoDataFrame(grid[["h3_id"]], geometry=gpd.points_from_xy(grid.lon, grid.lat), crs=4326)
    hex_comm = gpd.sjoin(centres, comm[["name", "geometry"]], predicate="within", how="left")
    hex_comm = hex_comm.drop_duplicates("h3_id").set_index("h3_id")["name"]
    grid = grid.drop(columns=["lat", "lon"])
    grid.insert(1, "community", grid["h3_id"].map(hex_comm).fillna("").str.replace(",", " "))
    print(f"hexes in a community: {(grid.community != '').sum():,} of {len(grid):,}")
    jobs = pd.read_parquet(PROCESSED / "hex_jobs.parquet", columns=["h3_id", "jobs"])
    pop = pd.read_parquet(PROCESSED / "hex_population.parquet")
    groc = pd.read_parquet(PROCESSED / "hex_grocery.parquet")
    svc = pd.read_parquet(PROCESSED / "hex_service_intensity.parquet")
    acc = pd.read_parquet(PROCESSED / "hex_access.parquet").drop(columns=["lat", "lon"])

    df = grid
    for other in (jobs, pop, groc, svc, acc):
        df = df.merge(other, on="h3_id", how="left", validate="1:1")
    assert len(df) == len(grid)

    # People per km2 over the whole hex (edge hexes partly outside the city read low)
    df.insert(df.columns.get_loc("population") + 1, "pop_density", df["population"] / (df["area_m2"] / 1e6))
    df = df.drop(columns=["area_m2"])

    df["city_share"] = df["city_share"].round(2)
    for c in df.columns:
        if c in ("h3_id", "community", "city_share"):
            continue
        if c.startswith(("grocery_3rd", "hospital_1st", "tower")):
            df[c] = df[c].round(0).astype("Int64")  # NaN = not reachable within 90 min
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


def export_destinations() -> None:
    """The four hospitals and the Calgary Tower, for markers on the map."""
    hosp = gpd.read_file(PROCESSED / "hospitals.geojson")
    features = [{
        "type": "Feature", "properties": {"name": r.name, "kind": "hospital"},
        "geometry": {"type": "Point", "coordinates": [round(r.geometry.x, 5), round(r.geometry.y, 5)]},
    } for r in hosp.itertuples()]
    features.append({
        "type": "Feature", "properties": {"name": "Calgary Tower", "kind": "tower"},
        "geometry": {"type": "Point", "coordinates": [-114.06306, 51.04427]},
    })
    with open(OUT / "destinations.geojson", "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"))
    print(f"destinations.geojson: {len(hosp)} hospitals + Calgary Tower")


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


def export_communities(comm: gpd.GeoDataFrame) -> None:
    c = comm.to_crs(AREA_CRS)
    polys = c.copy()
    polys["geometry"] = polys.simplify(10)
    labels = c.copy()
    labels["geometry"] = labels.representative_point()
    features = []
    for gdf, kind in ((polys, "area"), (labels, "label")):
        gdf = gdf.to_crs(4326)
        for name, cls, geom in zip(gdf["name"], gdf["class"], gdf.geometry):
            features.append({
                "type": "Feature",
                "properties": {"name": name, "class": cls, "kind": kind},
                "geometry": _round_geom(mapping(geom)),
            })
    with open(OUT / "communities.geojson", "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"),
                  ensure_ascii=False)
    print(f"communities.geojson: {len(comm)} communities, "
          f"{(OUT / 'communities.geojson').stat().st_size / 1e6:.1f} MB")


def stamp_assets() -> None:
    """Version app.js / style.css / data links in index.html by content hash.

    GitHub Pages caches each file for 10 minutes independently; without this a
    browser can pair a new app.js with an old index.html (or old data).
    """
    docs = OUT.parent
    index = docs / "index.html"
    html = index.read_text(encoding="utf-8")
    for name in ("app.js", "style.css"):
        digest = hashlib.sha1((docs / name).read_bytes()).hexdigest()[:8]
        html = re.sub(rf'{re.escape(name)}\?v=[0-9a-z]+', f"{name}?v={digest}", html)
    index.write_text(html, encoding="utf-8")
    print("stamped index.html asset versions")


def _round_geom(geom: dict, nd: int = 5) -> dict:
    def rnd(x):
        if isinstance(x, (list, tuple)) and x and isinstance(x[0], (int, float)):
            return [round(x[0], nd), round(x[1], nd)]
        return [rnd(y) for y in x]
    return {"type": geom["type"], "coordinates": rnd(geom["coordinates"])}


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    communities = load_communities()
    export_hexes(communities)
    export_routes()
    export_grocery()
    export_destinations()
    export_communities(communities)
    stamp_assets()
