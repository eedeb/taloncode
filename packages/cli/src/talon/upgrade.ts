import { intro, log, outro } from "@clack/prompts"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/** The checkout this CLI is running from: packages/cli/src/talon -> repo root. */
export const root = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..")

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

/** `taloncode upgrade`: git pull in the checkout, then bun install. Returns true when it ended in a good state. */
export async function run(): Promise<boolean> {
  intro("Update Talon Code")
  const dir = root()
  if (!fs.existsSync(path.join(dir, ".git"))) {
    log.error(`${dir} isn't a git checkout, so there's nothing to pull. Re-run the installer to update.`)
    outro("Not updated")
    return false
  }
  const dirty = git(dir, "status", "--porcelain", "--untracked-files=no").stdout.trim()
  if (dirty) {
    log.warn("You have local changes in the checkout; commit or stash them first.\n" + dirty.split("\n").slice(0, 8).join("\n"))
    outro("Not updated")
    return false
  }
  const before = git(dir, "rev-parse", "--short", "HEAD").stdout.trim()
  const pull = git(dir, "pull", "--ff-only")
  if (pull.status !== 0) {
    log.error((pull.stderr || pull.stdout).trim() || "git pull failed")
    outro("Not updated")
    return false
  }
  const after = git(dir, "rev-parse", "--short", "HEAD").stdout.trim()
  if (before === after) {
    outro(`Already up to date (${after})`)
    return true
  }
  log.info(`${before} → ${after}. Installing dependencies…`)
  const install = spawnSync(process.execPath, ["install"], { cwd: dir, stdio: "inherit" })
  if (install.status !== 0) {
    log.error("bun install failed. Run it by hand in " + dir)
    outro("Updated, but dependencies need attention")
    return false
  }
  outro(`Updated to ${after}. Restart any running Talon Code windows.`)
  return true
}
