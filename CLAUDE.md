# figma-mcp-bridge -- plugin and server development

> This repo is the source of the local `figma-bridge` MCP. It is code only.
> The user's Figma design jobs live in `./workspace` (git-excluded, own
> `CLAUDE.md`);

## Layout

- Server (tool schemas, descriptions, param plumbing): `server/src/schema.ts`, `server/src/tools.ts`.
- Plugin (runs inside Figma, single `handleRequest`): `plugin/src/main/code.ts`; node serialization: `plugin/src/main/serializer.ts`.
- Build with `just` (server + plugin); verify with `just check`. There are no tests. Never run `just sync`: it checks out the upstream tag.

## Figma Plugin API docs

- Before writing plugin code against an unfamiliar or version-sensitive API, run `just docs "query"`.
- Authoritative for sync vs async under dynamic-page, event timing and deprecations; prefer it over memory whenever the claim is checkable.
- Server-side-only changes do not need this.

## After a change

- Plugin rebuild: always through `just` (`just build-plugin`, `just build`, `just check`), which restarts the plugin afterwards; a bare `bun run build` leaves it dead. No `/mcp` reconnect needed.
- On any `No plugin connected` (after a rebuild or otherwise), run `just relaunch` (a full restart) right away and retry the call; do not wait or sleep. `just connected` shows what is attached.
- Server rebuild (anything under `server/`, including tool descriptions): ask the user to run `/mcp` and reconnect `figma-bridge`. Claude Code itself does not restart. ToolSearch may still show the old schema; the new params work anyway.
- Verify with the smallest live call, then commit (Conventional Commits).
- Claude Code and OpenCode launch the same server; after changing its launch command, update both and run `just mcp-check`.

## Style

- Keep patches small and additive; `run_script` and the read result shapes are contracts that `workspace/run_script/*.js` depends on, so extend rather than rename.
- Errors surfaced by `run_script` are rewritten to script-relative `line:col` (a 2-line AsyncFunction offset is subtracted); keep that working when touching the error path.
