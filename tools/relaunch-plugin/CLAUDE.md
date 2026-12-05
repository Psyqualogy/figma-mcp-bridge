# Plugin relaunch automation

Restarts the figma-bridge plugin without asking the user to press anything:
closes any running instance, then launches it. Use it on `No plugin connected`
or whenever the plugin seems stuck. `open.mjs` does the same but starts Figma
first when it is closed.

```bash
just relaunch   # = node tools/relaunch-plugin/relaunch.mjs (run from the bridge repo root)
just open       # = node tools/relaunch-plugin/open.mjs
```

Read this file only when `just relaunch` fails or the tool needs work.

## Open vs relaunch

`open.mjs` is for "Figma is not running (with the port) yet":

- CDP already answers on the port -> it just runs `relaunch.mjs`.
- No Figma.exe process -> starts `Figma (bridge).lnk` (or `Figma.exe
--remote-debugging-port=9222` when the shortcut is missing), polls
  `/json/version` for up to `--wait` seconds (default 30), then relaunches.
- Figma.exe runs without the port -> exits 1 and asks you to close it; the flag
  cannot be added to a live process and killing Figma could drop unsaved work.

It still needs a design tab open, because that is the only page the relaunch
sequence can drive (exit 3 otherwise). `setup.mjs` stays the installer: it
prepares the patched asar and the shortcut, `open.mjs` only launches.

Close: for each file the bridge leader lists, it sends a `run_script` that
defers `figma.closePlugin()` by 300 ms (immediate close would tear down the
WebSocket before the reply leaves), then waits up to 10 s for the file to drop.
There is no close API from outside Figma. This needs run_script enabled on the
leader (`FIGMA_BRIDGE_ENABLE_RUN_SCRIPT=1`); otherwise the close is skipped
with a message and the launch still runs. All connected files are closed, but
only the open design tab is relaunched.

Launch: it brings the design tab to front and presses Escape (clears a stale menu),
then drives Figma's Quick Actions through CDP (open menu, type the plugin name,
click the result, press Enter when the click only highlights it -- 126.9.x),
retrying the whole sequence up to 3 times, and exits 0 once the bridge leader reports a connected file on two checks 1.5 s apart
(`list_files` RPC on the bridge port; counting sockets was wrong because
follower MCP servers also hold connections to it). Options: `--port <cdp-port>` (default 9222 or `FIGMA_PORT`),
`--name "<plugin name>"` (default `Figma MCP Bridge`). The bridge port is 1994,
overridable with `FIGMA_BRIDGE_PORT`.

## Portability

The script itself is OS-neutral and dependency-free: Node 22+ globals (`fetch`,
`WebSocket`), CDP, and the bridge leader's `/rpc` for the connection check. It
works for any user on any OS **after the setup below**, which is per-install and
OS-specific. It does not need figma-use.

If no bridge server is running, the check degrades to "not connected": the
script still relaunches, but cannot confirm the connection and exits 1 after 30 s.

## Why this exists

Figma has no launch API and no deep link. OS-level input does not work either:
`SendKeys` and scan-code `SendInput` are ignored even with the Figma window
focused and keyboard focus sunk into `Chrome_RenderWidgetHostHWND` (tested
2026-10-24). CDP is the only working route, and Chromium browser-level
accelerators ignore CDP-dispatched keys, so the script clicks DOM elements
instead of sending `Ctrl+Alt+P`.

## Prerequisites (Windows)

Run `node tools/relaunch-plugin/setup.mjs --check` first, then without
`--check`. It is idempotent and re-run after every Figma update; `--port` and
`--figma` override the port and the executable. It finds both layouts: scoop
(resources beside `Figma.exe`) and Squirrel, i.e. winget or the official setup
(`%LOCALAPPDATA%\Figma\app-<version>`, where it patches the newest version
dir; `figma-use patch` only knows `%LOCALAPPDATA%\Figma`).

1. **Patched app.** Figma 126+ strips `--remote-debugging-port` from argv. The
   installed `app.asar` must have `removeSwitch("remote-debugging-port")`
   replaced with `removeSwitch("remote-debugXing-port")` (keep `app.asar.bak`
   beside it). On macOS use `figma-use patch` and re-sign the bundle.
2. **Launch flag.** Figma must start with `--remote-debugging-port=9222`. The
   script puts it on a separate `Figma (bridge).lnk` and keeps the everyday
   shortcut clean, so the port is only open when Figma is started through the
   debug shortcut. Without the port the script cannot attach and the fallback is
   asking the user for `Ctrl+Alt+P` (reconnects in about 10-15 s).

Install (Windows): `winget install --id Figma.Figma -e --version <version>`
pins the starting version for the whole team; scoop (`scoop install figma` +
`scoop hold figma`) is the alternative on a dev machine. Either way Figma
updates itself, so the pin only decides where the team starts: after an update
the new `app-<version>` dir has an unpatched asar, so re-run `setup.mjs`.

This machine: winget install 126.12.8, patched asar at
`%LOCALAPPDATA%\Figma\app-126.12.8\resources\app.asar` (backup `app.asar.bak`),
launch via `...\Programs\Figma (bridge).lnk`, everyday `Figma.lnk` without
arguments. A scoop update replaces the version folder and regenerates the
everyday shortcut, so the patch is lost there too: unhold, update, re-run
`setup.mjs`, re-hold.

## Caveats

- The debug port is unauthenticated: any local process (and any local user) can
  read open documents and run JS in the Figma page while it is open. Only launch
  `Figma (bridge)` when the bridge is actually needed; the normal shortcut keeps
  the port closed. A page in a browser cannot reach it: the endpoint rejects
  foreign `Host` headers (DNS rebinding) and WebSocket origins.
- `figma-use` is installed globally on this machine and works with the port,
  but nothing here depends on it.
