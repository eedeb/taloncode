export * as TalonRoute from "./route.js"

import { Jev } from "./jev.js"
import type { Output } from "./history.js"
import { PromptTrim } from "./prompt-trim.js"

/**
 * One Jev call per user turn. Everything the savings plugin decides comes from its answers:
 *
 *   effort      how hard the request is, which sets the reasoning effort
 *   skills      which skills get their full description in the prompt (the rest are clipped)
 *   signatures  which tool signatures stay in the prompt (the rest are one line; `search` finds them)
 *   outputs     which old tool outputs the request still needs (the rest become stubs)
 *
 * Leaning wide is deliberate: something kept that wasn't needed costs a few hundred tokens, something dropped that was
 * needed costs a wrong answer or a repeated tool call. So the thresholds sit well under 0.5.
 */

export const THRESHOLD = { skill: 0.3, signature: 0.3, output: 0.3 }

export const MAX_SKILLS = 80
export const MAX_SIGNATURES = 12
export const MAX_OUTPUTS = 30

export type Difficulty = "trivial" | "simple" | "standard" | "hard"

export const DIFFICULTY: Record<Difficulty, string> = {
  trivial: "A greeting, thanks, a yes/no go-ahead, or a one-word reply. No real work to do.",
  simple:
    "A small, well-specified task: a one-line fix, a rename, reading or explaining one file, running one command, answering a quick question.",
  standard:
    "Ordinary development work: building a feature across a few files, fixing a bug with a known cause, writing tests, reviewing a diff.",
  hard: "Needs deep reasoning: a bug with an unknown cause, architecture or design decisions, a refactor across many files, security or performance analysis, or something ambiguous where a mistake is costly.",
}

/** The reasoning effort a difficulty maps to; `undefined` leaves the model's own default alone. */
export const EFFORT: Record<Difficulty, string | undefined> = {
  trivial: "low",
  simple: "low",
  standard: undefined,
  hard: "high",
}

// Greetings, thanks and a laugh can't need anything. Deliberately not "ok", "yes" or "do it": those are go-aheads for
// something just offered, and need what it needs.
const TINY = new RegExp(
  "^\\s*(hi+|hey+|hello+|yo|hiya|howdy|good (morning|afternoon|evening|night)|" +
    "thanks?( you| so much| a lot)?|thank you( so much)?|thx|ty|cheers|" +
    "cool|nice|great|awesome|perfect|lol+|haha+|wow)" +
    "[\\s!.,~]*(\\w+)?[\\s!.,~]*$",
  "i",
)

export const isTiny = (text: string) => text.length > 0 && text.length <= 40 && TINY.test(text)

export interface Input {
  /** The user's latest message. */
  readonly request: string
  /** Recent earlier user messages and the last reply, oldest first, so a short follow-up can be understood. */
  readonly recent: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>
  /** Skills that aren't already in full. */
  readonly skills: ReadonlyArray<PromptTrim.SkillEntry>
  /** Signatures that aren't already kept. */
  readonly signatures: ReadonlyArray<PromptTrim.SignatureUnit>
  /** Old outputs that could become stubs, biggest first. */
  readonly outputs: ReadonlyArray<Output>
}

export interface Decision {
  readonly difficulty?: Difficulty
  readonly skills: ReadonlySet<string>
  readonly signatures: ReadonlySet<string>
  /** Outputs Jev says the request still needs. Anything else that was asked about may be stubbed. */
  readonly keep: ReadonlySet<string>
  /** The ids of the outputs Jev answered about; the others are left as they are. */
  readonly asked: ReadonlySet<string>
  readonly ms: number
  readonly questions: number
  readonly error?: string
}

const one = (text: string, limit: number) => PromptTrim.clip(text, limit)

export function build(input: Input) {
  const skills = input.skills.slice(0, MAX_SKILLS)
  const signatures = input.signatures.slice(0, MAX_SIGNATURES)
  const outputs = input.outputs.slice(0, MAX_OUTPUTS)
  const lines: string[] = []
  if (skills.length) {
    lines.push("SKILLS:")
    skills.forEach((s, i) => lines.push(`[sk_${i}] ${s.name}: ${one(s.description, 150)}`))
    lines.push("")
  }
  if (signatures.length) {
    lines.push("TOOLS:")
    signatures.forEach((s, i) => lines.push(`[sig_${i}] ${s.label}${s.description ? ": " + one(s.description, 150) : ""}`))
    lines.push("")
  }
  if (outputs.length) {
    lines.push("EARLIER TOOL OUTPUTS, oldest first:")
    outputs.forEach((o, i) =>
      lines.push(`[out_${i}] ${o.name} ${o.call} -> ${o.preview.slice(0, 120)} (${o.chars.toLocaleString("en-US")} characters)`),
    )
    lines.push("")
  }
  if (input.recent.length) {
    lines.push("RECENT CONVERSATION:")
    for (const turn of input.recent) lines.push(`${turn.role}: ${one(turn.text, 300)}`)
    lines.push("")
  }
  lines.push("CURRENT REQUEST:", input.request)

  const questions: Record<string, Jev.Question> = {
    effort: {
      type: "choice",
      instructions: "How demanding is the CURRENT REQUEST?",
      criteria: DIFFICULTY,
    },
  }
  skills.forEach((_, i) => {
    questions[`sk_${i}`] = {
      type: "noul",
      instructions: `Could fully handling the CURRENT REQUEST need the skill [sk_${i}]?`,
    }
  })
  signatures.forEach((_, i) => {
    questions[`sig_${i}`] = {
      type: "noul",
      instructions: `Could fully handling the CURRENT REQUEST need the tool [sig_${i}]?`,
    }
  })
  outputs.forEach((_, i) => {
    questions[`out_${i}`] = {
      type: "noul",
      instructions: `Does the CURRENT REQUEST need the exact output of the earlier step [out_${i}], and not just what was said about it?`,
    }
  })
  return { state: lines.join("\n"), questions, skills, signatures, outputs }
}

export function parse(built: ReturnType<typeof build>, result: Jev.Result): Decision {
  const empty: Decision = {
    skills: new Set(),
    signatures: new Set(),
    keep: new Set(),
    asked: new Set(),
    ms: result.ms,
    questions: Object.keys(built.questions).length,
    error: result.error,
  }
  const answers = result.answers
  if (!answers) return empty
  const label = Jev.choice(answers, "effort")
  const difficulty = label && label in DIFFICULTY ? (label as Difficulty) : undefined
  const pick = <T extends { id: string }>(items: ReadonlyArray<T>, prefix: string, threshold: number) =>
    new Set(
      items.flatMap((item, i) => {
        const p = Jev.probability(answers, `${prefix}_${i}`)
        // Unanswered counts as yes: leaning wide.
        return p === undefined || p >= threshold ? [item.id] : []
      }),
    )
  const asked = new Set<string>()
  built.outputs.forEach((o, i) => {
    if (Jev.probability(answers, `out_${i}`) !== undefined) asked.add(o.id)
  })
  return {
    difficulty,
    skills: pick(built.skills, "sk", THRESHOLD.skill),
    signatures: pick(built.signatures, "sig", THRESHOLD.signature),
    keep: pick(built.outputs, "out", THRESHOLD.output),
    asked,
    ms: result.ms,
    questions: empty.questions,
  }
}

/** Asks Jev about one turn. Never throws; with no answer the decision is empty and the caller sends everything. */
export async function decide(input: Input, ask: typeof Jev.ask = Jev.ask): Promise<Decision> {
  const built = build(input)
  return parse(built, await ask(built.state, built.questions))
}
