#!/usr/bin/env bash
# Builds Talon Code as one compiled binary and installs it as /usr/local/bin/taloncode, plus taloncode-watch.
# Memory-capped for the 4 GB server; the swap is atomic, so a running taloncode keeps working until it exits.
set -euo pipefail
export PATH=/root/.bun/bin:$PATH
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT=/var/tmp/taloncode-dist
cd "$ROOT/packages/cli"
systemd-run --scope --quiet -p MemoryMax=2600M -p MemorySwapMax=0 -p CPUQuota=100% \
  timeout 1500 bun script/build.ts --single --skip-install --skip-web-ui --outdir="$OUT" > /var/tmp/taloncode-build.log 2>&1
BIN="$OUT/cli-linux-x64/bin/opencode"
[ -x "$BIN" ] || { echo "build failed, see /var/tmp/taloncode-build.log"; exit 1; }
"$BIN" --version >/dev/null
install -m 755 "$BIN" /usr/local/bin/taloncode.new
mv -f /usr/local/bin/taloncode.new /usr/local/bin/taloncode
install -m 755 "$ROOT/bench/watch.py" /usr/local/bin/taloncode-watch
echo "installed: $(taloncode --version) ($(git -C "$ROOT" rev-parse --short HEAD))"
