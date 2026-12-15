#!/usr/bin/env python3
"""Runs the bench's three-turn task through FreeClaw's own agent (its Developer tools), headless, against the bench proxy.

  FC_DIR=/var/tmp/fc-main python3 bench/fc_run.py <label>

FC_DIR is a clean checkout (never the live install): this writes a .env and a test user into it. The agent talks to
http://127.0.0.1:8898/<label>/v1 with the Responses API, so bench/proxy.py logs every request the same way it does for
Talon Code. No Jev key is set, so FreeClaw runs unrouted, like Talon Code's lean mode.
"""
import json, os, shutil, subprocess, sys, time
label = sys.argv[1]
FC = os.environ.get("FC_DIR", "/var/tmp/fc-main")
HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get("BENCH_MODEL", "gpt-6.1-terra")
PORT = os.environ.get("BENCH_PORT", "8898")
USER = "bench" + label.replace("-", "").replace("_", "")[:20]

os.chdir(FC); sys.path.insert(0, FC)
lst = lambda v: "'" + json.dumps(v) + "'"
open(os.path.join(FC, ".env"), "w").write("\n".join([
    f"PROVIDER_NAMES={lst(['bench'])}", f"PROVIDER_URLS={lst([f'http://127.0.0.1:{PORT}/{label}/v1'])}",
    f"PROVIDER_KEYS={lst(['sk-bench'])}", f"PROVIDER_MODELS={lst([MODEL])}", f"PROVIDER_ENABLED={lst([True])}",
    f"PROVIDER_APIS={lst(['responses'])}", ""]))
for k in ("TYPESAFE_API_KEY", "JEV_API_KEY", "OPENAI_API_KEY"): os.environ.pop(k, None)

from src import agent, approvals, users   # noqa: E402  (after .env exists)
user_dir = os.path.join(FC, "Flask", "static", USER)
if os.path.isdir(user_dir): shutil.rmtree(user_dir)
if not users.user_exists(USER): users.create_user(USER)
NAME = os.environ.get("PROJECT_NAME", "inventory")
proj = os.path.join(user_dir, "files", "projects", NAME)
os.makedirs(proj, exist_ok=True)
if os.environ.get("PROJECT_SRC"): shutil.copytree(os.environ["PROJECT_SRC"], proj, dirs_exist_ok=True)
else: subprocess.run([sys.executable, os.path.join(HERE, "fixture.py"), proj], check=True)
agent.refresh_tools(USER)
users.activate_session(USER, interactive=True)

TASK = os.environ.get("TASK", "bug")
PROMPTS = [p.replace("{where}", f"In my project '{NAME}': ") for p in json.load(open(os.path.join(HERE, "tasks.json")))[TASK]]
for i, prompt in enumerate(PROMPTS, 1):
    calls = reqs = 0; text = ""
    for ev in agent.agent_stream(user_input=prompt):
        t = ev.get("type")
        if t == "provider": reqs += 1
        elif t == "tool_call": calls += 1
        elif t == "token": text += ev.get("text", "")
        elif t == "approval_request": approvals.resolve(ev.get("id"), "once")
    print(f"turn {i}: {reqs} requests, {calls} tool calls :: {text.strip()[-160:]!r}", flush=True)
