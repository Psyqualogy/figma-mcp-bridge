// Prepares a Windows Figma install for the relaunch tooling: patches app.asar so
// Figma stops stripping --remote-debugging-port, and keeps that flag on a separate
// "Figma (bridge)" shortcut, never on the everyday one (the open port is
// unauthenticated local control of the Figma session).
// Safe to re-run; after a Figma update run it again (install dir changed, patch lost).
// Handles scoop (resources beside Figma.exe) and Squirrel layouts, i.e. winget or
// the official setup (%LOCALAPPDATA%\Figma\app-<version>, newest dir wins).
// Usage: node setup.mjs [--check] [--port 9222] [--figma <Figma.exe>]
// Requires Node 22+. Windows only (shortcut editing uses WScript.Shell).

import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const CHECK = args.includes("--check");
const PORT = Number(arg("--port", process.env.FIGMA_PORT ?? 9222));
const ORIGINAL = Buffer.from('removeSwitch("remote-debugging-port")');
const PATCHED = Buffer.from('removeSwitch("remote-debugXing-port")');

const log = (status, message) => console.log(`${status.padEnd(9)} ${message}`);
const ok = (m) => log("ok", m);
const set = (m) => log("set", m);
const warn = (m) => log("warn", m);
const fail = (m) => log("fail", m);
const skip = (m) => log("skip", m);

if (process.platform !== "win32") {
  fail("Windows only; use `figma-use patch` plus the app-bundle flag on macOS");
  process.exit(1);
}

// 1. Locate the install. FIGMA_BIN wins; then the official per-user location;
// then scoop's current junction. Scoop keeps resources beside Figma.exe; a Squirrel
// install (winget, the official setup) keeps one app-<version> dir per release.
const candidates = [
  process.env.FIGMA_BIN,
  path.join(process.env.LOCALAPPDATA ?? "", "Figma", "Figma.exe"),
  path.join(homedir(), "scoop", "apps", "figma", "current", "Figma.exe"),
].filter(Boolean);
const exe = arg(
  "--figma",
  candidates.find((p) => existsSync(p))
);
if (!exe) {
  fail("no Figma.exe found; pass --figma or set FIGMA_BIN");
  process.exit(1);
}
let installDir;
try {
  installDir = path.dirname(realpathSync(exe));
} catch {
  fail(`cannot resolve ${exe}`);
  process.exit(1);
}
ok(`install ${installDir}`);

// The root Figma.exe of a Squirrel install only launches the newest app-<version>;
// patch the asar that is actually loaded. Highest version wins, so a self-update
// (new app dir) is handled by re-running this script.
const asarIn = (dir) => path.join(dir, "resources", "app.asar");
const newestAppDir = () => {
  const name = readdirSync(installDir)
    .filter((n) => /^app-\d+\.\d+\.\d+$/.test(n) && existsSync(asarIn(path.join(installDir, n))))
    .sort((a, b) => {
      const x = a.slice(4).split(".").map(Number);
      const y = b.slice(4).split(".").map(Number);
      for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
      return 0;
    })
    .at(-1);
  return name ? path.join(installDir, name) : undefined;
};
const appDir = existsSync(asarIn(installDir)) ? installDir : newestAppDir();
if (!appDir) {
  fail(`missing ${asarIn(installDir)} and no app-* directory under ${installDir}`);
  process.exit(1);
}
if (appDir !== installDir) ok(`app ${path.basename(appDir)}`);

// 2. A scoop install that is not held loses this patch on the next update.
const manifest = path.join(installDir, "scoop-install.json");
if (existsSync(manifest)) {
  const hold = JSON.parse(readFileSync(manifest, "utf8")).hold === true;
  if (hold) ok("scoop hold is set");
  else warn(`not held: run \`scoop hold figma\`, or re-run this script after every update`);
} else {
  skip("not a scoop install (no scoop-install.json)");
}

// 3. Patch app.asar. Same-length swap, done on the buffer, so no repacking.
const asar = asarIn(appDir);
const backup = `${asar}.bak`;
if (!existsSync(asar)) {
  fail(`missing ${asar}`);
  process.exit(1);
}
const buf = readFileSync(asar);
const at = buf.indexOf(ORIGINAL);
const already = buf.indexOf(PATCHED) >= 0;
if (already) {
  ok("app.asar already patched");
} else if (at < 0) {
  fail("neither string found: Figma changed its startup code; patch by hand");
  process.exit(1);
} else if (CHECK) {
  warn(`would patch ${asar}`);
} else {
  if (!existsSync(backup)) copyFileSync(asar, backup);
  PATCHED.copy(buf, at);
  writeFileSync(asar, buf);
  const after = readFileSync(asar);
  if (after.indexOf(PATCHED) < 0 || after.indexOf(ORIGINAL) >= 0) {
    fail("write verification failed; reinstall and patch by hand");
    process.exit(1);
  }
  set(`patched ${asar} (backup ${backup})`);
}

