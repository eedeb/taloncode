import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Jev } from "@opencode/core/plugin/talon/jev"
import { PromptTrim } from "@opencode/core/plugin/talon/prompt-trim"
import { TalonHistory } from "@opencode/core/plugin/talon/history"
import { TalonSavings } from "@opencode/core/plugin/talon/savings"
import { SYSTEM } from "./fixture"

const big = "y".repeat(12_000)
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
const call = (id: string) => ({ role: "assistant", content: [{ type: "tool-call", id, name: "execute", input: { code: "read()" } }] })
const result = (id: string) => ({
  role: "tool",
  content: [{ type: "tool-result", id, name: "execute", result: { type: "text", value: big } }],
})

const longHistory = [
  user("read a"),
  call("c1"),
  result("c1"),
  user("read b"),
  call("c2"),
  result("c2"),
  user("what did you find"),
  { role: "assistant", content: [{ type: "text", text: "the parser has two bugs" }] },
  user("now fix the parser"),
] as TalonHistory.Message[]

const base = (extra: Partial<TalonSavings.Request> = {}): TalonSavings.Request => ({
  sessionID: "ses_test",
  system: [SYSTEM],
  messages: longHistory,
  provider: "openai",
  effortSet: false,
  ...extra,
})

const jev =
  (answers: Jev.Answers, calls: { n: number } = { n: 0 }): typeof Jev.ask =>
  async (_state, questions) => {
    calls.n++
    // Answer every question not given: yes/no no, effort standard.
    const full: Record<string, { noul?: number; choice?: string }> = {}
    for (const id of Object.keys(questions)) full[id] = id === "effort" ? { choice: "standard" } : { noul: 0.05 }
    return { answers: { ...full, ...answers }, ms: 5 }
  }

let stateDir = ""
beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "talon-state-"))
  process.env.TALON_STATE_DIR = stateDir
  process.env.TALON_LEAN = "off"
})

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true })
  delete process.env.TALON_STATE_DIR
  TalonSavings.reset()
  delete process.env.TALON_EFFORT
  delete process.env.TALON_PRUNE
  delete process.env.TALON_LEAN
})

