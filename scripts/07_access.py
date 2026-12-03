"""Access measures per H3 hex and time window, computed with traccess.

Measures (per window):
    jobs_c45      jobs reachable within 45 min (hard cutoff)
    jobs_exp30    jobs weighted by exp(-b*t), b = ln(2)/30 (weight 0.5 at 30 min)
    pop_c45       population reachable within 45 min
    pop_exp30     population, same exponential weighting
    grocery_3rd   travel time (min) to the 3rd closest grocery store
    hospital_1st  travel time (min) to the nearest of the four adult acute-care
                  hospitals (see 06b_hospitals.py)
    tower         travel time (min) from the hex to the Calgary Tower hex, an
                  isochrone of downtown

Travel times come from the r5py matrices, which only hold pairs reachable
within 90 min. The exponential measures therefore ignore destinations beyond
90 min (weight there would be <= 0.125). A 30-min half-life was chosen over
45 min because with 45 the 90-min cap could drop up to a third of a typical
hex's weighted total. grocery_3rd, hospital_1st and tower are NaN where the
destination isn't reachable within 90 min.

Output: data/processed/hex_access.parquet
    h3_id, lat, lon, then <measure>_<window> columns
"""

import math
import time
from pathlib import Path

import h3
import pandas as pd
from traccess import AccessComputer, Cost, Supply
from traccess.decay import exponential

ROOT = Path(__file__).resolve().parents[1]
PROCESSED = ROOT / "data" / "processed"

WINDOWS = ["am_peak", "midday", "pm_peak", "sat_morning", "sun_morning"]
CUTOFF = 45
HALF_LIFE = 30
BETA = math.log(2) / HALF_LIFE
NTH_GROCERY = 3
CALGARY_TOWER = (51.04427, -114.06306)  # 101 9 Ave SW
TOWER_ID = h3.str_to_int(h3.latlng_to_cell(*CALGARY_TOWER, 9))


def load_supply() -> tuple[pd.DataFrame, Supply]:
    grid = pd.read_parquet(PROCESSED / "hex_grid.parquet", columns=["h3_id", "lat", "lon"])
    jobs = pd.read_parquet(PROCESSED / "hex_jobs.parquet", columns=["h3_id", "jobs"])
    pop = pd.read_parquet(PROCESSED / "hex_population.parquet")
    groc = pd.read_parquet(PROCESSED / "hex_grocery.parquet")
    hosp = pd.read_parquet(PROCESSED / "hex_hospitals.parquet")
    df = grid.merge(jobs, on="h3_id").merge(pop, on="h3_id").merge(groc, on="h3_id").merge(hosp, on="h3_id")
    assert len(df) == len(grid)
    df["id"] = [h3.str_to_int(c) for c in df["h3_id"]]
    supply = Supply(df[["id", "jobs", "population", "grocery_stores", "hospitals"]], id_column="id")
    return df, supply


def main() -> None:
    hexes, supply = load_supply()
    assert TOWER_ID in set(hexes["id"]), "Calgary Tower hex is not on the grid"
    out = hexes[["id", "h3_id", "lat", "lon"]].set_index("id")

    for w in WINDOWS:
        t0 = time.time()
        cost = Cost(pd.read_parquet(PROCESSED / "ttm" / w), from_id="from_id", to_id="to_id")
        ac = AccessComputer(supply, cost)

        cut = ac.cumulative_cutoff("travel_time", CUTOFF, ["jobs", "population"]).data
        dec = ac.cumulative_decay("travel_time", exponential(BETA), ["jobs", "population"]).data
        nth = ac.cost_to_closest("travel_time", ["grocery_stores"], n=NTH_GROCERY).data
        hosp = ac.cost_to_closest("travel_time", ["hospitals"], n=1).data
        tower = cost.data.xs(TOWER_ID, level="to_id")["travel_time"]

        out[f"jobs_c{CUTOFF}_{w}"] = cut["jobs"]
        out[f"pop_c{CUTOFF}_{w}"] = cut["population"]
        out[f"jobs_exp{HALF_LIFE}_{w}"] = dec["jobs"]
        out[f"pop_exp{HALF_LIFE}_{w}"] = dec["population"]
        out[f"grocery_{NTH_GROCERY}rd_{w}"] = nth["grocery_stores"]
        out[f"hospital_1st_{w}"] = hosp["hospitals"]
        out[f"tower_{w}"] = tower

        print(f"{w:12s} {time.time() - t0:5.0f}s  "
              f"jobs_c45 median {cut['jobs'].median():9,.0f} max {cut['jobs'].max():9,.0f} | "
              f"jobs_exp{HALF_LIFE} median {dec['jobs'].median():9,.0f} | "
              f"grocery_3rd median {nth['grocery_stores'].median():4.0f} min, "
              f"unreachable {out[f'grocery_{NTH_GROCERY}rd_{w}'].isna().sum()} | "
              f"hospital median {hosp['hospitals'].median():3.0f} min, "
              f"unreachable {out[f'hospital_1st_{w}'].isna().sum()} | "
              f"tower median {tower.median():3.0f} min, unreachable {out[f'tower_{w}'].isna().sum()}",
              flush=True)

    # Every origin has a self-pair, so cutoff/decay results cover all hexes;
    # fill any gaps in the sums with 0 (grocery stays NaN = not reachable).
    sums = [c for c in out.columns if c.startswith(("jobs_", "pop_"))]
    out[sums] = out[sums].fillna(0)
    out = out.reset_index(drop=True)
    out.to_parquet(PROCESSED / "hex_access.parquet", index=False)
    print(f"\nWrote {len(out):,} hexes x {len(out.columns) - 3} measures")


if __name__ == "__main__":
    main()
