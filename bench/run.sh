#!/usr/bin/env bash
# usage: bench/run.sh <label> [VAR=value ...]   runs the 3-turn task on a fresh fixture through the proxy
# The proxy (bench/proxy.ts) must already be running. One run at a time: this box is small.
set -u
label="$1"; shift
HERE="$(cd "$(dirname "$0")" && pwd)"
W="${BENCH_WORK:-/var/tmp/cachebench}/$label"
rm -rf "$W"; mkdir -p "$W/home/config/taloncode" "$W/proj"
if [ -n "${PROJECT_SRC:-}" ]; then cp -r "$PROJECT_SRC"/. "$W/proj"/; else python3 "$HERE/fixture.py" "$W/proj"; fi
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
export TASK="${TASK:-bug}"
python3 - "$HERE/tasks.json" > "$W/prompts.txt" <<'PY'
import json, sys
for p in json.load(open(sys.argv[1]))[__import__("os").environ["TASK"]]: print(p.replace("{where}", ""))
PY
first=1
while IFS= read -r prompt; do
  if [ $first = 1 ]; then tc run --auto "$prompt" 2>&1 | tail -2; first=0; else tc run --auto -c "$prompt" 2>&1 | tail -2; fi
done < "$W/prompts.txt"
