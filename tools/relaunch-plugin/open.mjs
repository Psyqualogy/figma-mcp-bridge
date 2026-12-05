// Opens Figma with the CDP port when it is closed, then restarts the bridge plugin:
// start "Figma (bridge)" -> wait for /json/version -> relaunch.mjs.
// Attaches when Figma already exposes the port. Refuses to kill a Figma started
// without it (that would drop unsaved work); close it yourself and re-run.
// Usage: node open.mjs [--port 9222] [--name "Figma MCP Bridge"] [--wait 30]
// Requires Node 22+. Windows only for the launch step (setup.mjs, same setup).

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(arg("--port", process.env.FIGMA_PORT ?? 9222));
const PLUGIN = arg("--name", "Figma MCP Bridge");
const WAIT = Number(arg("--wait", 30));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (status, message) => console.log(`${status.padEnd(9)} ${message}`);
const ok = (m) => log("ok", m);
const set = (m) => log("set", m);
const fail = (m) => log("fail", m);

const cdpUp = async () => {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
};

const figmaRunning = () => {
  const r = spawnSync("tasklist", ["/FI", "IMAGENAME eq Figma.exe", "/NH"], { encoding: "utf8" });
  return /Figma\.exe/i.test(r.stdout ?? "");
};

const relaunch = () =>
  new Promise((resolve) => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const child = spawn(
      process.execPath,
      [path.join(here, "relaunch.mjs"), "--port", String(PORT), "--name", PLUGIN],
      { stdio: "inherit" }
    );
    child.on("exit", (code) => resolve(code ?? 1));
  });

if (await cdpUp()) {
  ok(`CDP already answering on ${PORT}`);
  process.exit(await relaunch());
}

if (process.platform !== "win32") {
  fail(`Figma is not exposing CDP on ${PORT}; start it with --remote-debugging-port=${PORT}`);
  process.exit(1);
}

if (figmaRunning()) {
  fail(
    `Figma is running without the CDP port on ${PORT}; close it (unsaved work?) and re-run, ` +
      'or start it from "Figma (bridge)"'
  );
  process.exit(1);
}

// The debug shortcut carries the port and the right working directory; setup.mjs
// writes it beside the everyday shortcut.
const programs = path.join(
  process.env.APPDATA ?? "",
  "Microsoft",
  "Windows",
  "Start Menu",
  "Programs"
);
const shortcut = [
  path.join(programs, "Scoop Apps", "Figma (bridge).lnk"),
  path.join(programs, "Figma (bridge).lnk"),
].find((p) => existsSync(p));
const exeCandidates = [
  process.env.FIGMA_BIN,
  path.join(process.env.LOCALAPPDATA ?? "", "Figma", "Figma.exe"),
  path.join(homedir(), "scoop", "apps", "figma", "current", "Figma.exe"),
].filter(Boolean);

if (shortcut) {
  // `start` resolves the .lnk, keeping the flag setup.mjs put on it.
  spawn("cmd", ["/c", "start", "", shortcut], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  set(`launched ${shortcut}`);
} else {
  const exe = exeCandidates.find((p) => existsSync(p));
  if (!exe) {
    fail('no "Figma (bridge)" shortcut and no Figma.exe found; run setup.mjs first');
    process.exit(1);
  }
  spawn(exe, [`--remote-debugging-port=${PORT}`], {
    cwd: path.dirname(exe),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  set(`launched ${exe} --remote-debugging-port=${PORT}`);
}

const start = Date.now();
while (!(await cdpUp())) {
  if ((Date.now() - start) / 1000 > WAIT) {
    fail(`CDP did not answer on ${PORT} within ${WAIT}s`);
    process.exit(1);
  }
  await sleep(500);
}
ok(`CDP answering on ${PORT}`);
process.exit(await relaunch());
