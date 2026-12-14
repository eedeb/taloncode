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
 * Everything that changes the prompt prefix only ever moves one way during a session (a skill or signature kept stays
 * kept, a stub stays a stub) and old outputs are stubbed in batches, so the provider's prompt cache keeps working
 * between cuts. Without a Jev key, or when Jev doesn't answer, nothing is withheld: only the plain skill clipping runs.
 *
 * Switch it off with TALON_SAVINGS=off. Individual parts: TALON_EFFORT=off, TALON_PRUNE=off.
 */

export const SKILL_CLIP = 120
/** Signatures that are always kept in full: the everyday file and shell tools. */
export const CORE = new Set(["read", "shell", "patch", "edit", "write", "grep", "glob", "bash", "apply_patch"])
/** Old outputs and inputs are only cut once this many characters are waiting, so the cache moves in batches. */
export const PRUNE_TRIGGER = 20_000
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
}

const states = new Map<string, State>()

function stateFor(sessionID: string): State {
  const existing = states.get(sessionID)
  if (existing) {
    // Most recently used goes last.
    states.delete(sessionID)
    states.set(sessionID, existing)
    return existing
  }
  const fresh: State = {
    skillsFull: new Set(),
    sigKeep: new Set(),
    sigDecided: false,
    stubOut: new Set(),
    stubIn: new Set(),
    reviewed: new Map(),
  }
  states.set(sessionID, fresh)
  if (states.size > MAX_SESSIONS) states.delete(states.keys().next().value!)
  return fresh
}

export const reset = () => states.clear()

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
}

export async function rewrite(request: Request, ask: typeof Jev.ask = Jev.ask): Promise<Rewrite> {
  const state = stateFor(request.sessionID)
  const messages = request.messages
  const turn = TalonHistory.turnCount(messages)
  const latestIndex = messages.findLastIndex((m) => m.role === "user" && messageText(m) !== "")
  const latest = latestIndex === -1 ? "" : messageText(messages[latestIndex]!)
  const key = `${turn}:${latest.length}:${latest.slice(0, 80)}`
  let jev: Rewrite["report"]["jev"]

  if (latest && key !== state.routeKey) {
    state.routeKey = key
    const joined = request.system.join("\n")
    const skills = PromptTrim.skills(joined).filter((s) => !state.skillsFull.has(s.id))
    const signatures = PromptTrim.signatures(joined).filter((s) => !CORE.has(s.id) && !state.sigKeep.has(s.id))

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

    if (TalonRoute.isTiny(latest)) {
      state.difficulty = "trivial"
    } else if (Jev.enabled() || ask !== Jev.ask) {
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
        if (decision.difficulty) state.difficulty = decision.difficulty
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
    let next = PromptTrim.clipSkills(text, state.skillsFull, SKILL_CLIP)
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
  const effort =
    off("TALON_EFFORT") || request.provider !== "openai" || request.effortSet || (request.variant && request.variant !== "default")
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