describe("TalonSavings.rewrite", () => {
  test("clips skills, shrinks unneeded signatures and stubs old outputs, keeping the core tools", async () => {
    const out = await TalonSavings.rewrite(base(), jev({ sk_1: { noul: 0.9 } }))
    const text = out.system[0]!
    expect(text.length).toBeLessThan(SYSTEM.length)
    // read and patch are core: whole. generate_image and websearch: shrunk.
    expect(text).toContain("- tools.read({\n  /** File to read */")
    expect(text).toContain("- tools.patch(/** The patch text */")
    expect(text).toContain("- tools.generate_image // Generates or edits an image from a prompt. (signature omitted")
    expect(text).not.toContain("tools.opencode.session.create")
    expect(out.report.stubbedOutputs).toBe(2)
    expect(out.report.historyAfter).toBeLessThan(out.report.historyBefore / 3)
    // The newest turn is untouched.
    expect(out.messages.at(-1)).toBe(longHistory.at(-1)!)
    expect(out.report.jev?.error).toBeUndefined()
  })

  test("a skill or tool Jev picks keeps its full text", async () => {
    const out = await TalonSavings.rewrite(base(), jev({ sk_0: { noul: 0.9 }, sig_0: { noul: 0.9 } }))
    expect(PromptTrim.skills(out.system[0]!)[0]!.description.endsWith("…")).toBe(false)
    expect(out.system[0]).toContain("- tools.generate_image({")
  })

  test("a kept output stays whole, an unneeded one is stubbed", async () => {
    const out = await TalonSavings.rewrite(base(), jev({ out_0: { noul: 0.9 } }))
    expect(out.report.stubbedOutputs).toBe(1)
    expect(((out.messages[2]!.content[0] as { result: { value: string } }).result.value)).toBe(big)
    expect(((out.messages[5]!.content[0] as { result: { value: string } }).result.value)).toContain("omitted")
  })

  test("decisions only ever grow: a later turn can't bring a stub or a dropped signature back", async () => {
    await TalonSavings.rewrite(base(), jev({ sk_0: { noul: 0.9 } }))
    const next = base({ messages: [...longHistory, { role: "assistant", content: [{ type: "text", text: "ok" }] } as TalonHistory.Message, user("and now something else")] })
    const out = await TalonSavings.rewrite(next, jev({ out_0: { noul: 0.9 } }))
    expect(out.report.stubbedOutputs).toBe(2)
    expect(PromptTrim.skills(out.system[0]!)[0]!.description.endsWith("…")).toBe(false)
  })

  test("Jev is asked once per user turn, not once per model step", async () => {
    const calls = { n: 0 }
    const ask = jev({}, calls)
    await TalonSavings.rewrite(base(), ask)
    await TalonSavings.rewrite(base(), ask)
    await TalonSavings.rewrite(base(), ask)
    expect(calls.n).toBe(1)
  })

  test("when Jev doesn't answer, nothing is withheld except the plain skill clip", async () => {
    const out = await TalonSavings.rewrite(base(), async () => ({ ms: 3000, error: "timeout" }))
    expect(out.report.stubbedOutputs).toBe(0)
    expect(out.system[0]).toContain("- tools.generate_image({")
    expect(out.system[0]).toContain("tools.opencode.session.create")
    expect(PromptTrim.skills(out.system[0]!)[0]!.description.endsWith("…")).toBe(true)
    expect(out.report.jev?.error).toBe("timeout")
    expect(out.effort).toBeUndefined()
  })

  test("a small history isn't cut: outputs are only stubbed once enough is waiting", async () => {
    const small = [user("a"), call("c1"), { role: "tool", content: [{ type: "tool-result", id: "c1", name: "x", result: { type: "text", value: "z".repeat(2000) } }] }, user("b"), user("c"), user("d")] as TalonHistory.Message[]
    const out = await TalonSavings.rewrite(base({ messages: small }), jev({}))
    expect(out.report.stubbedOutputs).toBe(0)
  })

  test("effort is off unless asked for", async () => {
    const out = await TalonSavings.rewrite(base(), jev({ effort: { choice: "hard" } }))
    expect(out.effort).toBeUndefined()
  })

  test("effort follows difficulty on openai when switched on, and never overrides the user", async () => {
    process.env.TALON_EFFORT = "on"
    const hard = await TalonSavings.rewrite(base(), jev({ effort: { choice: "hard" } }))
    expect(hard.effort).toBe("high")
    TalonSavings.forget()
    const easy = await TalonSavings.rewrite(base(), jev({ effort: { choice: "simple" } }))
    expect(easy.effort).toBe("low")
    TalonSavings.forget()
    expect((await TalonSavings.rewrite(base({ variant: "xhigh" }), jev({ effort: { choice: "simple" } }))).effort).toBeUndefined()
    TalonSavings.forget()
    expect((await TalonSavings.rewrite(base({ effortSet: true }), jev({ effort: { choice: "simple" } }))).effort).toBeUndefined()
    TalonSavings.forget()
    expect((await TalonSavings.rewrite(base({ provider: "anthropic" }), jev({ effort: { choice: "simple" } }))).effort).toBeUndefined()
    TalonSavings.forget()
    delete process.env.TALON_EFFORT
    expect((await TalonSavings.rewrite(base(), jev({ effort: { choice: "simple" } }))).effort).toBeUndefined()
  })

  test("a greeting skips Jev entirely and runs at low effort", async () => {
    process.env.TALON_EFFORT = "on"
    const calls = { n: 0 }
    const out = await TalonSavings.rewrite(base({ messages: [user("thanks!")] }), jev({}, calls))
    expect(calls.n).toBe(0)
    expect(out.effort).toBe("low")
  })

  test("TALON_PRUNE=off leaves the history alone", async () => {
    process.env.TALON_PRUNE = "off"
    const out = await TalonSavings.rewrite(base(), jev({}))
    expect(out.report.stubbedOutputs).toBe(0)
    expect(out.messages).toBe(longHistory)
  })

  test("sessions are independent", async () => {
    await TalonSavings.rewrite(base({ sessionID: "ses_a" }), jev({ sk_0: { noul: 0.9 } }))
    const other = await TalonSavings.rewrite(base({ sessionID: "ses_b" }), jev({}))
    expect(PromptTrim.skills(other.system[0]!)[0]!.description.endsWith("…")).toBe(true)
  })

  describe("cache freeze", () => {
    const T0 = 1_000_000
    const turn2 = [...longHistory, { role: "assistant", content: [{ type: "text", text: "done" }] }, user("now add a test for it")] as TalonHistory.Message[]

    test("plans on the first request, then freezes: later turns send the same prompt and don't call Jev", async () => {
      const calls = { n: 0 }
      const first = await TalonSavings.rewrite(base({ now: T0 }), jev({}, calls))
      expect(calls.n).toBe(1)
      // A different question that Jev would answer differently: still the same system prompt, no new call.
      const second = await TalonSavings.rewrite(base({ messages: turn2, now: T0 + 60_000 }), jev({ sk_0: { noul: 0.99 }, sig_0: { noul: 0.99 } }, calls))
      expect(calls.n).toBe(1)
      expect(second.system).toEqual(first.system)
    })

    test("applies the stored stubs unchanged while hot", async () => {
      const first = await TalonSavings.rewrite(base({ now: T0 }), jev({}))
      const second = await TalonSavings.rewrite(base({ messages: turn2, now: T0 + 1000 }), jev({}))
      expect(second.report.stubbedOutputs).toBeGreaterThanOrEqual(first.report.stubbedOutputs)
    })

    test("re-plans after an idle gap longer than the cache lives", async () => {
      const calls = { n: 0 }
      await TalonSavings.rewrite(base({ now: T0 }), jev({}, calls))
      await TalonSavings.rewrite(base({ messages: turn2, now: T0 + TalonSavings.COLD_AFTER_MS - 1000 }), jev({}, calls))
      expect(calls.n).toBe(1)
      await TalonSavings.rewrite(base({ messages: [...turn2, user("and one more")], now: T0 + 2 * TalonSavings.COLD_AFTER_MS }), jev({}, calls))
      expect(calls.n).toBe(2)
    })

    test("a plan can shrink again after going cold: it replaces the old one", async () => {
      const wide = await TalonSavings.rewrite(base({ now: T0 }), jev({ sig_0: { noul: 0.99 } }))
      const narrow = await TalonSavings.rewrite(base({ messages: turn2, now: T0 + 2 * TalonSavings.COLD_AFTER_MS }), jev({}))
      expect(narrow.system[0]!.length).toBeLessThanOrEqual(wide.system[0]!.length)
    })

    test("a greeting that Jev skipped doesn't freeze the session: the next real message plans", async () => {
      const calls = { n: 0 }
      await TalonSavings.rewrite(base({ messages: [user("hi")], now: T0 }), jev({}, calls))
      expect(calls.n).toBe(0)
      await TalonSavings.rewrite(base({ now: T0 + 5000 }), jev({}, calls))
      expect(calls.n).toBe(1)
    })

    test("the plan survives a restart: a new process doesn't plan again and sends the same prompt", async () => {
      const calls = { n: 0 }
      const first = await TalonSavings.rewrite(base({ now: T0 }), jev({}, calls))
      TalonSavings.reset() // what a restart does: memory gone, disk stays
      const second = await TalonSavings.rewrite(base({ messages: turn2, now: T0 + 30_000 }), jev({}, calls))
      expect(calls.n).toBe(1)
      expect(second.system).toEqual(first.system)
    })

    test("the date line is frozen for the session: a rollover at midnight doesn't change the prefix", async () => {
      const dated = (day: string) => [SYSTEM.replace(/Today's date: [^\n]+/, `Today's date: ${day}`)]
      const withDate = SYSTEM.includes("Today's date:") ? SYSTEM : SYSTEM + "\n\nToday's date: Mon Dec 14 2026\n"
      const day = (d: string) => [withDate.replace(/Today's date: [^\n]+/, `Today's date: ${d}`)]
      void dated
      const first = await TalonSavings.rewrite(base({ system: day("Mon Dec 14 2026"), now: T0 }), jev({}))
      const next = await TalonSavings.rewrite(base({ system: day("Tue Dec 15 2026"), messages: turn2, now: T0 + 60_000 }), jev({}))
      expect(next.system).toEqual(first.system)
      expect(next.system[0]).toContain("Mon Dec 14 2026")
      // After going cold the date moves on with the new plan.
      const later = await TalonSavings.rewrite(base({ system: day("Tue Dec 15 2026"), messages: turn2, now: T0 + 2 * TalonSavings.COLD_AFTER_MS }), jev({}))
      expect(later.system[0]).toContain("Tue Dec 15 2026")
    })
  })

  describe("lean mode", () => {
    test("shrinks every non-core signature and clips every skill without asking Jev", async () => {
      process.env.TALON_LEAN = "on"
      const calls = { n: 0 }
      const out = await TalonSavings.rewrite(base({ messages: [user("please add a parser test")] }), jev({}, calls))
      expect(calls.n).toBe(0)
      expect(out.system[0]!.length).toBeLessThan(SYSTEM.length)
      expect(out.system[0]).toContain("- tools.read({")
      expect(out.system[0]).not.toContain("- tools.generate_image({")
      expect(PromptTrim.skills(out.system[0]!).every((s) => s.description.length <= TalonSavings.SKILL_CLIP + 1)).toBe(true)
    })
  })
})
