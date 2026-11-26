#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then
  set -a
  source .env
  set +a
fi
fund=0
broadcast=0
args=()
for arg in "$@"; do
  if [[ "$arg" == --fund ]]; then fund=1; else args+=("$arg"); fi
  if [[ "$arg" == --broadcast ]]; then broadcast=1; fi
done
if [[ "$fund" == 1 ]]; then
  [[ "$broadcast" == 1 ]] || { echo '--fund requires --broadcast' >&2; exit 1; }
  bash script/deploy.sh fund source --broadcast
fi
node script/e2e.mjs "${args[@]}"
