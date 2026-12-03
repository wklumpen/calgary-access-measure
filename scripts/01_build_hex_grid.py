"""Build an H3 resolution 9 hex grid covering the City of Calgary.

Every cell that overlaps the city boundary is kept (not just cells whose
centre falls inside), so edge areas and their DAs are fully covered. The
share of each cell inside the city is stored so edge cells can be filtered
or flagged later.

Output: data/processed/hex_grid.parquet
"""

from pathlib import Path

import geopandas as gpd
import h3
from shapely.geometry import Polygon

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data" / "processed"

H3_RES = 9
AREA_CRS = 3401  # NAD83 / Alberta 10-TM (Forest)


def cell_polygon(cell: str) -> Polygon:
    # h3 returns (lat, lng); shapely wants (x=lng, y=lat)
    return Polygon([(lng, lat) for lat, lng in h3.cell_to_boundary(cell)])


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    city = gpd.read_file(RAW / "calgary_city_boundary.geojson").to_crs(4326)
    city_geom = city.union_all()

    cells = set()
    for geom in getattr(city_geom, "geoms", [city_geom]):
        shape = h3.geo_to_h3shape(geom.__geo_interface__)
        cells |= set(h3.h3shape_to_cells_experimental(shape, H3_RES, contain="overlap"))
    cells = sorted(cells)

    grid = gpd.GeoDataFrame(
        {"h3_id": cells},
        geometry=[cell_polygon(c) for c in cells],
        crs=4326,
    )
    lat_lng = [h3.cell_to_latlng(c) for c in cells]
    grid["lat"] = [p[0] for p in lat_lng]
    grid["lon"] = [p[1] for p in lat_lng]

    # Share of each cell inside the city boundary
    g = grid.to_crs(AREA_CRS)
    city_m = city.to_crs(AREA_CRS).union_all()
    grid["area_m2"] = g.area
    grid["city_share"] = (g.intersection(city_m).area / g.area).round(4)
    grid = grid[grid["city_share"] > 0].reset_index(drop=True)

    grid.to_parquet(OUT / "hex_grid.parquet")

    print(f"H3 res {H3_RES}: {len(grid):,} cells")
    print(f"  fully inside city: {(grid.city_share >= 0.999).sum():,}")
    print(f"  edge cells:        {(grid.city_share < 0.999).sum():,}")
    print(f"  mean cell area:    {grid.area_m2.mean():,.0f} m2")


if __name__ == "__main__":
    main()
