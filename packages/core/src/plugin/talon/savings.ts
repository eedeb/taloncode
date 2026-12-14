export * as TalonSavings from "./savings.js"

import fs from "node:fs"
import path from "node:path"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import { Path } from "@opencode/util/global"
import { Effect } from "effect"
import type { PluginInternal } from "../internal.js"
import { TalonHistory } from "./history.js"
import { Jev } from "./jev.js"
import { PromptTrim } from "./prompt-trim.js"
import { TalonRoute } from "./route.js"

/**
 * Talon Code's money savers, as one built-in plugin on the session's `context` hook: it runs for every model request
 * the agent loop makes, right before the request is built, and can rewrite the system prompt, the history and the
 * options. What it does, and why each part is safe:
 *
 *  1. Skills: every skill's description is clipped to a line; Jev picks the ones this conversation could use, and those
 *     keep their full text. (The `skill` tool still loads any skill in full.)
 *  2. Tool signatures: Code Mode lists the API of several tools in the prompt. Jev picks the ones this conversation
 *     could use; the others shrink to one line, and `search` brings the signature back.
 *  3. Old tool outputs: once a turn is a couple of turns old, a big file read or command output is replaced by a stub,
 *     unless Jev says the current request still needs it. Big scripts the model wrote are stubbed the same way.
 *  4. Effort: Jev rates how demanding the request is; easy ones run at low reasoning effort, hard ones at high.
 *
 * The prompt cache decides when any of this may change. Cached input is 20x cheaper than fresh input, and changing
 * anything near the front of a request (the system prompt, the reasoning effort, an old tool output) makes the provider
 * re-read everything after it at the cache-write price. Measured on a real session, re-planning every turn cost more
 * than it saved. So a session is planned once, when its cache is cold: on its first request, and again after an idle
 * gap longer than the cache lives. In between, the decisions are frozen and every request is byte-identical to the
 * last up to the new messages. Without a Jev key, or when Jev doesn't answer, nothing is withheld: only the plain
 * skill clipping runs.
 *
 * Lean is the default: every non-core signature and every skill shrinks to a line at plan time with no question asked,
 * because `search` and `skill` bring any of them back at the end of a request, where it costs nothing in cache terms (the
 * same trick FreeClaw plays with allowed_tools). TALON_LEAN=off has Jev pick which ones keep their full text instead.
 *
 * Switch it off with TALON_SAVINGS=off. Individual parts: TALON_PRUNE=off; TALON_EFFORT=on turns the effort rating on
 * (off by default: the output it saves is a rounding error next to a cache miss).
 */

export const SKILL_CLIP = 120
/** Signatures that are always kept in full: the everyday file and shell tools. */
export const CORE = new Set(["read", "shell", "patch", "edit", "write", "grep", "glob", "bash", "apply_patch"])
/** Old outputs and inputs are only asked about once this many characters are waiting. */
export const PRUNE_TRIGGER = 8_000
/**
 * A session's cache is treated as cold after this long without a request. OpenAI drops an idle prompt cache within an
 * hour at the latest, so past this a changed prefix costs nothing extra; before it, a re-plan could be a false alarm.
 * (FreeClaw's meter uses the same one-hour warm window.)
 */
export const COLD_AFTER_MS = 60 * 60_000
const DATE_LINE = /Today's date: [^\n]+/
/** A kept output is asked about again after this many user turns. */
export const REVIEW_AFTER = 6
const MAX_SESSIONS = 100

interface State {
  readonly skillsFull: Set<string>
  readonly sigKeep: Set<string>
  sigDecided: boolean
  readonly stubOut: Set<string>
  readonly stubIn: Set<string>
  readonly reviewed: Map<string, number>
  routeKey?: string
  difficulty?: TalonRoute.Difficulty
  /** Jev has answered for this session at least once. */
  planned: boolean
  lastAt?: number
  /** The "Today's date" line as of the last plan: the date is in the head of the prompt and must not roll over mid-session. */
  dateLine?: string
}

