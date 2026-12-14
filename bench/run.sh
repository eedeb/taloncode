#!/usr/bin/env bash
# usage: bench/run.sh <label> [VAR=value ...]   runs the 3-turn task on a fresh fixture through the proxy
# The proxy (bench/proxy.ts) must already be running. One run at a time: this box is small.
set -u
label="$1"; shift
HERE="$(cd "$(dirname "$0")" && pwd)"
W="${BENCH_WORK:-/var/tmp/cachebench}/$label"
rm -rf "$W"; mkdir -p "$W/home/config/taloncode" "$W/proj"
python3 "$HERE/fixture.py" "$W/proj"
cat > "$W/proj/bunfig.toml" <<EOF
preload = ["$HERE/../packages/cli/node_modules/@opentui/solid/scripts/preload.js"]
EOF
cat > "$W/home/config/taloncode/taloncode.json" <<EOF
{"model":"openai/gpt-6.1-terra","update":"disable","share":"disabled","providers":{"openai":{"settings":{"baseURL":"http://127.0.0.1:8898/$label/v1"}}}}
EOF
export PATH=/root/.bun/bin:$PATH
export XDG_CONFIG_HOME="$W/home/config" XDG_DATA_HOME="$W/home/data" XDG_STATE_HOME="$W/home/state" XDG_CACHE_HOME="$W/home/cache"
export OPENAI_API_KEY=sk-bench JEV_API_KEY=bench-jev JEV_URL="http://127.0.0.1:8898/$label/v1/systemone"
for kv in "$@"; do export "$kv"; done
cd "$W/proj"
tc() { systemd-run --scope --quiet -p MemoryMax=1800M -p MemorySwapMax=0 -p CPUQuota=100% timeout 420 bun "$HERE/../packages/cli/src/index.ts" "$@"; }
tc run --auto "Run python3 tests/test_report.py, find why test_totals fails, and fix it. Be brief." 2>&1 | tail -3
tc run --auto -c "Print the first 40 lines of data/items.csv, then add a function low_stock(items, n) to inventory/report.py that returns the items with qty below n, and add a test for it. Run the tests. Be brief." 2>&1 | tail -3
tc run --auto -c "In 3 bullets, what did you change and why?" 2>&1 | tail -6
