#!/usr/bin/env python3
"""Measures how long OpenAI keeps a prompt cached. Writes N distinct ~5k-token prompts, then re-reads each once after
its own idle gap (a read refreshes the cache, so each prompt is only read once). Goes through the bench proxy so the
spend is capped and logged. usage: ttl.py [minutes ...]   (default 6 12 20 35; the last one is also run with 24h)"""
import json, random, sys, time, urllib.request
gaps = [float(x) for x in sys.argv[1:]] or [6, 12, 20, 35]
probes = [(g, None) for g in gaps] + [(gaps[-1], "24h")]
def text(seed):
    r = random.Random(seed)
    words = ["amber","north","quiet","river","stone","lamp","orbit","velvet","copper","maple","tunnel","signal","harbor","pixel","garden","engine"]
    return " ".join(r.choice(words) + str(r.randint(0, 999)) for _ in range(2600))
def call(seed, retention):
    body = {"model": "gpt-6.1-terra", "input": [{"role": "user", "content": text(seed) + "\n\nReply with the single word: ok"}],
            "max_output_tokens": 16, "prompt_cache_key": f"ttl-{seed}", "store": False, "stream": True}
    if retention: body["prompt_cache_retention"] = retention
    req = urllib.request.Request("http://127.0.0.1:8898/ttl/v1/responses", json.dumps(body).encode(),
                                 {"content-type": "application/json", "authorization": "Bearer x"})
    out = urllib.request.urlopen(req, timeout=120).read().decode()
    for line in out.splitlines():
        if '"response.completed"' in line:
            u = json.loads(line[6:])["response"]["usage"]
            return u["input_tokens"], u["input_tokens_details"]["cached_tokens"]
    return None
seed0 = int(time.time()) % 100000
t0 = time.time()
res = []
for i, (g, ret) in enumerate(probes):
    r = call(seed0 + i, ret); print(f"write probe {i} retention={ret}: {r}", flush=True)
start = time.time()
for i, (g, ret) in sorted(enumerate(probes), key=lambda p: p[1][0]):
    wait = start + g * 60 - time.time()
    if wait > 0: time.sleep(wait)
    r = call(seed0 + i, ret)
    line = f"gap {g:>4} min retention={ret}: input/cached = {r}"
    print(line, flush=True); res.append(line)
