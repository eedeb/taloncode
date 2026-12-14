export * as Jev from "./jev.js"

import { TalonKeys } from "@opencode/util/talon-keys"

/**
 * Jev is TypeSafe's decision model. It doesn't write text: it is handed a "state" and a set of typed questions and
 * answers every question in one pass, with a probability attached, in a few hundred milliseconds. Talon Code uses it to
 * decide what each turn actually needs (which skills, which tool signatures, which old tool outputs, how hard to
 * think), so the main model is sent less.
 *
 * Jev can only ever narrow a turn. A missing key, a slow answer or an error all mean "send what you would have sent".
 */

export const URL = TalonKeys.JEV_URL
export const MODEL = TalonKeys.JEV_MODEL
export const TIMEOUT_MS = 3000

export type Question =
  | { readonly type: "noul"; readonly instructions: string }
  | {
      readonly type: "choice"
      readonly instructions: string
      readonly criteria: Readonly<Record<string, string>>
    }

export type Answers = Readonly<Record<string, { readonly noul?: number | string; readonly choice?: string }>>

export const enabled = () => process.env.TALON_JEV !== "off" && TalonKeys.jevKey() !== undefined

export interface Result {
  readonly answers?: Answers
  readonly ms: number
  /** Why there are no answers, for the ledger. */
  readonly error?: string
}

/** One call: a state and its questions. Never throws. */
export async function ask(
  state: string,
  questions: Readonly<Record<string, Question>>,
  options: { readonly key?: string; readonly timeoutMs?: number; readonly fetch?: typeof fetch } = {},
): Promise<Result> {
  const key = options.key ?? TalonKeys.jevKey()
  const started = Date.now()
  if (!key) return { ms: 0, error: "no key" }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS)
  try {
    const response = await (options.fetch ?? fetch)(URL(), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL(), state, questions }),
      signal: controller.signal,
    })
    const ms = Date.now() - started
    if (!response.ok) return { ms, error: `status ${response.status}` }
    const body = (await response.json()) as { answers?: Answers }
    return body.answers ? { answers: body.answers, ms } : { ms, error: "no answers" }
  } catch (cause) {
    return { ms: Date.now() - started, error: controller.signal.aborted ? "timeout" : String(cause) }
  } finally {
    clearTimeout(timer)
  }
}

/** Probability Jev gave a yes/no question, or undefined when it didn't answer it. */
export function probability(answers: Answers | undefined, id: string): number | undefined {
  const value = answers?.[id]?.noul
  const parsed = typeof value === "string" ? Number.parseFloat(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined
}

export function choice(answers: Answers | undefined, id: string): string | undefined {
  const value = answers?.[id]?.choice
  return typeof value === "string" ? value : undefined
}

export const check = TalonKeys.checkJev
export const checkOpenAI = TalonKeys.checkOpenAI
