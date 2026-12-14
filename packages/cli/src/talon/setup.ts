import { cancel, intro, isCancel, log, outro, password, spinner } from "@clack/prompts"
import { TalonKeys } from "@opencode/util/talon-keys"

export interface SetupOptions {
  readonly openai?: string
  readonly jev?: string
  /** Save the keys without calling OpenAI and Jev to check them. */
  readonly skipCheck?: boolean
  /** Only print which keys are set. */
  readonly status?: boolean
  /** Shown before the first question when setup runs because the keys are missing. */
  readonly firstRun?: boolean
}

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

async function ask(label: string, current: string | undefined, hint: string) {
  const answer = await password({
    message: current ? `${label} (Enter keeps ${TalonKeys.mask(current)})` : `${label} ${hint}`,
    mask: "•",
    validate: (value) => (!value && !current ? "Paste a key, or press Ctrl+C to stop." : undefined),
  })
  if (isCancel(answer)) {
    cancel("Setup cancelled. Run `taloncode setup` whenever you're ready.")
    return undefined
  }
  return answer.trim() === "" ? current : answer.trim()
}

/** Asks for the two keys, checks them, saves them. Returns true when an OpenAI key is in place afterwards. */
export async function run(options: SetupOptions = {}): Promise<boolean> {
  const stored = TalonKeys.read()
  const env = TalonKeys.configured()

  if (options.status) {
    log.info(`OpenAI key: ${TalonKeys.mask(TalonKeys.openaiKey())}${env.openai && !stored.openai ? " (from the environment)" : ""}`)
    log.info(`Jev key:    ${TalonKeys.mask(TalonKeys.jevKey())}${env.jev && !stored.jev ? " (from the environment)" : ""}`)
    log.info(`Keys file:  ${TalonKeys.file()}`)
    return env.openai
  }

  intro(options.firstRun ? "Welcome to Talon Code" : "Talon Code setup")
  if (options.firstRun) {
    log.message(
      "Talon Code runs on your own OpenAI key and uses a Jev key to keep requests small and cheap.\nBoth stay on this computer, in a private file.",
    )
  }

  let openai = options.openai?.trim() || undefined
  let jev = options.jev?.trim() || undefined
  if (!openai) {
    if (!interactive()) {
      log.error("No OpenAI key. Run `taloncode setup` in a terminal, or pass --openai <key>.")
      return false
    }
    openai = await ask("OpenAI API key", stored.openai, "(starts with sk-)")
    if (!openai) return false
  }
  if (!jev && interactive()) {
    jev = await ask("Jev API key", stored.jev, "(from typesafe.ai)")
    if (!jev) return false
  }

  if (!options.skipCheck) {
    const progress = spinner()
    progress.start("Checking your keys")
    const [a, b] = await Promise.all([
      TalonKeys.checkOpenAI(openai),
      jev ? TalonKeys.checkJev(jev) : Promise.resolve({ ok: true, message: "" }),
    ])
    progress.stop(a.ok && b.ok ? "Both keys work" : "A key didn't check out")
    if (!a.ok) log.error(`OpenAI: ${a.message}`)
    if (!b.ok) log.error(`Jev: ${b.message}`)
    if (!a.ok || !b.ok) {
      // A network failure shouldn't lock someone out; a rejected key should.
      const rejected = [a, b].some((r) => !r.ok && /rejected/.test(r.message))
      if (rejected) {
        outro("Nothing was saved. Check the key and run `taloncode setup` again.")
        return false
      }
      log.warn("Saving anyway: the check couldn't reach the service.")
    }
  }

  TalonKeys.write({ openai, jev })
  const wroteConfig = TalonKeys.ensureConfig()
  log.success(`Saved to ${TalonKeys.file()}`)
  if (wroteConfig) log.info(`Starter settings: ${TalonKeys.configFile()} (model ${TalonKeys.DEFAULT_MODEL})`)
  if (!jev && !TalonKeys.jevKey()) log.warn("No Jev key: Talon Code will work, but without the token savings.")
  outro(options.firstRun ? "All set. Starting Talon Code…" : "Done. Run `taloncode` in a project folder to start.")
  TalonKeys.apply()
  return true
}
