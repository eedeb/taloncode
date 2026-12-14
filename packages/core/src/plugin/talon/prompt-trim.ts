export * as PromptTrim from "./prompt-trim.js"

/**
 * Pure text transforms on the system prompt. Code Mode puts the API of every tool and the whole skills catalog in the
 * prompt, on every request. Most turns need a sliver of it, so the parts a turn doesn't need are shrunk to one line.
 * Nothing here removes the ability to use a tool or skill: a shrunk tool signature is found again with `search`, and a
 * clipped skill keeps its id and the start of its description (the `skill` tool loads the rest on demand).
 *
 * Every function fails open: text that doesn't look the way this expects is returned unchanged.
 */

// ── skills ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SkillEntry {
  readonly id: string
  readonly name: string
  readonly description: string
}

const SKILL =
  /<skill>\s*<id>([^<]*)<\/id>\s*<name>([^<]*)<\/name>\s*<description>([\s\S]*?)<\/description>\s*<\/skill>/g

export function skills(text: string): SkillEntry[] {
  return Array.from(text.matchAll(SKILL), (m) => ({ id: m[1]!.trim(), name: m[2]!.trim(), description: m[3]!.trim() }))
}

/** The first `limit` characters of a description, cut at a word, with an ellipsis when something was left out. */
export function clip(text: string, limit: number) {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= limit) return flat
  const cut = flat.slice(0, limit)
  const space = cut.lastIndexOf(" ")
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–]+$/, "") + "…"
}

/** Clips every skill description except the ones in `full`. */
export function clipSkills(text: string, full: ReadonlySet<string>, limit: number) {
  return text.replace(SKILL, (whole, id: string, name: string, description: string) => {
    if (full.has(id.trim())) return whole
    const short = clip(description, limit)
    if (short === description.trim()) return whole
    return `<skill>\n    <id>${id}</id>\n    <name>${name}</name>\n    <description>${short}</description>\n  </skill>`
  })
}

// ── tool signatures ───────────────────────────────────────────────────────────────────────────────────────────────

export interface SignatureUnit {
  /** `generate_image`, or `ns:opencode` for all the nested signatures under one namespace. */
  readonly id: string
  readonly kind: "tool" | "namespace"
  readonly label: string
  /** The one-line description to leave behind, when there is one. */
  readonly description: string
  readonly chars: number
}

interface Block {
  readonly start: number
  readonly end: number // exclusive line index
  readonly indent: 0 | 2
  readonly tool: string // `generate_image` or `opencode.session.create`
}

const START = /^( {0,2})- tools\.([A-Za-z0-9_.]+)/
const BOUNDARY = /^(#{1,6} |<[A-Za-z/]|- (?!tools\.)|  - (?!tools\.))/

// A block runs until the next block or a line that starts something else: a heading, a tag, a bullet that isn't a
// tool, or a prose line at the left margin ("Other tools (look up ..."). A signature's own closing lines start with
// `}` or `)`, and its comment lines are indented, so none of them end it.
const PROSE = /^[A-Za-z]/

function blocks(lines: readonly string[]): Block[] {
  const out: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = START.exec(lines[i]!)
    if (!m) continue
    let end = i + 1
    while (end < lines.length && !START.test(lines[end]!) && !BOUNDARY.test(lines[end]!) && !PROSE.test(lines[end]!)) end++
    // The blank line before whatever follows isn't part of the block.
    while (end > i + 1 && lines[end - 1]!.trim() === "") end--
    out.push({ start: i, end, indent: m[1]!.length === 0 ? 0 : 2, tool: m[2]! })
    i = end - 1
  }
  return out
}

/** A block is a full signature (rather than the one-liner of a tool called through `search`) when it spans lines. */
const isFull = (block: Block, lines: readonly string[]) =>
  lines.slice(block.start, block.end).some((line) => /\)\s*:\s*Promise</.test(line))

/**
 * The lead of a signature's description. Code Mode writes it after the return type (`}): Promise<X> // Does this.`),
 * with more sentences on `// ...` lines below. Walk up over those, and take the text where the run starts.
 */
function trailingComment(blockLines: readonly string[]) {
  let i = blockLines.length - 1
  while (i >= 0 && !blockLines[i]!.trim()) i--
  let head = ""
  while (i >= 0 && /^\s*\/\/(\s|$)/.test(blockLines[i]!)) {
    head = blockLines[i]!.replace(/^\s*\/\/\s?/, "").trim() || head
    i--
  }
  const trailing = i >= 0 ? /[)>}\]]\s+\/\/\s+(.+)$/.exec(blockLines[i]!) : null
  if (trailing) head = trailing[1]!
  if (!head) return ""
  // First sentence only.
  const sentence = /^.*?[.!?](?=\s|$)/.exec(head)
  return clip(sentence ? sentence[0] : head, 170)
}

export function signatures(text: string): SignatureUnit[] {
  const lines = text.split("\n")
  const units = new Map<string, { kind: "tool" | "namespace"; label: string; description: string; chars: number }>()
  for (const block of blocks(lines)) {
    if (!isFull(block, lines)) continue
    const body = lines.slice(block.start, block.end)
    const chars = body.reduce((n, line) => n + line.length + 1, 0)
    // Nested namespace members are one unit per namespace: asking about each one buys nothing.
    const nested = block.indent === 2 && block.tool.includes(".")
    const id = nested ? `ns:${block.tool.split(".")[0]}` : block.tool
    const existing = units.get(id)
    if (existing) {
      existing.chars += chars
      continue
    }
    units.set(id, {
      kind: nested ? "namespace" : "tool",
      label: nested ? `${block.tool.split(".")[0]} namespace tools` : block.tool,
      description: nested ? "" : trailingComment(body),
      chars,
    })
  }
  return Array.from(units, ([id, unit]) => ({ id, ...unit }))
}

/**
 * Shrinks the signatures in `drop` to a one-line entry (a standalone tool) or removes them (members of a namespace,
 * whose own entry already says to search for more).
 */
export function dropSignatures(text: string, drop: ReadonlySet<string>) {
  if (drop.size === 0) return text
  const lines = text.split("\n")
  const replace = new Map<number, string[]>()
  for (const block of blocks(lines)) {
    if (!isFull(block, lines)) continue
    const nested = block.indent === 2 && block.tool.includes(".")
    const id = nested ? `ns:${block.tool.split(".")[0]}` : block.tool
    if (!drop.has(id)) continue
    const body = lines.slice(block.start, block.end)
    if (nested) {
      replace.set(block.start, [])
    } else {
      const note = trailingComment(body)
      replace.set(block.start, [
        `${" ".repeat(block.indent)}- tools.${block.tool} // ${note ? note + " " : ""}(signature omitted: call search first)`,
      ])
    }
    for (let i = block.start + 1; i < block.end; i++) replace.set(i, [])
  }
  if (replace.size === 0) return text
  return lines.flatMap((line, i) => replace.get(i) ?? [line]).join("\n")
}
