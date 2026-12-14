import { EOL } from "node:os"
import { Effect } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export default Runtime.handler(
  Commands.commands.savings,
  Effect.fn("cli.savings")(function* (input) {
    const savings = yield* Effect.promise(() => import("../../talon/savings"))
    const summary = savings.summarize(savings.read())
    process.stdout.write((input.json ? JSON.stringify(summary, null, 2) : savings.format(summary)) + EOL)
  }),
)
