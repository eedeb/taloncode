import { RGBA, TextAttributes } from "@opentui/core"
import { For } from "solid-js"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { useTheme } from "../context/theme"
import { eagleLines, EAGLE_TILE, wordLines, WORD } from "../eagle"

export function Logo() {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()

  // The eagle sits on the app icon's night tile on a light terminal, so its white head stays visible.
  const light = () => {
    const bg = theme.background.base
    return 0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b > 0.5
  }
  const eagle = () => eagleLines(light() ? EAGLE_TILE : undefined)
  const tall = () => dimensions().height >= 24
  const wide = () => dimensions().width >= 56

  const Word = (props: { text: string; fg: RGBA }) => (
    <box>
      <For each={wordLines(props.text)}>
        {(line) => (
          <text fg={props.fg} selectable={false}>
            {line}
          </text>
        )}
      </For>
    </box>
  )

  return (
    <box alignItems="center">
      {dimensions().height < 12 ? null : dimensions().width < 30 ? (
        <text fg={theme.text.action.primary.selected} attributes={TextAttributes.BOLD} selectable={false}>
          TALON CODE
        </text>
      ) : (
        <>
          {tall() ? (
            <box paddingBottom={1}>
              <For each={eagle()}>
                {(line) => (
                  <box flexDirection="row">
                    <For each={line}>
                      {(run) => (
                        <text fg={run.fg ? RGBA.fromHex(run.fg) : undefined} bg={run.bg ? RGBA.fromHex(run.bg) : undefined} selectable={false}>
                          {run.text}
                        </text>
                      )}
                    </For>
                  </box>
                )}
              </For>
            </box>
          ) : null}
          {wide() ? (
            <box flexDirection="row" gap={3}>
              <Word text={WORD.talon} fg={theme.text.action.primary.selected} />
              <Word text={WORD.code} fg={theme.text.base} />
            </box>
          ) : (
            <box alignItems="center">
              <Word text={WORD.talon} fg={theme.text.action.primary.selected} />
              <Word text={WORD.code} fg={theme.text.base} />
            </box>
          )}
        </>
      )}
    </box>
  )
}
