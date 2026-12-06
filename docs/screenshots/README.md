# Dashboard Screenshots

Capture real screenshots from the read-only Streamlit dashboard (`make dashboard`) **only after** running `make data && make pipeline && make bench` on real IMD + NWIC + India-WRIS data, and save them here using these filenames:

1. `dashboard_overview.png` — **Warehouse Overview** tab showing real Gold Star Schema row counts and `ST_Within` Cauvery grid cell count.
2. `dashboard_rainfall.png` — **Basin Rainfall** tab showing daily and complete-window 3-day / 7-day rolling rainfall.
3. `dashboard_rivers.png` — **River Gauges** tab showing real CWC station water-level / discharge series and annual warning/danger exceedances.

Once saved, uncomment the three image lines under **Application Screenshots** in `README.md` and commit them:

```bash
git add docs/screenshots/*.png README.md
git commit -m "docs(readme): add real Streamlit dashboard screenshots from 2014-2024 warehouse"
```
