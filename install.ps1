# Talon Code installer for Windows (PowerShell 5.1 or later).
#
#   .\install.ps1                  from a checkout you already cloned (this is the usual way)
#   irm https://raw.githubusercontent.com/eedeb/taloncode/main/install.ps1 | iex
#                                  clones the repo to %USERPROFILE%\.taloncode\src first
#
# It makes sure Bun is installed, installs the dependencies, writes a `taloncode` launcher into
# %USERPROFILE%\.taloncode\bin, puts that folder on your PATH, and asks for your OpenAI and Jev keys.
# Re-running it is safe: it updates in place.
param(
    [string]$Dir = "",
    [string]$Repo = $(if ($env:TALONCODE_REPO) { $env:TALONCODE_REPO } else { "https://github.com/eedeb/taloncode" }),
    [string]$Branch = $env:TALONCODE_BRANCH,
    [switch]$NoModifyPath,
    [switch]$SkipSetup,
    [switch]$SkipDeps
)

$ErrorActionPreference = "Stop"
$HomeDir = if ($env:TALONCODE_HOME) { $env:TALONCODE_HOME } else { Join-Path $env:USERPROFILE ".taloncode" }
$BinDir = Join-Path $HomeDir "bin"

function Say($text) { Write-Host $text -ForegroundColor DarkGray }
function Fail($text) { Write-Host "Error: $text" -ForegroundColor Red; exit 1 }

# ── where the source is ──────────────────────────────────────────────────────────────────────────────────────────
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { "" }
if (-not $Dir) {
    if ($scriptDir -and (Test-Path (Join-Path $scriptDir "packages\cli\src\index.ts"))) { $Dir = $scriptDir }
    else { $Dir = Join-Path $HomeDir "src" }
}

if (-not (Test-Path (Join-Path $Dir "packages\cli\src\index.ts"))) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail "git is needed to download Talon Code. Install Git for Windows and run this again." }
    if (Test-Path (Join-Path $Dir ".git")) { Fail "$Dir is a git checkout without Talon Code in it. Pass -Dir to point at the right folder." }
    Say "Downloading Talon Code into $Dir"
    New-Item -ItemType Directory -Force -Path (Split-Path $Dir) | Out-Null
    if ($Branch) { git clone --depth 1 --branch $Branch $Repo $Dir } else { git clone --depth 1 $Repo $Dir }
    if ($LASTEXITCODE -ne 0) { Fail "git clone failed" }
}
elseif (($Dir -eq (Join-Path $HomeDir "src")) -and (Test-Path (Join-Path $Dir ".git")) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    Say "Updating the copy in $Dir"
    git -C $Dir pull --ff-only
    if ($LASTEXITCODE -ne 0) { Write-Host "Couldn't update it; carrying on with what's there." -ForegroundColor Yellow }
}

# ── Bun ──────────────────────────────────────────────────────────────────────────────────────────────────────────
$wanted = "1.4.4"
$pkg = Get-Content (Join-Path $Dir "package.json") -Raw
if ($pkg -match '"packageManager":\s*"bun@([0-9.]+)"') { $wanted = $Matches[1] }

function Find-Bun {
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $local = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
    if (Test-Path $local) { return $local }
    return $null
}

$Bun = Find-Bun
if (-not $Bun) {
    Say "Installing Bun $wanted"
    & ([scriptblock]::Create((Invoke-RestMethod https://bun.sh/install.ps1))) -Version $wanted
    $Bun = Find-Bun
    if (-not $Bun) { Fail "Bun didn't install. See https://bun.sh for other ways to install it." }
}
Say "Using Bun $(& $Bun --version) at $Bun"

# ── dependencies ─────────────────────────────────────────────────────────────────────────────────────────────────
if (-not $SkipDeps) {
    Say "Installing dependencies (a few minutes the first time)"
    Push-Location $Dir
    try { & $Bun install; if ($LASTEXITCODE -ne 0) { Fail "bun install failed" } } finally { Pop-Location }
}

$Preload = Join-Path $Dir "packages\cli\node_modules\@opentui\solid\scripts\preload.js"
if (-not (Test-Path $Preload)) { Fail "The dependencies aren't installed (missing $Preload). Run 'bun install' in $Dir." }

# ── launcher ─────────────────────────────────────────────────────────────────────────────────────────────────────
# Bun finds the Solid JSX preload through a bunfig.toml in the current folder, which is wrong for a program run from
# any project. BUN_OPTIONS passes it to this process and to the background server it starts.
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$Launcher = Join-Path $BinDir "taloncode.cmd"
$Entry = Join-Path $Dir "packages\cli\src\index.ts"
@"
@echo off
rem Written by the Talon Code installer. Re-run install.ps1 to rewrite it.
set "BUN_OPTIONS=--preload=$Preload %BUN_OPTIONS%"
"$Bun" "$Entry" %*
"@ | Set-Content -Path $Launcher -Encoding ASCII
Say "Wrote $Launcher"

# ── PATH ─────────────────────────────────────────────────────────────────────────────────────────────────────────
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (($userPath -split ";") -notcontains $BinDir) {
    if (-not $NoModifyPath) {
        [Environment]::SetEnvironmentVariable("Path", ($userPath.TrimEnd(";") + ";" + $BinDir), "User")
        $env:Path = $env:Path + ";" + $BinDir
        Say "Added $BinDir to your PATH (open a new terminal to pick it up)"
    } else {
        Write-Host "Add $BinDir to your PATH." -ForegroundColor Yellow
    }
}

# ── keys ─────────────────────────────────────────────────────────────────────────────────────────────────────────
if (-not $SkipSetup) {
    & $Launcher setup
    if ($LASTEXITCODE -ne 0) { Write-Host "Setup didn't finish. Run 'taloncode setup' when you have your keys." -ForegroundColor Yellow }
}

Write-Host ""
Write-Host "Talon Code is installed." -ForegroundColor Yellow
Say "Open a new terminal, go to a project folder, and run:  taloncode"
Say "Update later with:  taloncode upgrade     Savings so far:  taloncode savings"
