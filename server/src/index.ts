#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Node } from "./node.js";
import { Election } from "./election.js";
import { registerTools } from "./tools.js";
import { VERSION } from "./version.js";

// Overridable so a fork/test instance can run beside a stock 1994 bridge
// without joining its leader election. The plugin must be built with the
// matching VITE_FIGMA_BRIDGE_WS URL (which must also be listed in the
// plugin manifest's networkAccess.allowedDomains).
function resolvePort(): number {
  const raw = process.env.FIGMA_BRIDGE_PORT;
  if (raw === undefined) return 1994;
  const port = Number(raw.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    // An explicitly set but invalid value must not silently join the stock
    // bridge on 1994 — fail loudly instead.
    console.error(`Invalid FIGMA_BRIDGE_PORT "${raw}" — expected an integer between 1 and 65535`);
    process.exit(1);
  }
  return port;
}
const PORT = resolvePort();

// The leader endpoints have no authentication and serve the open Figma
// documents, so only processes on this machine may reach them. An all-interfaces
// address (0.0.0.0 or ::) is only for the plugin-on-another-host setup (VM,
// container) and must be opted into explicitly: a stray FIGMA_BRIDGE_HOST must
// not silently put the unauthenticated bridge on the LAN. Followers reach the
// leader through localhost, so any address localhost does not resolve to (a LAN
// IP, or another 127.x address) would leave them unable to find it.
const ALLOWED_HOSTS = ["127.0.0.1", "::1", "0.0.0.0", "::"];
const REMOTE_HOSTS = ["0.0.0.0", "::"];
function resolveHost(): string {
  const raw = process.env.FIGMA_BRIDGE_HOST;
  if (raw === undefined) return "127.0.0.1";
  const host = raw.trim();
  if (!ALLOWED_HOSTS.includes(host)) {
    console.error(
      `Invalid FIGMA_BRIDGE_HOST "${raw}" — expected one of ${ALLOWED_HOSTS.join(", ")}`
    );
    process.exit(1);
  }
  if (REMOTE_HOSTS.includes(host) && process.env.FIGMA_BRIDGE_ALLOW_REMOTE !== "1") {
    console.error(
      `FIGMA_BRIDGE_HOST="${host}" would expose the unauthenticated bridge to the network. ` +
        "Set FIGMA_BRIDGE_ALLOW_REMOTE=1 only when the plugin runs on another trusted host."
    );
    process.exit(1);
  }
  if (REMOTE_HOSTS.includes(host)) {
    console.error(`Remote bridge host ${host}: no authentication, trusted networks only`);
  }
  return host;
}
const HOST = resolveHost();

async function main(): Promise<void> {
  const node = new Node(PORT, HOST);
  const election = new Election(PORT, node);
  await election.start();

  let transport: StdioServerTransport | null = null;
  let shuttingDown = false;
  const shutdown = async (reason: string, code: number = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`Shutting down (${reason})...`);

    const force = setTimeout(() => {
      console.error("Shutdown timeout exceeded, forcing exit");
      process.exit(code);
    }, 5000);
    force.unref();

    election.stop();
    node.stop();
    if (transport) {
      try {
        await transport.close();
      } catch (err) {
        console.error("Transport close error:", err);
      }
    }
    process.exit(code);
  };

  process.stdin.on("end", () => void shutdown("stdin end"));
  process.stdin.on("close", () => void shutdown("stdin close"));

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGHUP", () => void shutdown("SIGHUP"));

  process.on("uncaughtException", async (err) => {
    console.error("Uncaught exception:", err);
    await shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
  });

  const server = new McpServer({
    name: "figma-bridge",
    version: VERSION,
  });

  registerTools(server, node, PORT);

  console.error(`Starting MCP server (role: ${node.roleName})`);

  transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
