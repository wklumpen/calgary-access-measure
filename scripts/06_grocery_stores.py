"""Extract grocery stores from OSM and count them per H3 hex.

Grocery store = shop=supermarket|grocery|greengrocer, plus shop=wholesale named
Costco. Bulk Barn (tagged supermarket, but not a full grocery) is excluded.
Buildings are reduced to a representative point. Duplicates (same name within
150 m, e.g. a node plus a building outline) are merged.

Outputs:
    data/processed/grocery_stores.geojson   one point per store
    data/processed/hex_grocery.parquet      h3_id, grocery_stores (count)
"""

import subprocess
import sys
from pathlib import Path

import geopandas as gpd
import h3
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
PROCESSED = ROOT / "data" / "processed"
AREA_CRS = 3401
H3_RES = 9
DEDUPE_M = 150

OSMIUM = Path(sys.prefix) / "Library" / "bin" / "osmium.exe"  # lowercase .exe matters on Windows
if not OSMIUM.exists():
    OSMIUM = "osmium"


def extract() -> gpd.GeoDataFrame:
    shops_pbf = PROCESSED / "shops.osm.pbf"
    shops_seq = PROCESSED / "shops.geojsonseq"
    subprocess.run([str(OSMIUM), "tags-filter", str(PROCESSED / "calgary.osm.pbf"),
                    "nwr/shop=supermarket,grocery,greengrocer,wholesale",
                    "-o", str(shops_pbf), "--overwrite"], check=True)
    subprocess.run([str(OSMIUM), "export", str(shops_pbf), "-f", "geojsonseq",
                    "--geometry-types=point,polygon", "-o", str(shops_seq), "--overwrite"], check=True)
    gdf = gpd.read_file(shops_seq, engine="pyogrio")
    shops_pbf.unlink()
    shops_seq.unlink()
    return gdf


def main() -> None:
    raw = extract()
    raw["name"] = raw.get("name", pd.Series(index=raw.index, dtype=str)).fillna("")
    keep = raw["shop"].isin(["supermarket", "grocery", "greengrocer"]) | (
        (raw["shop"] == "wholesale") & raw["name"].str.contains("costco", case=False)
    )
    keep &= ~raw["name"].str.contains("bulk barn", case=False)
    stores = raw.loc[keep, ["name", "shop", "geometry"]].to_crs(AREA_CRS)
    stores["geometry"] = stores.geometry.representative_point()

    # Merge duplicates: same (normalised) name within DEDUPE_M metres
    stores["key"] = stores["name"].str.lower().str.strip()
    stores = stores.reset_index(drop=True)
    drop = set()
    named = stores[stores.key != ""]
    pairs = gpd.sjoin(named, named, predicate="dwithin", distance=DEDUPE_M)
    pairs = pairs[(pairs.index < pairs.index_right) & (pairs.key_left == pairs.key_right)]
    drop |= set(pairs.index_right)
    n_before = len(stores)
    stores = stores.drop(index=list(drop)).drop(columns="key").to_crs(4326)

    # Keep stores on the hex grid
    grid = pd.read_parquet(PROCESSED / "hex_grid.parquet", columns=["h3_id"])
    stores["h3_id"] = [h3.latlng_to_cell(p.y, p.x, H3_RES) for p in stores.geometry]
    on_grid = stores["h3_id"].isin(grid["h3_id"])
    stores = stores[on_grid]
    stores.to_file(PROCESSED / "grocery_stores.geojson", driver="GeoJSON")

    counts = stores.groupby("h3_id").size().rename("grocery_stores")
    out = grid.merge(counts, on="h3_id", how="left").fillna({"grocery_stores": 0})
    out["grocery_stores"] = out["grocery_stores"].astype("int32")
    out.to_parquet(PROCESSED / "hex_grocery.parquet", index=False)

    print(f"Candidates: {n_before}  duplicates merged: {len(drop)}  off grid: {(~on_grid).sum()}")
    print(f"Grocery stores on grid: {len(stores)} in {(out.grocery_stores > 0).sum()} hexes")
    print(stores["shop"].value_counts().to_dict())


if __name__ == "__main__":
    main()