const states = new Map<string, State>()

// A session's plan is kept on disk too: `taloncode run -c`, a restarted server or a crash must not forget it, because a
// forgotten plan means a different prompt, which means a cache miss over the whole conversation.
const stateDir = () => process.env.TALON_STATE_DIR ?? path.join(Path.data, "savings-state")
const stateFile = (sessionID: string) => path.join(stateDir(), `${sessionID.replace(/[^\w.-]/g, "_")}.json`)
const STATE_KEEP_MS = 30 * 24 * 3600_000

function load(sessionID: string): State | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(sessionID), "utf8"))
    return {
      skillsFull: new Set(raw.skillsFull),
      sigKeep: new Set(raw.sigKeep),
      sigDecided: !!raw.sigDecided,
      stubOut: new Set(raw.stubOut),
      stubIn: new Set(raw.stubIn),
      reviewed: new Map(raw.reviewed),
      planned: !!raw.planned,
      routeKey: raw.routeKey,
      difficulty: raw.difficulty,
      lastAt: raw.lastAt,
      dateLine: raw.dateLine,
    }
  } catch {
    return undefined
  }
}

function save(sessionID: string, state: State) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    const data = {
      ...state,
      skillsFull: [...state.skillsFull],
      sigKeep: [...state.sigKeep],
      stubOut: [...state.stubOut],
      stubIn: [...state.stubIn],
      reviewed: [...state.reviewed],
    }
    const file = stateFile(sessionID)
    fs.writeFileSync(file + ".tmp", JSON.stringify(data))
    fs.renameSync(file + ".tmp", file)
  } catch {}
}

function sweep() {
  try {
    const cutoff = Date.now() - STATE_KEEP_MS
    for (const name of fs.readdirSync(stateDir())) {
      const file = path.join(stateDir(), name)
      if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file)
    }
  } catch {}
}

function stateFor(sessionID: string): State {
  const existing = states.get(sessionID)
  if (existing) {
    // Most recently used goes last.
    states.delete(sessionID)
    states.set(sessionID, existing)
    return existing
  }
  const fresh: State = load(sessionID) ?? {
    skillsFull: new Set(),
    sigKeep: new Set(),
    sigDecided: false,
    stubOut: new Set(),
    stubIn: new Set(),
    reviewed: new Map(),
    planned: false,
  }
  states.set(sessionID, fresh)
  if (states.size > MAX_SESSIONS) states.delete(states.keys().next().value!)
  if (!fresh.planned) sweep()
  return fresh
}

/** Forgets what is in memory (what a restart does); the saved plans stay on disk. */
export const reset = () => states.clear()

/** Forgets every plan, in memory and on disk. */
export function forget() {
  states.clear()
  try {
    fs.rmSync(stateDir(), { recursive: true, force: true })
  } catch {}
}

const off = (name: string) => process.env[name] === "off"

const messageText = (message: TalonHistory.Message) =>
  message.content
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n")
    .trim()

function recent(messages: ReadonlyArray<TalonHistory.Message>) {
  const out: Array<{ role: "user" | "assistant"; text: string }> = []
  // Everything before the current request: the last few user messages and the reply to the latest of them.
  const last = messages.findLastIndex((m) => m.role === "user")
  for (const message of messages.slice(0, last)) {
    const text = messageText(message)
    if (!text) continue
    if (message.role === "user") out.push({ role: "user", text })
    else if (message.role === "assistant") {
      const previous = out.at(-1)
      if (previous?.role === "assistant") out.pop()
      out.push({ role: "assistant", text })
    }
  }
  return out.slice(-4)
}

export interface Ledger {
  readonly append: (line: Record<string, unknown>) => void
}

const ledgerFile = () => path.join(Path.data, "savings.jsonl")

