import { Effect, Option } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export default Runtime.handler(
  Commands.commands.setup,
  Effect.fn("cli.setup")(function* (input) {
    const { run } = yield* Effect.promise(() => import("../../talon/setup"))
    const ok = yield* Effect.promise(() =>
      run({
        openai: Option.getOrUndefined(input.openai),
        jev: Option.getOrUndefined(input.jev),
        skipCheck: input.skipCheck,
        status: input.status,
      }),
    )
    if (!ok && !input.status) process.exitCode = 1
  }),
)
