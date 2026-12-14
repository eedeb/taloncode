# Talon Code

A coding agent for your terminal that runs on **your own OpenAI key** and uses **Jev** to keep every request small.

Talon Code is a fork of [OpenCode](https://github.com/anomalyco/opencode) (MIT). The agent, the terminal UI, the tools
and the sessions are OpenCode's. What's Talon's: it starts on `gpt-6.1-terra`, it asks for two keys and nothing else, it
has Jev-driven token savings built into the request path, and it looks like Talon.

## Install

You need a terminal, `git`, and about 2.5 GB of free disk. The installer fetches [Bun](https://bun.sh) if you don't have it.

**macOS, Linux, WSL**

```bash
git clone https://github.com/eedeb/taloncode
cd taloncode
./install
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/eedeb/taloncode
cd taloncode
.\install.ps1
```

The installer installs the dependencies, writes a `taloncode` launcher to `~/.taloncode/bin`, adds that folder to your
`PATH`, and asks for your keys. Open a new terminal afterwards so the `PATH` change applies.

Options: `--no-modify-path`, `--skip-setup`, `--skip-deps`, `--dir <path>` (`-NoModifyPath`, `-SkipSetup`, `-SkipDeps`,
`-Dir` on Windows). Re-running the installer is safe.

## First run

```bash
cd ~/some-project
taloncode
```

The first time, it asks for two keys:

| Key | What it's for | Where to get it |
|---|---|---|
| **OpenAI API key** | the model (`gpt-6.1-terra`) | platform.openai.com |
| **Jev API key** | the savings below | typesafe.ai |

Both are checked with one free call each and saved to `~/.config/taloncode/keys.json` (readable only by you). Nothing is
sent anywhere else. Change them any time with `taloncode setup`; `taloncode setup --status` shows what's set.

Environment variables win over the file: `OPENAI_API_KEY`, `JEV_API_KEY` (or `TYPESAFE_API_KEY`).

## What Jev does

OpenCode's Code Mode puts the API of every tool and the whole skills catalog into the system prompt, and sends every old
tool output back on every step. Most turns need a sliver of that. Before each request, Jev (a small decision model, ~200 ms,
a fraction of a cent) answers yes/no questions about the turn, and Talon Code sends less:

| Saving | How it works |
|---|---|
| **Skills** | Every skill's description is clipped to a line; the ones Jev thinks the conversation could use keep their full text. The `skill` tool still loads any skill in full. |
| **Tool signatures** | Tools Jev says aren't needed (image and video generation, session tools…) shrink to a one-line entry. `search` brings the full signature back when the model wants it. The everyday tools (`read`, `shell`, `patch`) are always whole. |
| **Old tool outputs** | When a session is planned, big file reads and command outputs from earlier turns become a one-line stub, unless Jev says the conversation still needs them. Big scripts the model wrote are stubbed too. The model just runs the tool again if it needs one. Your stored session is never edited, only what's sent. |
| **Reasoning effort** | Off by default. `TALON_EFFORT=on` lets Jev rate how demanding the first request is and run easy ones at low effort and hard ones at high. A model or effort you pick yourself always wins. |

How it stays cheap with OpenAI's prompt cache (cached input costs 5% of fresh input on `gpt-6.1-terra`):

- **Plan when the cache is cold.** Changing anything near the front of a request (the system prompt, the reasoning
  effort, an old tool output) makes OpenAI re-read everything after it at full price. So a session is planned once, on its
  first request, and again only after it has sat idle long enough for the cache to expire. In between, every request is
  identical to the last one plus the new messages. The plan is saved to disk per session, so `taloncode run -c` or a
  restart doesn't change it.
- **Leaning wide.** Keeping something that wasn't needed costs a few hundred tokens; dropping something that was needed
  costs a wrong answer. Jev's thresholds are set well under 50%, and anything it doesn't answer is kept.

Measured with `bench/` on a real three-turn task: re-planning every turn dropped the cache hit rate from 85% to 58% and
made the run cost *more* than no savings at all; planning once brought it back to 82% and 9% under plain OpenCode. The
savings are mostly the cheaper first write of a session; once the cache is hot, a smaller prompt saves very little.

If Jev is slow (over 3 s), down, or has no key, nothing is withheld: Talon Code behaves like plain OpenCode, plus the
skill clipping.

```bash
taloncode savings          # what it has saved so far (estimates; see the note it prints)
taloncode savings --json
```

Every request appends one line to `~/.local/share/taloncode/savings.jsonl` (sizes and counts only, never any content).

Switches: `TALON_SAVINGS=off` (all of it), `TALON_PRUNE=off` (old outputs), `TALON_EFFORT=on` (effort rating), `TALON_JEV=off`
(no Jev calls). Set `JEV_URL` or `JEV_MODEL` to point at a gateway or another Jev version.

## Everyday use

| | |
|---|---|
| `taloncode` | open the terminal UI in the current folder |
| `taloncode run "fix the failing test"` | one prompt, no UI |
| `taloncode -c` | continue the last session |
| `taloncode models` | list the models your key can use |
| `taloncode setup` | change your keys |
| `taloncode savings` | what Jev has saved |
| `taloncode upgrade` | `git pull` and reinstall dependencies |

Inside the UI, `/models` switches models, `/theme` switches themes (Talon's night-and-gold is the default, with a paper-and-ink
light mode), and `/help` lists the rest.

## Where things live

| | |
|---|---|
| Keys | `~/.config/taloncode/keys.json` |
| Settings | `~/.config/taloncode/taloncode.json` (written on first run; edit freely) |
| Sessions and data | `~/.local/share/taloncode/` |
| Launcher and source | `~/.taloncode/` (or wherever you cloned) |

Talon Code keeps its own folders, so it can sit next to a regular OpenCode install without sharing or clobbering anything.
On Windows these are under `%USERPROFILE%\.config`, `.local\share` and `.taloncode`.

## Development

```bash
bun install
bun run --cwd packages/cli dev            # run from source
cd packages/core && bun test test/plugin/talon   # the savings tests
```

Where the Talon-specific code is:

- `packages/core/src/plugin/talon/` the savings plugin (`jev.ts`, `route.ts`, `prompt-trim.ts`, `history.ts`, `savings.ts`)
- `packages/util/src/talon-keys.ts` key storage and the key checks
- `packages/cli/src/talon/` the `setup`, `savings` and `upgrade` commands
- `packages/tui/src/eagle.ts`, `packages/tui/src/theme/assets/v2/talon.json` the eagle, wordmark and theme

Everything else is upstream, kept close to it so merges stay small. The OpenCode project's own contributor docs
(`AGENTS.md`, `CONTRIBUTING.md`) still describe the shared parts.

## License

MIT, as upstream. See [LICENSE](LICENSE). Talon Code is built on the work of the OpenCode contributors.
