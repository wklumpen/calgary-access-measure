"""Apportion StatCan 2021 place-of-work job counts from DAs onto H3 hexes by area.

A hex that covers X% of a DA's area receives X% of that DA's jobs.

Suppressed DAs ("x" in the table) are filled by spreading the gap between the
Calgary CSD total and the sum of unsuppressed DAs across the suppressed DAs in
proportion to their area. Only the Total column is filled this way; the
mode-share columns are left as suppressed (0) for those DAs.

Output: data/processed/hex_jobs.parquet
"""

import csv
import re
from pathlib import Path

import geopandas as gpd
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "processed"
JOBS_CSV = ROOT / "StatCan Employment Counts DA Level" / "EO4114_Table 1_English.csv"

AREA_CRS = 3401  # NAD83 / Alberta 10-TM (Forest)
VALUE_COLS = ["jobs", "jobs_driving", "jobs_transit", "jobs_active", "jobs_other"]
DA_PATTERN = re.compile(r"^\s*(\d{8}) - Calgary \(City\), Alta\.")


def to_num(v: str) -> float | None:
    v = v.strip()
    return None if v in ("x", "..", "F", "") else float(v)


def read_jobs() -> tuple[pd.DataFrame, float]:
    """Return Calgary DA job rows and the Calgary CSD total."""
    rows, csd_total, prev_label, prev_total = [], None, None, None
    with open(JOBS_CSV, encoding="latin-1", newline="") as f:
        reader = csv.reader(f)
        next(reader)  # header
        for rec in reader:
            label = rec[0]
            m = DA_PATTERN.match(label)
            if m:
                if csd_total is None:
                    # The row just before the first Calgary DA is the CSD total
                    assert prev_label.strip().startswith("Calgary "), prev_label
                    csd_total = prev_total
                vals = [to_num(v) for v in rec[1:6]]
                rows.append([m.group(1), *vals])
            else:
                prev_label, prev_total = label, to_num(rec[1])
    df = pd.DataFrame(rows, columns=["dauid", *VALUE_COLS])
    return df, csd_total


def main() -> None:
    jobs, csd_total = read_jobs()
    da = gpd.read_file(RAW / "calgary_da_2021.geojson").to_crs(AREA_CRS)
    da = da[["dauid", "geometry"]].merge(jobs, on="dauid", how="left", validate="1:1")
    assert da["jobs"].notna().sum() + da["jobs"].isna().sum() == len(jobs)
    da["da_area_m2"] = da.area

    # Fill suppressed DAs with the residual, by area
    suppressed = da["jobs"].isna()
    residual = csd_total - da.loc[~suppressed, "jobs"].sum()
    da["jobs_suppressed_fill"] = suppressed
    da.loc[suppressed, "jobs"] = (
        residual * da.loc[suppressed, "da_area_m2"] / da.loc[suppressed, "da_area_m2"].sum()
    )
    da[VALUE_COLS[1:]] = da[VALUE_COLS[1:]].fillna(0)

    print(f"Calgary CSD total jobs:   {csd_total:,.0f}")
    print(f"DAs: {len(da):,}  suppressed: {suppressed.sum():,}  residual spread: {residual:,.0f}")

    # Intersect DAs with hexes and apportion by area share of the DA
    hexes = gpd.read_parquet(OUT / "hex_grid.parquet").to_crs(AREA_CRS)
    pieces = gpd.overlay(da, hexes[["h3_id", "geometry"]], how="intersection", keep_geom_type=True)
    share = pieces.area / pieces["da_area_m2"]
    for col in VALUE_COLS:
        pieces[col] = pieces[col] * share

    hex_jobs = pieces.groupby("h3_id")[VALUE_COLS].sum()
    out = hexes.drop(columns="geometry").merge(hex_jobs, on="h3_id", how="left").fillna({c: 0 for c in VALUE_COLS})
    out = gpd.GeoDataFrame(out, geometry=gpd.read_parquet(OUT / "hex_grid.parquet").geometry, crs=4326)
    out.to_parquet(OUT / "hex_jobs.parquet")

    # Checks
    total_da = da["jobs"].sum()
    total_hex = out["jobs"].sum()
    print(f"Jobs in DAs:              {total_da:,.0f}")
    print(f"Jobs on hexes:            {total_hex:,.0f}  ({total_hex / total_da:.4%} of DA total)")
    print(f"Hexes with jobs > 0:      {(out.jobs > 0).sum():,} of {len(out):,}")
    print("Top 5 hexes by jobs:")
    print(out.nlargest(5, "jobs")[["h3_id", "lat", "lon", "jobs"]].round(1).to_string(index=False))


if __name__ == "__main__":
    main()
