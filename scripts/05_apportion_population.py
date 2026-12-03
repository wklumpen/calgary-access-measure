"""Apportion 2021 Census DA population onto H3 hexes by area.

Same method as the jobs: a hex covering X% of a DA's area gets X% of its
population. Population comes from the DA export (`pop_2021`, from
na_ca_ab_cgy.dissemination_areas_2021 on munin); no DAs are suppressed.

Output: data/processed/hex_population.parquet  (h3_id, population)
"""

from pathlib import Path

import geopandas as gpd
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "processed"

AREA_CRS = 3401  # NAD83 / Alberta 10-TM (Forest)


def main() -> None:
    da = gpd.read_file(RAW / "calgary_da_2021.geojson").to_crs(AREA_CRS)
    da["population"] = pd.to_numeric(da["pop_2021"], errors="coerce")
    assert da["population"].notna().all(), "missing DA population"
    da["da_area_m2"] = da.area

    hexes = gpd.read_parquet(OUT / "hex_grid.parquet")
    pieces = gpd.overlay(
        da[["dauid", "population", "da_area_m2", "geometry"]],
        hexes[["h3_id", "geometry"]].to_crs(AREA_CRS),
        how="intersection",
        keep_geom_type=True,
    )
    pieces["population"] *= pieces.area / pieces["da_area_m2"]
    hex_pop = pieces.groupby("h3_id")["population"].sum()

    out = hexes[["h3_id"]].merge(hex_pop, on="h3_id", how="left").fillna({"population": 0})
    out.to_parquet(OUT / "hex_population.parquet", index=False)

    total = da["population"].sum()
    print(f"DA population:      {total:,.0f}")
    print(f"Hex population:     {out.population.sum():,.0f} ({out.population.sum() / total:.4%})")
    print(f"Hexes with pop > 0: {(out.population > 0).sum():,} of {len(out):,}")


if __name__ == "__main__":
    main()
