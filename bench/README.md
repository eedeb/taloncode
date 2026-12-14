# Cache bench

Measures what Talon Code's savings do to the OpenAI bill, using real requests and a hard spend cap.

```bash
# 1. the proxy: logs every request's tokens, cost and where the prompt prefix changed; refuses past the cap
set -a; . /path/to/env-with-OPENAI_API_KEY-and-JEV_API_KEY; set +a
BENCH_CAP_USD=0.9 bun bench/proxy.ts &

# 2. runs (one at a time): a fresh fixture project, three turns, through the proxy
bench/run.sh base TALON_SAVINGS=off     # plain OpenCode behaviour
bench/run.sh cur                        # the default
bench/run.sh noprune TALON_PRUNE=off

# 3. compare
bench/report.py
```

`report.py` columns: requests, input tokens, cached share, fresh (uncached) tokens, output tokens, cost (cache writes
charged at the 30-minute write price, so it's a worst case), Jev calls, the effort of each request (`.` default, `l`
low, `H` high) and `breaks`: the index of the first prompt item that changed since the previous request in the same
session. Anything but `[]` means the provider's cache stopped matching there and the rest of the prompt was re-read at
full price. Index 1 is the reasoning/text settings, index 2 the system prompt, and 3 onward the conversation.

`ttl.py` measures how long a prompt stays cached (writes a few prompts, re-reads each after a different idle gap).

Run results live in `bench/out/` (not committed): `<label>/requests.jsonl` and `spend.json`, the running total the proxy
checks against the cap.
