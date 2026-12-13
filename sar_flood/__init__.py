"""Sentinel-1 SAR flood mapping for the Cauvery flood events in
`ingestion/data/historical_flood_events.csv`.

Pipeline (one module per phase):
    gee_export   -> pre/post Sentinel-1 GRD (IW, VV+VH) image pairs per event   (Phase 1)
    preprocess   -> dB / speckle filtering / normalisation                       (Phase 2-3)
    baseline     -> Otsu + change detection, permanent-water and slope masks     (Phase 2)
    model        -> U-Net (trained on Sen1Floods11 in Colab) + local inference   (Phase 3)
    evaluate     -> IoU / precision / recall / F1 written to results/metrics.json (Phase 4)
    area, load_duckdb -> flooded km^2 per event into the Bronze/Gold layers      (Phase 5)

All reported numbers must come from files these scripts write under `sar_flood/results/`.
"""
