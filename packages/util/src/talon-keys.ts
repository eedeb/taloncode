export * as TalonKeys from "./talon-keys.js"

import fs from "node:fs"
import path from "node:path"
import { Path } from "./global.js"

/**
 * Talon Code's two keys, stored in one small file next to the config:
 *
 *   ~/.config/taloncode/keys.json   { "openai": "sk-...", "jev": "..." }
 *
 * The file is private to the user (0600). Real environment variables win over the file, so a CI job or a one-off
 * shell can still override either key.
 *
 *   OPENAI_API_KEY        the OpenAI key (read by the OpenAI provider itself)
 *   JEV_API_KEY           the Jev (TypeSafe) key; TYPESAFE_API_KEY also works
 */

export interface Keys {
  readonly openai?: string
  readonly jev?: string
}

export const OPENAI_ENV = "OPENAI_API_KEY"
export const JEV_ENV = "JEV_API_KEY"
export const JEV_ENV_ALT = "TYPESAFE_API_KEY"

/** The model Talon Code starts on. */
export const DEFAULT_MODEL = "openai/gpt-6.1-terra"

/** Jev's decision endpoint and the model it is pinned to (thresholds are set against a version; a moving alias would shift them). */
export const JEV_URL = () => process.env.JEV_URL ?? "https://api.typesafe.ai/v1/systemone"
export const JEV_MODEL = () => process.env.JEV_MODEL ?? "jev-1.14.0"

export const dir = () => Path.config
export const file = () => path.join(Path.config, "keys.json")
/** Global config Talon Code writes on first setup; the user is free to edit it. */
export const configFile = () => path.join(Path.config, "taloncode.json")

const clean = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)

export function read(): Keys {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, unknown>
    return { openai: clean(raw.openai), jev: clean(raw.jev) }
  } catch {
    return {}
  }
}

/** Merges into the stored keys; `undefined` leaves a key as it was, an empty string removes it. */
export function write(update: Keys): Keys {
  const next = { ...read() } as Record<string, string | undefined>
  for (const [name, value] of Object.entries(update)) {
    if (value === undefined) continue
    next[name] = clean(value)
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 })
  const body = JSON.stringify(Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)), null, 2)
  // Write then rename, so a crash never leaves a half-written key file; chmod is a no-op on Windows.
  const temp = `${file()}.${process.pid}.tmp`
  fs.writeFileSync(temp, body + "\n", { mode: 0o600 })
  fs.renameSync(temp, file())
  try {
    fs.chmodSync(file(), 0o600)
  } catch {}
  return read()
}

/** The Jev key in force: the environment first, then the key file. */
export function jevKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return clean(env[JEV_ENV]) ?? clean(env[JEV_ENV_ALT]) ?? read().jev
}

export function openaiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return clean(env[OPENAI_ENV]) ?? read().openai
}

/**
 * Puts the stored keys into this process's environment, for variables that aren't already set. Called first thing at
 * startup so the OpenAI provider, the background service and every child process see them.
 */
export function apply(env: NodeJS.ProcessEnv = process.env) {
  const keys = read()
  if (keys.openai && !clean(env[OPENAI_ENV])) env[OPENAI_ENV] = keys.openai
  if (keys.jev && !clean(env[JEV_ENV]) && !clean(env[JEV_ENV_ALT])) env[JEV_ENV] = keys.jev
}

export const configured = (env: NodeJS.ProcessEnv = process.env) => ({
  openai: openaiKey(env) !== undefined,
  jev: jevKey(env) !== undefined,
})

/**
 * Writes the starter config on first setup: the default model, and nothing else, so everything else keeps the product
 * defaults. An existing file is never touched.
 */
export function ensureConfig(): boolean {
  if (fs.existsSync(configFile())) return false
  fs.mkdirSync(path.dirname(configFile()), { recursive: true })
  fs.writeFileSync(
    configFile(),
    JSON.stringify(
      {
        model: DEFAULT_MODEL,
        update: "disable",
        share: "disabled",
        // Talon Code runs on your own OpenAI key; the free hosted OpenCode models stay out of the picker.
        policies: [{ action: "provider.use", resource: "opencode", effect: "deny" }],
      },
      null,
      2,
    ) + "\n",
  )
  return true
}

export const mask = (key: string | undefined) => (!key ? "not set" : key.length <= 10 ? "set" : `${key.slice(0, 4)}…${key.slice(-4)}`)

export interface Check {
  readonly ok: boolean
  readonly message: string
}

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** One tiny Jev call with the key being saved. */
export async function checkJev(key: string, fetcher: typeof fetch = fetch): Promise<Check> {
  try {
    const response = await fetcher(JEV_URL(), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: JEV_MODEL(),
        state: "Hello there!",
        questions: { greeting: { type: "noul", instructions: "Is this a greeting?" } },
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status === 401 || response.status === 403) return { ok: false, message: "Jev rejected that key." }
    if (!response.ok) return { ok: false, message: `Jev returned ${response.status}.` }
    return { ok: true, message: "Key works." }
  } catch (cause) {
    return { ok: false, message: `Couldn't reach Jev: ${reason(cause)}` }
  }
}

/** Listing models is free and needs only a valid key. */
export async function checkOpenAI(key: string, fetcher: typeof fetch = fetch): Promise<Check> {
  try {
    const response = await fetcher(`${process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status === 401 || response.status === 403) return { ok: false, message: "OpenAI rejected that key." }
    if (!response.ok) return { ok: false, message: `OpenAI returned ${response.status}.` }
    return { ok: true, message: "Key works." }
  } catch (cause) {
    return { ok: false, message: `Couldn't reach OpenAI: ${reason(cause)}` }
  }
}