export function appendLedger(line: Record<string, unknown>) {
  try {
    fs.mkdirSync(path.dirname(ledgerFile()), { recursive: true })
    fs.appendFileSync(ledgerFile(), JSON.stringify({ t: new Date().toISOString(), ...line }) + "\n")
  } catch {}
}

/** The pure part of a request rewrite, so it can be tested without a session. */
export interface Rewrite {
  readonly system: ReadonlyArray<string>
  readonly messages: ReadonlyArray<TalonHistory.Message>
  readonly effort: string | undefined
  readonly report: {
    readonly turn: number
    readonly systemBefore: number
    readonly systemAfter: number
    readonly historyBefore: number
    readonly historyAfter: number
    readonly stubbedOutputs: number
    readonly stubbedInputs: number
    readonly effort?: string
    readonly difficulty?: string
    readonly jev?: { readonly ms: number; readonly questions: number; readonly error?: string }
  }
}

export interface Request {
  readonly sessionID: string
  readonly system: ReadonlyArray<string>
  readonly messages: ReadonlyArray<TalonHistory.Message>
  /** The model's variant when the user picked one; their choice wins over the automatic effort. */
  readonly variant?: string
  readonly provider: string
  readonly effortSet: boolean
  /** For tests: the current time in milliseconds. */
  readonly now?: number
}

