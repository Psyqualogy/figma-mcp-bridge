// Prepares a Windows Figma install for the relaunch tooling: patches app.asar so
// Figma stops stripping --remote-debugging-port, and puts that flag on the shortcut.
// Safe to re-run; after a Figma update run it again (install dir changed, patch lost).
// Usage: node setup.mjs [--check] [--port 9222] [--figma <Figma.exe>]
// Requires Node 22+. Windows only (shortcut editing uses WScript.Shell).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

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
// then scoop's current junction. Resources sit beside Figma.exe in both layouts.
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
const asar = path.join(installDir, "resources", "app.asar");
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

// 4. Make sure the launch shortcut carries the flag. Scoop rewrites this file on
// every update without arguments, so a fresh update needs this step again.
const shortcuts = [
  path.join(
    process.env.APPDATA ?? "",
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Scoop Apps",
    "Figma.lnk"
  ),
  path.join(
    process.env.APPDATA ?? "",
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Figma.lnk"
  ),
].filter((p) => existsSync(p));
if (shortcuts.length === 0) {
  warn("no Figma.lnk found; launch with: Figma.exe --remote-debugging-port=" + PORT);
} else {
  const lnk = shortcuts[0];
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$s = New-Object -ComObject WScript.Shell",
    "$l = $s.CreateShortcut($env:FIGMA_SHORTCUT)",
    "$flag = '--remote-debugging-port=' + $env:FIGMA_CDP_PORT",
    "if ($l.Arguments -split '\\s+' -contains $flag) { 'OK' } else { $l.Arguments = ($l.Arguments + ' ' + $flag).Trim(); $l.Save(); 'SET' }",
  ].join("; ");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: { ...process.env, FIGMA_SHORTCUT: lnk, FIGMA_CDP_PORT: String(PORT) },
  });
  const out = (r.stdout ?? "").trim();
  if (r.status !== 0 || out === "") {
    fail(`shortcut edit failed: ${(r.stderr ?? "").trim().split("\n")[0] || "no output"}`);
  } else if (out === "OK") {
    ok(`shortcut has --remote-debugging-port=${PORT}`);
  } else if (CHECK) {
    warn(`would add --remote-debugging-port=${PORT} to ${lnk}`);
  } else {
    set(`added --remote-debugging-port=${PORT} to ${lnk}`);
  }
}

// 5. Probe the port. Reachable means Figma is already running with the flag;
// unreachable is normal when it is closed (the shortcut adds the flag on launch).
let reachable = false;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/version`, {
    signal: AbortSignal.timeout(1500),
  });
  reachable = res.ok;
} catch {}
if (reachable) ok(`CDP is answering on ${PORT}`);
else skip(`CDP not on ${PORT} yet; start Figma from the shortcut and re-check`);

if (CHECK) console.log("dry run: no changes written");
else console.log("done: launch Figma from the shortcut, then `just connected`");
