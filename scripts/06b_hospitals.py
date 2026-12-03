"""Extract Calgary's four adult acute-care hospitals from OSM and place them on hexes.

Hospitals: Foothills Medical Centre, Rockyview General Hospital, Peter Lougheed
Centre, South Health Campus. Matched by name among amenity=hospital /
healthcare=hospital features. Alberta Children's Hospital and the urgent care
centres (Sheldon M. Chumir, South Calgary Health Centre) are deliberately left
out. Campus polygons are reduced to a representative point.

Outputs:
    data/processed/hospitals.geojson   one point per hospital
    data/processed/hex_hospitals.parquet   h3_id, hospitals (count)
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
HOSPITALS = [
    "Foothills Medical Centre",
    "Rockyview General Hospital",
    "Peter Lougheed Centre",
    "South Health Campus",
]

OSMIUM = Path(sys.prefix) / "Library" / "bin" / "osmium.exe"  # lowercase .exe matters on Windows
if not OSMIUM.exists():
    OSMIUM = "osmium"


def main() -> None:
    pbf = PROCESSED / "hospitals.osm.pbf"
    seq = PROCESSED / "hospitals.geojsonseq"
    subprocess.run([str(OSMIUM), "tags-filter", str(PROCESSED / "calgary.osm.pbf"),
                    "nwr/amenity=hospital", "nwr/healthcare=hospital", "-o", str(pbf), "--overwrite"], check=True)
    subprocess.run([str(OSMIUM), "export", str(pbf), "-f", "geojsonseq",
                    "--geometry-types=point,polygon", "-o", str(seq), "--overwrite"], check=True)
    raw = gpd.read_file(seq, engine="pyogrio")
    pbf.unlink()
    seq.unlink()

    found = raw[raw["name"].isin(HOSPITALS)].to_crs(AREA_CRS)
    # Prefer the campus polygon over a stray node if both exist
    found = found.assign(is_poly=found.geom_type.str.contains("Polygon")).sort_values("is_poly", ascending=False)
    found = found.drop_duplicates("name")
    missing = set(HOSPITALS) - set(found["name"])
    assert not missing, f"hospitals not found in OSM: {missing}"

    pts = found[["name"]].copy()
    pts = gpd.GeoDataFrame(pts, geometry=found.representative_point(), crs=AREA_CRS).to_crs(4326)
    pts["h3_id"] = [h3.latlng_to_cell(p.y, p.x, H3_RES) for p in pts.geometry]

    grid = pd.read_parquet(PROCESSED / "hex_grid.parquet", columns=["h3_id"])
    assert pts["h3_id"].isin(grid["h3_id"]).all(), "a hospital fell outside the hex grid"
    pts.to_file(PROCESSED / "hospitals.geojson", driver="GeoJSON")

    counts = pts.groupby("h3_id").size().rename("hospitals")
    out = grid.merge(counts, on="h3_id", how="left").fillna({"hospitals": 0})
    out["hospitals"] = out["hospitals"].astype("int32")
    out.to_parquet(PROCESSED / "hex_hospitals.parquet", index=False)

    for r in pts.itertuples():
        print(f"{r.name:28s} {r.geometry.y:.5f}, {r.geometry.x:.5f}  hex {r.h3_id}")


if __name__ == "__main__":
    main()
