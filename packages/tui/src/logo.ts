// "talon" and "code" in the four-row block lettering the CLI presentation draws (_ ^ ~ , are shadow marks).
const word = (rows: readonly (readonly string[])[]) =>
  [0, 1, 2, 3].map((row) => rows.map((letter) => letter[row]).join(" "))

const t = [" ▄  ", "▀█▀▀", " █__", " ▀▀▀"]
const a = ["    ", "█▀▀█", "█▀▀█", "▀  ▀"]
const l = ["▄   ", "█   ", "█   ", "▀▀▀▀"]
const o = ["    ", "█▀▀█", "█__█", "▀▀▀▀"]
const n = ["    ", "█▀▀▄", "█__█", "▀~~▀"]
const c = ["    ", "█▀▀▀", "█___", "▀▀▀▀"]
const d = ["   ▄", "█▀▀█", "█__█", "▀▀▀▀"]
const e = ["    ", "█▀▀█", "█^^^", "▀▀▀▀"]

export const logo = {
  left: word([t, a, l, o, n]),
  right: word([c, o, d, e]),
}

export const go = {
  left: ["    ", "█▀▀▀", "█_^█", "▀▀▀▀"],
  right: ["    ", "█▀▀█", "█__█", "▀▀▀▀"],
}
