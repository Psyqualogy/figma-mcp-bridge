// Restarts the figma-bridge plugin: closes any running instance via the bridge,
// then launches it through Figma's Quick Actions UI (CDP).
// Figma must be running with --remote-debugging-port; see ./CLAUDE.md for setup.
// Usage: node relaunch.mjs [--port 9222] [--name "Figma MCP Bridge"]
// Requires Node 22+ (global fetch/WebSocket) and a running bridge leader. No dependencies, any OS.

const args = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(arg("--port", process.env.FIGMA_PORT ?? 9222));
const PLUGIN = arg("--name", "Figma MCP Bridge");
const BRIDGE_PORT = Number(process.env.FIGMA_BRIDGE_PORT ?? 1994);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rpc = async (body, timeout = 2000) => {
  const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  return res.json();
};

// Ask the bridge leader which files have a plugin attached. Counting ESTABLISHED
// sockets on the port is wrong: follower MCP servers (a second Claude Code or
// OpenCode session) hold keep-alive connections to it too.
const connectedFiles = async () => {
  try {
    const { data } = await rpc({ tool: "list_files" });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};
const pluginConnected = async () => (await connectedFiles()).length > 0;

// Restart, not just launch: close every running instance first. There is no
// close API from outside, so the plugin closes itself through run_script. The
// close is deferred so the run_script reply leaves before the UI (and its
// WebSocket) is torn down; closePlugin cancels nothing that matters after that.
const running = await connectedFiles();
const closing = [];
for (const { fileKey, fileName } of running) {
  try {
    const { error } = await rpc(
      {
        tool: "run_script",
        params: { code: "setTimeout(() => figma.closePlugin(), 300); return 'closing';" },
        fileKey,
      },
      5000
    );
    if (error) console.error(`could not close plugin in ${fileName}: ${error}`);
    else closing.push(fileName);
  } catch (err) {
    console.error(`could not close plugin in ${fileName}: ${err.message}`);
  }
}
if (closing.length > 0) {
  const closeStart = Date.now();
  while ((await pluginConnected()) && Date.now() - closeStart < 10000) await sleep(250);
  if (await pluginConnected()) {
    console.error("plugin did not close within 10s; launching anyway");
  } else {
    console.log(`closed plugin in ${closing.join(", ")}`);
  }
}

let targets;
try {
  targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
} catch {
  console.error(
    `cannot reach Figma on port ${PORT}; close it and start "Figma (bridge)" (see setup.mjs)`
  );
  process.exit(2);
}
const page = targets.find((t) => t.type === "page" && t.url.includes("figma.com/design"));
if (!page) {
  console.error("no design page open in Figma; open a design file and retry");
  process.exit(3);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  pending.get(m.id)?.(m.result ?? m.error);
  pending.delete(m.id);
});
await new Promise((r) => ws.addEventListener("open", r));

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
};

// Open Quick Actions. CDP keys do not reach browser-level accelerators, so click the menu.
const openQuickActions = `(() => {
  const menu = [...document.querySelectorAll('[role=menuitem]')].filter(e => e.getClientRects().length);
  const actions = menu.find(e => e.textContent.trim().startsWith('Actions'));
  if (actions) { actions.click(); return true; }
  const main = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Main menu');
  main?.click();
  return false;
})()`;
const clickActions = `(() => {
  const actions = [...document.querySelectorAll('[role=menuitem]')]
    .filter(e => e.getClientRects().length)
    .find(e => e.textContent.trim().startsWith('Actions'));
  actions?.click();
  return !!actions;
})()`;
const typeName = `(async () => {
  let input = document.querySelector('[data-testid=quick-actions-search-input]');
  for (let i = 0; i < 20 && !input; i++) {
    await new Promise(r => setTimeout(r, 100));
    input = document.querySelector('[data-testid=quick-actions-search-input]');
  }
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(PLUGIN)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`;
const clickPlugin = `(() => {
  const span = [...document.querySelectorAll('span')].find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(PLUGIN)});
  if (!span) return false;
  (span.closest('[data-testid*=plugins-menu-item]') || span.parentElement).click();
  return true;
})()`;

// Poll a page predicate instead of sleeping a guessed amount: menu transitions and
// async rendering take different times per machine and per Figma build.
const waitFor = async (expression, timeout = 2000, interval = 100) => {
  const deadline = Date.now() + timeout;
  do {
    if (await evaluate(expression)) return true;
    await sleep(interval);
  } while (Date.now() < deadline);
  return false;
};

const key = async (name, code, vk) => {
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", {
      type,
      key: name,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      text: type === "keyDown" ? (name === "Enter" ? "\r" : undefined) : undefined,
    });
};

// Close any open menu/dialog left by a previous attempt (Escape is a page-level key, so CDP reaches it).
const escape = () => key("Escape", "Escape", 27);
const enter = () => key("Enter", "Enter", 13);

// The search input only exists while Quick Actions is open, so it doubles as a
// "did the plugin actually run" signal.
const menuClosed = `!document.querySelector('[data-testid=quick-actions-search-input]')`;
const actionsEntry = `[...document.querySelectorAll('[role=menuitem]')]
  .filter(e => e.getClientRects().length)
  .some(e => e.textContent.trim().startsWith('Actions'))`;
const pluginRow = `[...document.querySelectorAll('span')]
  .some(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(PLUGIN)})`;

// The menu only opens on a visible, focused tab: bring it to front, then try up to 3 times.
let launched = false,
  lastError = "";
for (let attempt = 1; attempt <= 3 && !launched; attempt++) {
  await send("Page.bringToFront", {});
  await escape();
  await waitFor(menuClosed, 800);
  await evaluate(openQuickActions);
  if (!(await waitFor(actionsEntry, 2000))) {
    lastError = "quick actions entry not found";
    continue;
  }
  if (!(await evaluate(clickActions))) {
    lastError = "quick actions entry not found";
    continue;
  }
  if (!(await evaluate(typeName))) {
    lastError = "quick actions search input did not open";
    continue;
  }
  if (!(await waitFor(pluginRow, 3000))) {
    lastError = `plugin "${PLUGIN}" not found in quick actions results`;
    continue;
  }
  await evaluate(clickPlugin);
  if (await waitFor(menuClosed, 1200)) {
    launched = true;
    continue;
  }
  // Figma 126.9.x: a DOM .click() on the result only highlights it and the menu stays
  // open (seen on 126.9.16). Enter runs the highlighted result.
  await enter();
  if (await waitFor(menuClosed, 2000)) {
    launched = true;
    continue;
  }
  lastError = "quick actions did not run the plugin";
}
if (!launched) {
  console.error(lastError + " (after 3 attempts)");
  await escape();
  process.exit(4);
}

const start = Date.now();
while (Date.now() - start < 30000) {
  // require a stable connection: a stale or reloading socket can report connected for a moment
  if ((await pluginConnected()) && (await sleep(1500), await pluginConnected())) {
    console.log("plugin connected after", ((Date.now() - start) / 1000).toFixed(1) + "s");
    ws.close();
    process.exit(0);
  }
  await sleep(500);
}
console.error("plugin did not connect within 30s");
ws.close();
process.exit(1);
