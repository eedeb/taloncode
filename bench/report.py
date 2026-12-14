#!/usr/bin/env python3
"""usage: report.py [label ...]   summarizes bench/out/<label>/requests.jsonl"""
import json, sys, os, glob
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
labels = sys.argv[1:] or sorted(d for d in os.listdir(out) if os.path.isdir(os.path.join(out, d)))
print(f"{'label':14} {'reqs':>4} {'input':>8} {'cached%':>7} {'fresh':>7} {'output':>6} {'cost$':>7} {'jev':>4}  effort / cache breaks (first changed item)")
for l in labels:
    f = os.path.join(out, l, "requests.jsonl")
    if not os.path.exists(f): continue
    rows = [json.loads(x) for x in open(f)]
    oa = [r for r in rows if r.get("kind") == "openai" and "input" in r and r["model"].find("terra") >= 0]
    jev = [r for r in rows if r.get("kind") == "jev"]
    i = sum(r["input"] for r in oa); c = sum(r["cached"] for r in oa)
    fr = sum(r["fresh"] for r in oa); o = sum(r["output"] for r in oa)
    usd = sum(r["usd"] for r in oa)
    eff = "".join({"low": "l", "high": "H", None: "."}.get(r["effort"], "?") for r in oa)
    br = [r["firstChanged"] for r in oa if r.get("firstChanged") is not None]
    print(f"{l:14} {len(oa):4} {i:8} {100*c/max(i,1):6.1f}% {fr:7} {o:6} {usd:7.4f} {len(jev):4}  {eff}  breaks={br}")
sp = os.path.join(out, "spend.json")
if os.path.exists(sp): print("total spent (worst case, writes charged):", json.load(open(sp)))
