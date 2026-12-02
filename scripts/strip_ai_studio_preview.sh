#!/usr/bin/env bash
# Removes AI Studio web-preview scaffolding so the repository is a single-stack
# Python + DuckDB + dbt + Airflow + Streamlit submission for GitHub / DEAI review.
#
# Usage:
#   bash scripts/strip_ai_studio_preview.sh           # dry-run (lists paths only)
#   bash scripts/strip_ai_studio_preview.sh --apply   # deletes listed files

set -euo pipefail

APPLY=0
if [[ "${1:-}" == "--apply" ]]; then
  APPLY=1
fi

TARGETS=(
  "metadata.json"
  "server.ts"
  "index.html"
  "package.json"
  "bun.lock"
  "tsconfig.json"
  "vite.config.ts"
  "src"
  "backend"
  "lakehouse/bronze/raw/sample_cwc_river_levels_2024_2025.csv"
  "lakehouse/bronze/raw/sample_imd_gridded_rainfall_2024_2025.csv"
)

echo "IndiaFloodLake — Pure-Python Submission Clean-up"
if [[ "$APPLY" -eq 0 ]]; then
  echo "[DRY RUN] The following AI Studio TypeScript/web-preview files would be removed:"
fi

for target in "${TARGETS[@]}"; do
  if [[ -e "$target" ]]; then
    if [[ "$APPLY" -eq 1 ]]; then
      rm -rf "$target"
      echo "  removed: $target"
    else
      echo "  would remove: $target"
    fi
  fi
done

if [[ "$APPLY" -eq 0 ]]; then
  echo ""
  echo "Re-run with --apply (or run 'make clean-ai-studio') on your local clone before pushing to GitHub."
else
  echo ""
  echo "Clean-up complete. Your repo is now a pure Python + dbt + DuckDB + Streamlit stack."
  echo "Run 'make dashboard' to launch the read-only Streamlit UI."
fi
