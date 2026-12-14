import { describe, expect, test } from "bun:test"
import { PromptTrim } from "@opencode/core/plugin/talon/prompt-trim"
import { SYSTEM, LONG } from "./fixture"

describe("PromptTrim.skills", () => {
  test("finds each skill with its id and description", () => {
    const found = PromptTrim.skills(SYSTEM)
    expect(found.map((s) => s.id)).toEqual(["docx", "pdf"])
    expect(found[0]!.description).toBe(LONG)
  })

  test("clips long descriptions, leaves short and chosen ones whole", () => {
    const clipped = PromptTrim.clipSkills(SYSTEM, new Set(), 60)
    const [docx, pdf] = PromptTrim.skills(clipped)
    expect(docx!.description.length).toBeLessThanOrEqual(61)
    expect(docx!.description.endsWith("…")).toBe(true)
    expect(docx!.description.startsWith("Use this skill whenever")).toBe(true)
    expect(pdf!.description).toBe("Short one.")
    const kept = PromptTrim.clipSkills(SYSTEM, new Set(["docx"]), 60)
    expect(PromptTrim.skills(kept)[0]!.description).toBe(LONG)
  })

  test("text without a catalog is untouched", () => {
    expect(PromptTrim.clipSkills("nothing here", new Set(), 10)).toBe("nothing here")
  })
})

describe("PromptTrim.signatures", () => {
  test("lists full signatures only, nested ones grouped by namespace", () => {
    const ids = PromptTrim.signatures(SYSTEM).map((s) => s.id)
    expect(ids).toEqual(["generate_image", "patch", "read", "websearch", "ns:opencode"])
  })

  test("takes the lead sentence of the description, not the last one", () => {
    const byId = Object.fromEntries(PromptTrim.signatures(SYSTEM).map((s) => [s.id, s.description]))
    expect(byId.generate_image).toBe("Generates or edits an image from a prompt.")
    expect(byId.websearch).toBe("Search the web.")
    expect(byId.patch).toBe("Apply multi-file edits.")
  })

  test("shrinks a dropped tool to one line and removes namespace members", () => {
    const out = PromptTrim.dropSignatures(SYSTEM, new Set(["generate_image", "websearch", "ns:opencode"]))
    expect(out).toContain("- tools.generate_image // Generates or edits an image from a prompt. (signature omitted: call search first)")
    expect(out).toContain("- tools.websearch // Search the web. (signature omitted: call search first)")
    expect(out).not.toContain("tools.opencode.session.create")
    expect(out).not.toContain("tools.opencode.worktree_list")
    // Neighbours and everything around them are intact.
    expect(out).toContain("- opencode // Tools for managing OpenCode itself. (more: search)")
    expect(out).toContain("- tools.patch(/** The patch text */ patchText: string)")
    expect(out).toContain("- tools.read({\n  /** File to read */")
    expect(out).toContain("- tools.cd // Change this session's working directory.")
    expect(out).toContain("<available_skills>")
    expect(out).toContain("Other tools (look up the signature")
    expect(out.length).toBeLessThan(SYSTEM.length)
  })

  test("dropping nothing, or an unknown id, changes nothing", () => {
    expect(PromptTrim.dropSignatures(SYSTEM, new Set())).toBe(SYSTEM)
    expect(PromptTrim.dropSignatures(SYSTEM, new Set(["nope"]))).toBe(SYSTEM)
  })

  test("is stable: dropping twice equals dropping once", () => {
    const once = PromptTrim.dropSignatures(SYSTEM, new Set(["generate_image", "ns:opencode"]))
    expect(PromptTrim.dropSignatures(once, new Set(["generate_image", "ns:opencode"]))).toBe(once)
  })
})
