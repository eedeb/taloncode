import fs from "node:fs"
import path from "node:path"
import { Path } from "@opencode/util/global"

interface Line {
  t: string
  session: string
  turn: number
  systemBefore: number
  systemAfter: number
  historyBefore: number
  historyAfter: number
  stubbedOutputs: number
  stubbedInputs: number
  effort?: string
  difficulty?: string
  jev?: { ms: number; questions: number; error?: string }
}

export const file = () => path.join(Path.data, "savings.jsonl")

export function read(): Line[] {
  try {
    return fs
      .readFileSync(file(), "utf8")
      .split("\n")
      .flatMap((line) => {
        try {
          return line.trim() ? [JSON.parse(line) as Line] : []
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

export interface Summary {
  readonly requests: number
  readonly sessions: number
  readonly since?: string
  /** Estimated tokens (4 characters each) the requests would have carried without the savings plugin. */
  readonly tokensBefore: number
  readonly tokensAfter: number
  readonly tokensSaved: number
  readonly systemSaved: number
  readonly historySaved: number
  readonly outputsStubbed: number
  readonly jev: { readonly calls: number; readonly failed: number; readonly averageMs: number }
  readonly efforts: Readonly<Record<string, number>>
}

export function summarize(lines: readonly Line[]): Summary {
  const sessions = new Set<string>()
  let system = 0
  let history = 0
  let before = 0
  let after = 0
  let outputs = 0
  let calls = 0
  let failed = 0
  let ms = 0
  const efforts: Record<string, number> = {}
  for (const line of lines) {
    sessions.add(line.session)
    system += Math.max(0, line.systemBefore - line.systemAfter)
    history += Math.max(0, line.historyBefore - line.historyAfter)
    before += line.systemBefore + line.historyBefore
    after += line.systemAfter + line.historyAfter
    outputs += line.stubbedOutputs
    if (line.jev) {
      calls++
      ms += line.jev.ms
      if (line.jev.error) failed++
    }
    const effort = line.effort ?? "default"
    efforts[effort] = (efforts[effort] ?? 0) + 1
  }
  const tokens = (chars: number) => Math.round(chars / 4)
  return {
    requests: lines.length,
    sessions: sessions.size,
    since: lines[0]?.t,
    tokensBefore: tokens(before),
    tokensAfter: tokens(after),
    tokensSaved: tokens(before - after),
    systemSaved: tokens(system),
    historySaved: tokens(history),
    outputsStubbed: outputs,
    jev: { calls, failed, averageMs: calls ? Math.round(ms / calls) : 0 },
    efforts,
  }
}

const n = (value: number) => value.toLocaleString("en-US")

export function format(summary: Summary) {
  if (summary.requests === 0) {
    return "No requests recorded yet. Use Talon Code for a while, then run this again."
  }
  const percent = summary.tokensBefore > 0 ? Math.round((summary.tokensSaved / summary.tokensBefore) * 100) : 0
  const efforts = Object.entries(summary.efforts)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ")
  return [
    `Talon Code savings since ${summary.since?.slice(0, 10)}`,
    "",
    `  Requests              ${n(summary.requests)} across ${n(summary.sessions)} sessions`,
    `  Would have sent       ${n(summary.tokensBefore)} tokens of prompt and history (estimated)`,
    `  Actually sent         ${n(summary.tokensAfter)} tokens`,
    `  Saved                 ${n(summary.tokensSaved)} tokens (${percent}%)`,
    `    from the prompt     ${n(summary.systemSaved)}  (skills and tool signatures)`,
    `    from history        ${n(summary.historySaved)}  (${n(summary.outputsStubbed)} old tool outputs stubbed)`,
    `  Reasoning effort      ${efforts}`,
    `  Jev                   ${n(summary.jev.calls)} calls, ${summary.jev.averageMs} ms on average, ${n(summary.jev.failed)} failed`,
    "",
    "Token counts are estimates (4 characters each) and count every request in full; your provider's prompt cache",
    "already discounts repeated prefixes, so the dollars saved are smaller than the tokens suggest. Lower reasoning",
    "effort on easy turns saves output tokens on top of this, which isn't counted here.",
  ].join("\n")
}
