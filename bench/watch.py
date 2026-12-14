#!/usr/bin/env python3
"""Talon Code usage monitor. Reads the session database (read-only) and the savings ledger.

  taloncode-watch              per-session summary of the latest sessions
  taloncode-watch -s <id>      every request of one session (id prefix is fine)
  taloncode-watch -n 20        more sessions
  taloncode-watch --db PATH    another data dir's opencode.db

Columns: requests, input tokens (cached + fresh), cache hit share, fresh tokens, output tokens, cost as opencode
recorded it. A request whose cache read is far below what the previous request had cached is flagged MISS: the prompt
prefix changed or the cache expired there.
"""
import argparse, json, os, sqlite3, time
ap = argparse.ArgumentParser()
ap.add_argument("-s", "--session"); ap.add_argument("-n", type=int, default=8); ap.add_argument("--db")
a = ap.parse_args()
data = os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share"))
import glob
cands = sorted(glob.glob(os.path.join(data, "taloncode", "opencode*.db")), key=os.path.getmtime, reverse=True)
db = a.db or (cands[0] if cands else os.path.join(data, "taloncode", "opencode.db"))
c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
ledger = os.path.join(os.path.dirname(db), "savings.jsonl")
led = {}
if os.path.exists(ledger):
    for l in open(ledger):
        try: r = json.loads(l)
        except Exception: continue
        led.setdefault(r.get("session"), []).append(r)

def msgs(sid):
    out = []
    for t, d in c.execute("select time_created, data from session_message where session_id=? and type='assistant' order by seq", (sid,)):
        m = json.loads(d)
        tk = m.get("tokens") or {}
        if not tk: continue
        out.append(dict(t=t / 1000, model=(m.get("model") or {}).get("id", "?"), inp=tk.get("input", 0), out=tk.get("output", 0),
                        read=(tk.get("cache") or {}).get("read", 0), write=(tk.get("cache") or {}).get("write", 0), cost=m.get("cost") or 0))
    return out

# opencode stores input net of the cache: total prompt = input + cache.read + cache.write, fresh = input + cache.write
def total_in(m): return m["inp"] + m["read"] + m["write"]
def fmt_t(t): return time.strftime("%m-%d %H:%M", time.localtime(t))

if a.session:
    sid = next((r[0] for r in c.execute("select id from session_v2 where id like ? order by time_created desc", (a.session + "%",))), None)
    if not sid: raise SystemExit("no such session")
    prev = None
    print(f"session {sid}")
    print(f"{'#':>3} {'time':>11} {'model':14} {'input':>7} {'cached':>7} {'fresh':>7} {'out':>5} {'cost$':>8}  note")
    for i, m in enumerate(msgs(sid), 1):
        tin = total_in(m); note = ""
        if prev and prev["model"] == m["model"]:
            gap = m["t"] - prev["t"]
            if m["read"] < 0.5 * (prev["read"] + prev["write"] + prev["inp"]) and tin > 2000:
                note = f"MISS (idle {gap/60:.0f} min)" if gap > 300 else "MISS"
        print(f"{i:3} {fmt_t(m['t']):>11} {m['model'][:14]:14} {tin:7} {m['read']:7} {tin-m['read']:7} {m['out']:5} {m['cost']:8.4f}  {note}")
        prev = m
    raise SystemExit
print(f"{'session':10} {'when':>11} {'reqs':>4} {'input':>8} {'cached%':>7} {'fresh':>7} {'output':>6} {'cost$':>7} {'miss':>4}  title")
rows = list(c.execute("select id, title, time_created from session_v2 order by time_created desc limit ?", (a.n,)))
grand = [0, 0, 0, 0.0]
for sid, title, tc in rows:
    ms = msgs(sid)
    if not ms: continue
    tin = sum(total_in(m) for m in ms); rd = sum(m["read"] for m in ms)
    miss = 0; prev = None
    for m in ms:
        if prev and prev["model"] == m["model"] and m["read"] < 0.5 * (prev["read"] + prev["write"] + prev["inp"]) and total_in(m) > 2000: miss += 1
        prev = m
    cost = sum(m["cost"] for m in ms)
    grand[0] += len(ms); grand[1] += tin; grand[2] += rd; grand[3] += cost
    print(f"{sid[-8:]:10} {fmt_t(tc / 1000):>11} {len(ms):4} {tin:8} {100*rd/max(tin,1):6.1f}% {tin-rd:7} {sum(m['out'] for m in ms):6} {cost:7.3f} {miss:4}  {(title or '')[:40]}")
if grand[0]: print(f"{'total':10} {'':>11} {grand[0]:4} {grand[1]:8} {100*grand[2]/max(grand[1],1):6.1f}% {grand[1]-grand[2]:7} {'':>6} {grand[3]:7.3f}")
