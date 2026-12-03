"""Clip the Alberta OSM extract to the City of Calgary plus a buffer.

The buffer keeps streets just outside the city so walking access to transit
near the boundary isn't cut off.

Output: data/processed/calgary.osm.pbf
"""

import shutil
import subprocess
import sys
from pathlib import Path

import geopandas as gpd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "processed"

BUFFER_M = 3000
AREA_CRS = 3401  # NAD83 / Alberta 10-TM (Forest)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    # On Windows, osmium rejects being launched as "osmium.EXE" (what shutil.which
    # returns), so prefer the conda env's lowercase path.
    win_bin = Path(sys.prefix) / "Library" / "bin" / "osmium.exe"
    osmium = str(win_bin) if win_bin.exists() else shutil.which("osmium")

    city = gpd.read_file(RAW / "calgary_city_boundary.geojson").to_crs(AREA_CRS)
    area = gpd.GeoSeries([city.union_all().buffer(BUFFER_M)], crs=AREA_CRS).to_crs(4326)
    area_file = OUT / "osm_clip_area.geojson"
    gpd.GeoDataFrame(geometry=area).to_file(area_file, driver="GeoJSON")

    out_file = OUT / "calgary.osm.pbf"
    subprocess.run(
        [osmium, "extract", "--polygon", str(area_file), "--strategy", "complete_ways",
         "--overwrite", "-o", str(out_file), str(RAW / "alberta-latest.osm.pbf")],
        check=True,
    )
    print(f"Wrote {out_file} ({out_file.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
