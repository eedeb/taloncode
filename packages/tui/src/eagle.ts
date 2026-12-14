/**
 * Talon Code's mascot and wordmark, drawn from pixels. Every character of a picture is one pixel and each text row
 * carries two (a half block: the top pixel is the foreground, the bottom pixel the background), so a 20 x 18 eagle is
 * 20 columns by 9 rows.
 *
 * The eagle is the Talon mascot: a cube head with angled brows, squinting eyes, pink cheeks and a chunky gold beak.
 */

export const EAGLE = [
  "..wwwwwwwwwwwwwwww..",
  ".WWWWWWWWWWWWWWWWWw.",
  ".WWKKWWWWWWWWWWKKWw.",
  ".WWWWKKWWWWWWKKWWWw.",
  ".WWWWWWKKWWKKWWWWWw.",
  ".WWWWWWWWWWWWWWWWWw.",
  ".WWWKWWWWWWWWWWKWWw.",
  ".WWWWKWWWWWWWWKWWWw.",
  ".WPPKWWGGGGGGWWKPPw.",
  ".WPPWWWGGGGGGWWWPPw.",
  ".WWWWWWWggggWWWWWWw.",
  ".WWWWWWWggggWWWWWWw.",
  ".WWWWWWWWWWWWWWWWWw.",
  ".wwwwwwwwwwwwwwwwww.",
  "..BWWBBWWBBWWBBWWB..",
  "..BWBBBWBBBWBBBWBB..",
  ".bBBBBBBBBBBBBBBBBb.",
  ".bbBBbBBbBBbBBbBBbb.",
] as const

/** The eagle's own colours: it is a character, so it doesn't follow the theme. */
export const EAGLE_COLORS: Readonly<Record<string, string>> = {
  W: "#f4f2ed", // head
  w: "#cfcac0", // head edge
  K: "#141416", // brows and eyes
  G: "#f4b740", // beak
  g: "#c98a1f", // beak underside
  P: "#e9a0a0", // cheeks
  B: "#8a5a2b", // body
  b: "#5a3a1c", // body shadow
}

/** Behind the eagle on a light terminal, so the white head doesn't vanish into paper: the app icon's night tile. */
export const EAGLE_TILE = "#0b0b0d"

export interface Run {
  readonly text: string
  readonly fg?: string
  readonly bg?: string
}

/** Pairs of pixel rows as lines of same-coloured runs. `tile` fills the empty pixels. */
export function eagleLines(tile?: string): Run[][] {
  const colour = (pixel: string | undefined) => (pixel && pixel !== "." ? EAGLE_COLORS[pixel] : tile)
  const lines: Run[][] = []
  for (let y = 0; y < EAGLE.length; y += 2) {
    const top = EAGLE[y]!
    const bottom = EAGLE[y + 1] ?? ""
    const cells: Array<{ char: string; fg?: string; bg?: string }> = []
    for (let x = 0; x < top.length; x++) {
      const upper = colour(top[x])
      const lower = colour(bottom[x])
      if (!upper && !lower) cells.push({ char: " " })
      else if (upper === lower) cells.push({ char: "█", fg: upper })
      else if (upper && lower) cells.push({ char: "▀", fg: upper, bg: lower })
      else if (upper) cells.push({ char: "▀", fg: upper })
      else cells.push({ char: "▄", fg: lower })
    }
    const runs: Run[] = []
    for (const cell of cells) {
      const last = runs.at(-1)
      if (last && last.fg === cell.fg && last.bg === cell.bg) runs[runs.length - 1] = { ...last, text: last.text + cell.char }
      else runs.push({ text: cell.char, fg: cell.fg, bg: cell.bg })
    }
    lines.push(runs)
  }
  return lines
}

// ── wordmark ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A 5 x 5 pixel capital for each letter in "TALON CODE". */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  A: [".###.", "#...#", "#####", "#...#", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", ".###."],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  C: [".####", "#....", "#....", "#....", ".####"],
  D: ["####.", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "####.", "#....", "#####"],
}

/** The pixel rows of a word, one pixel between letters. */
export function pixels(word: string): string[] {
  return Array.from({ length: 5 }, (_, row) =>
    Array.from(word, (letter) => (GLYPHS[letter] ?? GLYPHS.O!)[row]!).join("."),
  )
}

/** Three text rows (two pixels each; the last row has one) for a word, as plain block characters. */
export function wordLines(word: string): string[] {
  const rows = pixels(word)
  const lines: string[] = []
  for (let y = 0; y < rows.length; y += 2) {
    const top = rows[y]!
    const bottom = rows[y + 1] ?? ""
    lines.push(
      Array.from(top, (_, x) => {
        const upper = top[x] === "#"
        const lower = bottom[x] === "#"
        return upper && lower ? "█" : upper ? "▀" : lower ? "▄" : " "
      }).join(""),
    )
  }
  return lines
}

export const WORD = { talon: "TALON", code: "CODE" } as const
