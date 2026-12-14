import { describe, expect, test } from "bun:test"
import { TalonHistory } from "@opencode/core/plugin/talon/history"

const big = "x".repeat(5000)
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
const call = (id: string, input: unknown) => ({
  role: "assistant",
  content: [{ type: "tool-call", id, name: "execute", input }],
})
const result = (id: string, value: string, type = "text") => ({
  role: "tool",
  content: [{ type: "tool-result", id, name: "execute", result: { type, value } }],
})

const history = [
  user("read the parser"),
  call("c1", { code: big }),
  result("c1", big),
  { role: "assistant", content: [{ type: "text", text: "done" }] },
  user("now the lexer"),
  call("c2", { code: "short" }),
  result("c2", big),
  user("third"),
  call("c3", { code: "short" }),
  result("c3", big),
  user("fourth"),
] as TalonHistory.Message[]

describe("TalonHistory", () => {
  test("numbers turns by user message", () => {
    expect(TalonHistory.turns(history)).toEqual([1, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4])
    expect(TalonHistory.turnCount(history)).toBe(4)
  })

  test("only outputs older than the kept turns, and big enough, are eligible", () => {
    const eligible = TalonHistory.eligible(history).map((o) => o.id)
    expect(eligible).toEqual(["c1", "c2"])
    expect(TalonHistory.eligible(history, { keepTurns: 4, minChars: 1 })).toEqual([])
    expect(TalonHistory.eligible(history, { keepTurns: 1, minChars: 10_000 })).toEqual([])
  })

  test("eligible outputs carry what was asked and a preview", () => {
    const first = TalonHistory.eligible(history)[0]!
    expect(first.name).toBe("execute")
    expect(first.chars).toBe(5000)
    expect(first.call).toContain("code")
    expect(first.preview.length).toBeLessThanOrEqual(200)
  })

  test("only big old inputs are listed", () => {
    expect(TalonHistory.inputs(history).map((i) => i.id)).toEqual(["c1"])
  })

  test("stubs the chosen outputs and inputs without touching the originals", () => {
    const applied = TalonHistory.apply(history, new Set(["c1"]), new Set(["c1"]))
    expect(applied.outputs).toBe(1)
    expect(applied.inputs).toBe(1)
    expect(applied.chars).toBeGreaterThan(9000)
    const stubbed = applied.messages[2]!.content[0] as { result: { value: string } }
    expect(stubbed.result.value).toContain("Output omitted")
    expect((applied.messages[1]!.content[0] as { input: { code: string } }).input.code).toContain("omitted")
    // Unchosen output c2 is whole; the original history is not edited.
    expect((applied.messages[6]!.content[0] as { result: { value: string } }).result.value).toBe(big)
    expect((history[2]!.content[0] as { result: { value: string } }).result.value).toBe(big)
    expect(applied.messages[0]).toBe(history[0]!)
  })

  test("nothing to stub returns the same array", () => {
    expect(TalonHistory.apply(history, new Set(), new Set()).messages).toBe(history)
  })

  test("a content result keeps its files and swaps only the text", () => {
    const messages = [
      user("a"),
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            id: "k",
            name: "read",
            result: { type: "content", value: [{ type: "text", text: big }, { type: "file", uri: "data:x", mime: "image/png" }] },
          },
        ],
      },
    ] as TalonHistory.Message[]
    const applied = TalonHistory.apply(messages, new Set(["k"]), new Set())
    const value = (applied.messages[1]!.content[0] as { result: { value: Array<{ type: string }> } }).result.value
    expect(value.map((v) => v.type)).toEqual(["text", "file"])
  })

  test("a running tool result is never stubbed", () => {
    const messages = [
      user("a"),
      { role: "tool", content: [{ type: "tool-result", id: "r", name: "x", running: true, result: { type: "text", value: big } }] },
    ] as TalonHistory.Message[]
    expect(TalonHistory.apply(messages, new Set(["r"]), new Set()).outputs).toBe(0)
  })

  test("size counts what the model would read", () => {
    expect(TalonHistory.size(history)).toBeGreaterThan(15000)
  })
})
