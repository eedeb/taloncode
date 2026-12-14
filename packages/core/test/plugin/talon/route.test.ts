import { describe, expect, test } from "bun:test"
import { Jev } from "@opencode/core/plugin/talon/jev"
import { TalonRoute } from "@opencode/core/plugin/talon/route"

const input: TalonRoute.Input = {
  request: "fix the failing test in parser.ts",
  recent: [{ role: "user", text: "earlier" }],
  skills: [
    { id: "docx", name: "docx", description: "Word documents" },
    { id: "pdf", name: "pdf", description: "PDF files" },
  ],
  signatures: [{ id: "generate_image", kind: "tool", label: "generate_image", description: "Make an image", chars: 2000 }],
  outputs: [
    { id: "c1", name: "execute", turn: 1, chars: 5000, preview: "const a", call: '{"code":"read"}' },
    { id: "c2", name: "execute", turn: 2, chars: 4000, preview: "const b", call: '{"code":"run"}' },
  ],
}

const reply = (answers: Jev.Answers): typeof Jev.ask => async () => ({ answers, ms: 12 })

describe("TalonRoute", () => {
  test("builds one question per skill, signature and output, plus effort", () => {
    const built = TalonRoute.build(input)
    expect(Object.keys(built.questions).sort()).toEqual(["effort", "out_0", "out_1", "sig_0", "sk_0", "sk_1"])
    expect(built.state).toContain("CURRENT REQUEST:\nfix the failing test in parser.ts")
    expect(built.state).toContain("[sk_0] docx: Word documents")
    expect(built.state).toContain("[out_1] execute")
    expect(built.state).toContain("RECENT CONVERSATION:")
  })

  test("applies the thresholds, and an unanswered question counts as yes", async () => {
    const decision = await TalonRoute.decide(
      input,
      reply({
        effort: { choice: "hard" },
        sk_0: { noul: 0.05 },
        sk_1: { noul: 0.9 },
        sig_0: { noul: 0.1 },
        out_0: { noul: 0.8 },
        // out_1 unanswered
      }),
    )
    expect(decision.difficulty).toBe("hard")
    expect([...decision.skills]).toEqual(["pdf"])
    expect([...decision.signatures]).toEqual([])
    // out_1 was unanswered, so it counts as needed (leaning wide) but is not open to stubbing.
    expect([...decision.keep].sort()).toEqual(["c1", "c2"])
    // Only the output Jev answered is open to stubbing.
    expect([...decision.asked]).toEqual(["c1"])
    expect(decision.error).toBeUndefined()
  })

  test("string probabilities are read", async () => {
    const decision = await TalonRoute.decide(input, reply({ effort: { choice: "simple" }, sk_0: { noul: "0.7" } }))
    expect(decision.skills.has("docx")).toBe(true)
  })

  test("no answer means no decision and an error", async () => {
    const decision = await TalonRoute.decide(input, async () => ({ ms: 3000, error: "timeout" }))
    expect(decision.error).toBe("timeout")
    expect(decision.difficulty).toBeUndefined()
    expect(decision.keep.size).toBe(0)
  })

  test("an unknown difficulty label is ignored", async () => {
    const decision = await TalonRoute.decide(input, reply({ effort: { choice: "weird" } }))
    expect(decision.difficulty).toBeUndefined()
  })

  test("difficulty maps to effort: easy runs low, standard is left alone, hard runs high", () => {
    expect(TalonRoute.EFFORT.trivial).toBe("low")
    expect(TalonRoute.EFFORT.simple).toBe("low")
    expect(TalonRoute.EFFORT.standard).toBeUndefined()
    expect(TalonRoute.EFFORT.hard).toBe("high")
  })

  test("greetings are tiny, go-aheads and real requests are not", () => {
    for (const text of ["hi", "thanks!", "thank you so much", "hey there", "cool"]) expect(TalonRoute.isTiny(text)).toBe(true)
    for (const text of ["yes", "do it", "ok", "thanks, now fix the build", "fix the bug in parser"]) expect(TalonRoute.isTiny(text)).toBe(false)
  })
})

describe("Jev.probability", () => {
  test("reads numbers and numeric strings, nothing else", () => {
    const answers = { a: { noul: 0.4 }, b: { noul: "0.2" }, c: { noul: "x" }, d: {} } as Jev.Answers
    expect(Jev.probability(answers, "a")).toBe(0.4)
    expect(Jev.probability(answers, "b")).toBe(0.2)
    expect(Jev.probability(answers, "c")).toBeUndefined()
    expect(Jev.probability(answers, "d")).toBeUndefined()
    expect(Jev.probability(undefined, "a")).toBeUndefined()
  })

  test("ask returns an error, not an exception, when the network fails", async () => {
    const result = await Jev.ask("s", {}, { key: "k", fetch: (async () => Promise.reject(new Error("down"))) as unknown as typeof fetch })
    expect(result.answers).toBeUndefined()
    expect(result.error).toContain("down")
  })

  test("ask returns an error for a non-200 answer and for no key", async () => {
    const bad = await Jev.ask("s", {}, { key: "k", fetch: (async () => new Response("no", { status: 500 })) as unknown as typeof fetch })
    expect(bad.error).toBe("status 500")
    expect((await Jev.ask("s", {}, { key: "" })).error).toBe("no key")
  })

  test("ask sends the key, the pinned model and the questions", async () => {
    let seen: { headers: Record<string, string>; body: { model: string; questions: object } } | undefined
    const fake = (async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      seen = { headers: init.headers, body: JSON.parse(init.body) }
      return Response.json({ answers: { q: { noul: 0.5 } } })
    }) as unknown as typeof fetch
    const result = await Jev.ask("state", { q: { type: "noul", instructions: "?" } }, { key: "secret", fetch: fake })
    expect(result.answers?.q?.noul).toBe(0.5)
    expect(seen?.headers.authorization).toBe("Bearer secret")
    expect(seen?.body.model).toMatch(/^jev-/)
    expect(Object.keys(seen!.body.questions)).toEqual(["q"])
  })
})
