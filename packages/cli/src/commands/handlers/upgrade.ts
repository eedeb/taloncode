import { Effect } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export default Runtime.handler(
  Commands.commands.upgrade,
  Effect.fn("cli.upgrade")(function* () {
    const { run } = yield* Effect.promise(() => import("../../talon/upgrade"))
    if (!(yield* Effect.promise(run))) process.exitCode = 1
  }),
)