export async function rewrite(request: Request, ask: typeof Jev.ask = Jev.ask): Promise<Rewrite> {
  const state = stateFor(request.sessionID)
  const messages = request.messages
  const turn = TalonHistory.turnCount(messages)
  const latestIndex = messages.findLastIndex((m) => m.role === "user" && messageText(m) !== "")
  const latest = latestIndex === -1 ? "" : messageText(messages[latestIndex]!)
  const key = `${turn}:${latest.length}:${latest.slice(0, 80)}`
  const now = request.now ?? Date.now()
  const cold = state.lastAt === undefined || now - state.lastAt > COLD_AFTER_MS
  state.lastAt = now
  let jev: Rewrite["report"]["jev"]

  // Plan only while the cache is cold (or Jev hasn't been heard from yet): then a changed prefix costs nothing extra.
  if (latest && key !== state.routeKey && (cold || !state.planned)) {
    state.routeKey = key
    const joined = request.system.join("\n")
    // Lean: ask nothing about skills and signatures. They all shrink to a line, and the model pulls any it needs back in
    // through `skill` and `search`, whose answers land at the end of the request and leave the cached prefix alone.
    const lean = process.env.TALON_LEAN !== "off"
    const skills = lean ? [] : PromptTrim.skills(joined)
    const signatures = lean ? [] : PromptTrim.signatures(joined).filter((s) => !CORE.has(s.id))
    state.dateLine = joined.match(DATE_LINE)?.[0]
    if (lean) {
      state.skillsFull.clear()
      state.sigKeep.clear()
      if (PromptTrim.signatures(joined).length > 0) state.sigDecided = true
      state.planned = true
    }

    // Old outputs and big inputs are cut in batches: only when enough is waiting.
    const aged = (id: string) => {
      const at = state.reviewed.get(id)
      return at === undefined || turn - at >= REVIEW_AFTER
    }
    const outputs = off("TALON_PRUNE")
      ? []
      : TalonHistory.eligible(messages).filter((o) => !state.stubOut.has(o.id) && aged(o.id))
    const inputs = off("TALON_PRUNE") ? [] : TalonHistory.inputs(messages).filter((i) => !state.stubIn.has(i.id))
    const waiting = outputs.reduce((n, o) => n + o.chars, 0) + inputs.reduce((n, i) => n + i.chars, 0)
    const askOutputs = waiting >= PRUNE_TRIGGER ? outputs : []

    const needJev = !lean || askOutputs.length > 0 || process.env.TALON_EFFORT === "on"
    if (TalonRoute.isTiny(latest)) {
      state.difficulty = "trivial"
    } else if (needJev && (Jev.enabled() || ask !== Jev.ask)) {
      const decision = await TalonRoute.decide(
        {
          request: latest,
          recent: recent(messages),
          skills,
          signatures,
          // Biggest first when there are too many to ask about, then oldest first for the question.
          outputs: askOutputs
            .toSorted((a, b) => b.chars - a.chars)
            .slice(0, TalonRoute.MAX_OUTPUTS)
            .toSorted((a, b) => a.turn - b.turn),
        },
        ask,
      )
      jev = { ms: decision.ms, questions: decision.questions, error: decision.error }
      if (!decision.error) {
        state.planned = true
        if (decision.difficulty) state.difficulty = decision.difficulty
        // A fresh plan replaces the old one: the cache is cold, so shrinking again is free.
        state.skillsFull.clear()
        state.sigKeep.clear()
        decision.skills.forEach((id) => state.skillsFull.add(id))
        // Only once Jev has answered: with no answer every signature stays.
        decision.signatures.forEach((id) => state.sigKeep.add(id))
        if (PromptTrim.signatures(joined).length > 0) state.sigDecided = true
        for (const output of askOutputs) {
          if (!decision.asked.has(output.id)) continue
          if (decision.keep.has(output.id)) state.reviewed.set(output.id, turn)
          else state.stubOut.add(output.id)
        }
        if (askOutputs.length > 0 || waiting >= PRUNE_TRIGGER) inputs.forEach((i) => state.stubIn.add(i.id))
      }
    }
  }

  // Apply what the session has decided so far.
  const systemBefore = request.system.reduce((n, text) => n + text.length, 0)
  const system = request.system.map((text) => {
    let next = state.dateLine ? text.replace(DATE_LINE, () => state.dateLine!) : text
    next = PromptTrim.clipSkills(next, state.skillsFull, SKILL_CLIP)
    if (state.sigDecided) {
      const drop = new Set(
        PromptTrim.signatures(next)
          .map((s) => s.id)
          .filter((id) => !CORE.has(id) && !state.sigKeep.has(id)),
      )
      next = PromptTrim.dropSignatures(next, drop)
    }
    return next
  })
  const applied = TalonHistory.apply(messages, state.stubOut, state.stubIn)
  save(request.sessionID, state)
  const effort =
    process.env.TALON_EFFORT !== "on" || request.provider !== "openai" || request.effortSet || (request.variant && request.variant !== "default")
      ? undefined
      : state.difficulty
        ? TalonRoute.EFFORT[state.difficulty]
        : undefined

  return {
    system,
    messages: applied.messages,
    effort,
    report: {
      turn,
      systemBefore,
      systemAfter: system.reduce((n, text) => n + text.length, 0),
      historyBefore: TalonHistory.size(messages),
      historyAfter: TalonHistory.size(applied.messages),
      stubbedOutputs: applied.outputs,
      stubbedInputs: applied.inputs,
      effort,
      difficulty: state.difficulty,
      jev,
    },
  }
}

export const Plugin = define({
  id: "taloncode.savings",
  effect: Effect.fn("TalonSavings")(function* (ctx) {
    if (off("TALON_SAVINGS")) return
    const hook = (event: SessionContext) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          rewrite({
            sessionID: event.sessionID,
            system: event.system.map((part) => part.text),
            messages: event.messages as unknown as TalonHistory.Message[],
            variant: event.model.variant,
            provider: event.model.providerID,
            effortSet: event.options.reasoningEffort !== undefined,
          }),
        )
        result.system.forEach((text, i) => {
          const part = event.system[i]!
          if (part.text !== text) event.system[i] = { ...part, text }
        })
        event.messages = result.messages as unknown as typeof event.messages
        if (result.effort !== undefined) event.options.reasoningEffort = result.effort
        appendLedger({ session: event.sessionID.slice(-8), ...result.report })
      }).pipe(Effect.catchCause(() => Effect.void))
    yield* ctx.session.hook("context", hook)
  }),
} satisfies PluginInternal.InternalPlugin)
