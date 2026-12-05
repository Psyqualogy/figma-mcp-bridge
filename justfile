# Build the local fork (branch feat/serialize-bindings): server/dist for the MCP, plugin/dist for Figma.
# Figma imports plugin/manifest.json, which loads dist/code.js + dist/index.html.

[windows]
set shell := ["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]

# rebuild server and plugin on the current branch
default: build

# rebuild both; then /mcp reconnect for server changes (the plugin restarts itself)
build: build-server build-plugin

[working-directory('server')]
build-server:
    bun install --frozen-lockfile
    bun run build

# The UI build empties dist/ (emptyOutDir) before code.js is rewritten; Figma's hot reload
# fires in that gap, fails with ENOENT on dist/code.js and leaves the plugin dead. Restart it.
[working-directory('plugin')]
build-plugin: && relaunch
    bun install --frozen-lockfile
    bun run build

# both builds, plugin typecheck and prettier (local-only paths are in .prettierignore); restarts the plugin like build-plugin
check: && relaunch
    bun run check

# Figma Plugin API docs via ctx7, e.g. just docs "setCurrentPageAsync dynamic-page"
docs query:
    ctx7 docs /websites/developers_figma_plugins "{{ query }}"

# restart the bridge plugin in Figma: close it if running, then launch (docs: tools/relaunch-plugin/CLAUDE.md)
relaunch:
    node tools/relaunch-plugin/relaunch.mjs

# open Figma with the CDP port when it is closed, then restart the plugin
open:
    node tools/relaunch-plugin/open.mjs

# list the files whose plugin is attached to the bridge leader; exit 1 if none or no leader
[script("pwsh", "-nop")]
connected:
    $port = if ($env:FIGMA_BRIDGE_PORT) { $env:FIGMA_BRIDGE_PORT } else { 1994 }
    try {
        $files = (Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/rpc" -ContentType application/json -Body '{"tool":"list_files"}' -TimeoutSec 3).data
    } catch {
        "no bridge leader on $port"; exit 1
    }
    if (-not $files) { "no plugin connected"; exit 1 }
    $files | ForEach-Object { "$($_.fileName) ($($_.fileKey))" }

# fail if the Claude Code (.mcp.json) and OpenCode (opencode.json) figma-bridge launch configs differ
[script("pwsh", "-nop")]
mcp-check:
    $cc = (Get-Content .mcp.json -Raw | ConvertFrom-Json).mcpServers.'figma-bridge'
    $oc = (Get-Content opencode.json -Raw | ConvertFrom-Json).mcp.servers.'figma-bridge'
    $a = [ordered]@{ command = @($cc.command) + @($cc.args); env = $cc.env } | ConvertTo-Json -Compress -Depth 5
    $b = [ordered]@{ command = @($oc.command); env = $oc.environment } | ConvertTo-Json -Compress -Depth 5
    if ($a -ne $b) { "figma-bridge launch configs differ:"; ".mcp.json:     $a"; "opencode.json: $b"; exit 1 }
    "in sync: $a"

# UPSTREAM ONLY: check out the newest v* tag (detached), which drops this fork's commits; refuses if dirty
sync:
    git fetch --tags --force --prune upstream
    $t = git tag -l 'v*' --sort=-v:refname | Select-Object -First 1; git -c advice.detachedHead=false checkout --quiet $t; if ($LASTEXITCODE) { exit $LASTEXITCODE }; "on $t ($(git rev-parse --short HEAD))"