// 4. Shortcuts. The debug flag lives on a second shortcut only; the everyday
// one stays clean, so the port is only open when Figma is started through it.
// Scoop rewrites the everyday shortcut on every update without arguments, so a
// fresh update needs this step again.
const programs = path.join(
  process.env.APPDATA ?? "",
  "Microsoft",
  "Windows",
  "Start Menu",
  "Programs"
);
const normal =
  [path.join(programs, "Scoop Apps", "Figma.lnk"), path.join(programs, "Figma.lnk")].find((p) =>
    existsSync(p)
  ) ?? path.join(programs, "Scoop Apps", "Figma.lnk");
const debug = path.join(path.dirname(normal), "Figma (bridge).lnk");

const script = [
  "$ErrorActionPreference = 'Stop'",
  "$s = New-Object -ComObject WScript.Shell",
  "$flag = '--remote-debugging-port=' + $env:FIGMA_CDP_PORT",
  "$normal = $env:FIGMA_NORMAL",
  "$debug = $env:FIGMA_DEBUG",
  "$target = $env:FIGMA_EXE",
  "$cwd = Split-Path -Parent $target",
  "$icon = $target + ',0'",
  "$base = ''",
  "if (Test-Path -LiteralPath $normal) { $n = $s.CreateShortcut($normal); $target = $n.TargetPath; if ($n.WorkingDirectory) { $cwd = $n.WorkingDirectory }; if ($n.IconLocation) { $icon = $n.IconLocation }; $base = $n.Arguments; if ($base -match '--remote-debugging-port') { $base = (($base -split '\\s+') | Where-Object { $_ -and $_ -notmatch '^--remote-debugging-port(=|$)' }) -join ' '; if ($env:FIGMA_CHECK -eq '1') { 'WOULD-CLEAN' } else { $n.Arguments = $base; $n.Save(); 'CLEANED' } } } else { 'NO-NORMAL' }",
  "$debugArgs = ($base + ' ' + $flag).Trim()",
  "$same = $false",
  "if (Test-Path -LiteralPath $debug) { $d = $s.CreateShortcut($debug); $same = ($d.TargetPath -eq $target -and $d.Arguments -eq $debugArgs) }",
  "if ($same) { 'OK' } elseif ($env:FIGMA_CHECK -eq '1') { 'WOULD-WRITE' } else { $d = $s.CreateShortcut($debug); $d.TargetPath = $target; $d.WorkingDirectory = $cwd; $d.IconLocation = $icon; $d.Description = 'Figma with the CDP port open for figma-bridge'; $d.Arguments = $debugArgs; $d.Save(); 'WROTE' }",
  "'DEBUG=' + $debug",
].join("; ");
const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
  encoding: "utf8",
  env: {
    ...process.env,
    FIGMA_NORMAL: normal,
    FIGMA_DEBUG: debug,
    FIGMA_EXE: path.join(installDir, "Figma.exe"),
    FIGMA_CDP_PORT: String(PORT),
    FIGMA_CHECK: CHECK ? "1" : "0",
  },
});
const out = (r.stdout ?? "").trim();
if (r.status !== 0 || !out.includes("DEBUG=")) {
  fail(`shortcut edit failed: ${(r.stderr ?? "").trim().split("\n")[0] || "no output"}`);
} else {
  for (const line of out.split(/\r?\n/)) {
    if (line === "CLEANED") set(`removed the debug flag from ${normal}`);
    else if (line === "WOULD-CLEAN") warn(`would remove the debug flag from ${normal}`);
    else if (line === "NO-NORMAL")
      skip("no everyday shortcut; debug shortcut built from Figma.exe");
    else if (line === "WROTE") set(`wrote ${debug}`);
    else if (line === "WOULD-WRITE") warn(`would write ${debug}`);
    else if (line === "OK") ok(`${debug} is up to date`);
    else if (line.startsWith("DEBUG=")) ok(`debug launch: ${line.slice(6)}`);
  }
}

// 5. Probe the port. Reachable means Figma was started through the debug
// shortcut; unreachable is normal when Figma is closed or launched normally.
let reachable = false;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/version`, {
    signal: AbortSignal.timeout(1500),
  });
  reachable = res.ok;
} catch {}
if (reachable) ok(`CDP is answering on ${PORT}`);
else skip(`CDP not on ${PORT}; start Figma from "Figma (bridge)" and re-check`);

if (CHECK) console.log("dry run: no changes written");
else console.log('done: use "Figma (bridge)" while working with the bridge');
