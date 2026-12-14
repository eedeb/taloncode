export * as TalonHistory from "./history.js"

/**
 * Pure transforms on the request's message history. Old tool outputs (a file that was read, a command's output) are
 * most of what a long coding session sends back to the model on every step. Once a turn is over, most of them are
 * never looked at again, so they're swapped for a one-line stub; the model re-runs the tool if it turns out to need
 * one. The messages are never edited in place: the session's stored history is untouched, only this request changes.
 *
 * Messages are typed loosely on purpose: this runs over the hook's message shape, and anything it doesn't recognise
 * is passed through as it is.
 */

type Part = { readonly type: string; readonly [key: string]: unknown }
export type Message = {
  readonly role: string
  readonly content: ReadonlyArray<Part>
  readonly [key: string]: unknown
}

export interface Settings {
  /** Tool outputs and inputs from the latest this-many user turns are always sent in full. */
  readonly keepTurns: number
  /** Output smaller than this isn't worth a stub. */
  readonly minChars: number
}

export const DEFAULTS: Settings = { keepTurns: 2, minChars: 1200 }

/** The user turn each message belongs to: 0 for anything before the first user message. */
export function turns(messages: ReadonlyArray<Message>): number[] {
  let turn = 0
  return messages.map((message) => {
    if (message.role === "user") turn++
    return turn
  })
}

export const turnCount = (messages: ReadonlyArray<Message>) => messages.filter((m) => m.role === "user").length

const text = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** The text of a tool result: what the model would read. */
export function resultText(result: { readonly type?: string; readonly value?: unknown } | undefined): string {
  if (!result) return ""
  if (result.type === "content" && Array.isArray(result.value)) {
    return result.value
      .map((item: { type?: string; text?: string }) => (item?.type === "text" ? (item.text ?? "") : ""))
      .join("\n")
  }
  return text(result.value)
}

export interface Output {
  readonly id: string
  readonly name: string
  readonly turn: number
  readonly chars: number
  readonly preview: string
  /** What was asked of the tool, for the question Jev is shown. */
  readonly call: string
}

const callSummary = (input: unknown) => {
  const flat = text(input).replace(/\s+/g, " ")
  return flat.length > 140 ? flat.slice(0, 140) + "…" : flat
}

/** Every tool output in the history, with its size, the turn it belongs to and a preview. */
export function outputs(messages: ReadonlyArray<Message>): Output[] {
  const turn = turns(messages)
  const calls = new Map<string, unknown>()
  const out: Output[] = []
  messages.forEach((message, index) => {
    for (const part of message.content) {
      if (part.type === "tool-call") calls.set(String(part.id), part.input)
      if (part.type !== "tool-result" || part.running === true) continue
      const body = resultText(part.result as never)
      out.push({
        id: String(part.id),
        name: String(part.name ?? "tool"),
        turn: turn[index]!,
        chars: body.length,
        preview: body.replace(/\s+/g, " ").slice(0, 200),
        call: callSummary(calls.get(String(part.id))),
      })
    }
  })
  return out
}

/** Outputs old enough to stub and big enough to be worth it. */
export function eligible(messages: ReadonlyArray<Message>, settings: Settings = DEFAULTS): Output[] {
  const last = turnCount(messages)
  return outputs(messages).filter((o) => o.turn <= last - settings.keepTurns && o.chars >= settings.minChars)
}

export const outputStub = (chars: number) =>
  `[Output omitted to save tokens (${chars.toLocaleString("en-US")} characters from an earlier step). Run the tool again if you need it.]`

export const inputStub = (chars: number) => `[omitted to save tokens: ${chars.toLocaleString("en-US")} characters]`

/** Inputs (a script, a whole file being written) that are big and old. */
export interface Input {
  readonly id: string
  readonly name: string
  readonly turn: number
  readonly chars: number
}

const BIG_INPUT = 2000

function stringFields(input: unknown): Array<[string, string]> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return []
  return Object.entries(input as Record<string, unknown>).flatMap(([key, value]) =>
    typeof value === "string" && value.length >= BIG_INPUT ? [[key, value] as [string, string]] : [],
  )
}

export function inputs(messages: ReadonlyArray<Message>, settings: Settings = DEFAULTS): Input[] {
  const turn = turns(messages)
  const last = turnCount(messages)
  const out: Input[] = []
  messages.forEach((message, index) => {
    if (turn[index]! > last - settings.keepTurns) return
    for (const part of message.content) {
      if (part.type !== "tool-call") continue
      const chars = stringFields(part.input).reduce((n, [, value]) => n + value.length, 0)
      if (chars > 0) out.push({ id: String(part.id), name: String(part.name ?? "tool"), turn: turn[index]!, chars })
    }
  })
  return out
}

export interface Applied {
  readonly messages: ReadonlyArray<Message>
  readonly outputs: number
  readonly inputs: number
  readonly chars: number
}

/** Replaces the outputs and inputs in the two sets with stubs; everything else is returned as it was. */
export function apply(
  messages: ReadonlyArray<Message>,
  stubOutputs: ReadonlySet<string>,
  stubInputs: ReadonlySet<string>,
): Applied {
  if (stubOutputs.size === 0 && stubInputs.size === 0) return { messages, outputs: 0, inputs: 0, chars: 0 }
  let outputCount = 0
  let inputCount = 0
  let saved = 0
  const next = messages.map((message) => {
    let changed = false
    const content = message.content.map((part): Part => {
      if (part.type === "tool-result" && stubOutputs.has(String(part.id)) && part.running !== true) {
        const result = part.result as { type?: string; value?: unknown } | undefined
        const body = resultText(result)
        if (!result || body.length === 0) return part
        const stub = outputStub(body.length)
        if (stub.length >= body.length) return part
        changed = true
        outputCount++
        saved += body.length - stub.length
        // Keep files (images, PDFs) in a content result: they have their own size limits and notes.
        if (result.type === "content" && Array.isArray(result.value)) {
          const kept = result.value.filter((item: { type?: string }) => item?.type !== "text")
          return { ...part, result: { ...result, value: [{ type: "text", text: stub }, ...kept] } }
        }
        return { ...part, result: { type: result.type === "error" ? "error" : "text", value: stub } }
      }
      if (part.type === "tool-call" && stubInputs.has(String(part.id))) {
        const fields = stringFields(part.input)
        if (fields.length === 0) return part
        const input = { ...(part.input as Record<string, unknown>) }
        for (const [key, value] of fields) {
          input[key] = inputStub(value.length)
          saved += value.length
        }
        changed = true
        inputCount++
        return { ...part, input }
      }
      return part
    })
    return changed ? ({ ...message, content } as Message) : message
  })
  return { messages: next, outputs: outputCount, inputs: inputCount, chars: saved }
}

/** Rough size of a request body in characters, for the savings ledger. */
export function size(messages: ReadonlyArray<Message>): number {
  let n = 0
  for (const message of messages) {
    for (const part of message.content) {
      if (part.type === "text" || part.type === "reasoning") n += String(part.text ?? "").length
      else if (part.type === "tool-call") n += text(part.input).length + 40
      else if (part.type === "tool-result") n += resultText(part.result as never).length + 40
    }
  }
  return n
}
