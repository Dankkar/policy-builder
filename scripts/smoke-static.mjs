import { spawn } from "node:child_process";
import assert from "node:assert/strict";

// Exercise the built site, not the development server. The caller serves dist/client.
const origin = "http://127.0.0.1:4173";
const chrome = spawn("google-chrome", ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--remote-debugging-port=9223", "--user-data-dir=/tmp/policy-builder-chrome", `${origin}/?lang=en&mode=expert`], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let pages;
  for (let i = 0; i < 60; i++) {
    try { pages = await (await fetch("http://127.0.0.1:9223/json")).json(); if (pages.length) break; } catch { /* browser is starting */ }
    await sleep(250);
  }
  const page = pages?.find((p) => p.type === "page");
  assert.ok(page?.webSocketDebuggerUrl, "Chromium did not start");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  let id = 0;
  const pending = new Map();
  const external = [];
  const requests = [];
  const MARKER = "smoke-exfil-marker-3f9a1c";
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Network.requestWillBeSent") {
      const url = message.params.request.url;
      if (!/^https?:/.test(url)) return;
      requests.push({ url, postData: message.params.request.postData ?? "" });
      if (!url.startsWith(`${origin}/`)) external.push(url);
    }
    if (!message.id) return;
    const task = pending.get(message.id); pending.delete(message.id);
    if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); ws.send(JSON.stringify({ id: next, method, params })); });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const reloadAndWait = async () => {
    await evaluate("window.__smokePreReload = true");
    await call("Page.reload", { ignoreCache: true });
    let reloaded = false;
    for (let i = 0; i < 60; i++) {
      try {
        reloaded = await evaluate('!window.__smokePreReload && !!document.querySelector("[data-testid=score-value]") && !!document.querySelector(".cm-content") && !!document.querySelector("main")');
      } catch { /* reloading */ }
      if (reloaded) break;
      await sleep(500);
    }
    assert.ok(reloaded, "Simulator and editor did not render after reload");
  };
  await call("Runtime.enable");
  await call("Network.enable");
  await call("Page.enable");
  await call("Page.reload", { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { ready = await evaluate('!!document.querySelector("[data-testid=score-value]") && !!document.querySelector(".cm-content")'); } catch { /* reload has not completed */ }
    if (ready) break;
    await sleep(500);
  }
  assert.ok(ready, "Simulator and editor did not render");
  if (await evaluate('!!document.querySelector("canvas")')) {
    let fitted = false;
    for (let i = 0; i < 20; i++) {
      fitted = await evaluate('!!document.querySelector("[data-scene-fitted]")');
      if (fitted) break;
      await sleep(250);
    }
    assert.ok(fitted, "Initial 3D cluster scene did not auto-fit to overview");
  }
  assert.ok(await evaluate(`!!document.querySelector('[aria-label="Search resources"]')`), "English expert view did not render");
  await evaluate('document.querySelector(".cm-content").focus()');
  await call("Input.insertText", { text: `# ${MARKER}\n# static-smoke-test\n` });
  await sleep(200);
  assert.ok(await evaluate('document.querySelector(".cm-content").innerText.includes("static-smoke-test")'), "Editor did not accept input");
  await evaluate('document.querySelector("[aria-label=\\"Collapse editor\\"]").click()');
  assert.ok(await evaluate('!!document.querySelector("[aria-label=\\"Open editor\\"]")'), "Editor did not collapse");
  await evaluate('document.querySelector("[aria-label=\\"Open editor\\"]").click()');
  assert.ok(await evaluate('document.querySelector(".cm-content").innerText.includes("static-smoke-test")'), "Draft was lost when editor reopened");
  // Run the simulation with the marker in the draft, then exercise the 3D view.
  await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save & run').click()`);
  await sleep(500);
  assert.ok(await evaluate(`document.querySelector('[data-testid="save-state"]').textContent.trim() === 'Applied'`), "Save & run did not apply the draft");
  assert.ok(await evaluate('!!document.querySelector("[data-testid=score-value]")'), "Simulation did not render after Save & run");
  await evaluate(`document.querySelector('canvas')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await sleep(300);
  // Search and filters must update both the list and the visible match count.
  await evaluate(`(() => { const input = document.querySelector('[aria-label="Search resources"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; setter.call(input, "net-debug"); input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await sleep(300);
  assert.ok(await evaluate(`document.querySelector('[data-testid="resource-list"]').innerText.includes("net-debug")`), "Search did not find the matching resource");
  assert.ok(!(await evaluate(`document.querySelector('[data-testid="resource-list"]').innerText.includes("legacy-agent")`)), "Search did not filter other resources");
  await evaluate(`document.querySelector('[data-testid="resource-list"] button').click()`);
  await sleep(300);
  assert.ok(await evaluate(`Array.from(document.querySelectorAll('button')).some((b) => b.getAttribute('aria-pressed') === 'true' && b.textContent.trim() === 'Resources')`), "Selecting resource did not open Resources tab");
  assert.ok(await evaluate(`document.querySelector('.cm-content').innerText.includes('net-debug')`), "Selected resource was not available in the editor");
  await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Clear').click()`);
  await sleep(300);
  assert.ok(await evaluate(`document.querySelector('[data-testid="resource-list"]').innerText.includes("legacy-agent")`), "Clear did not restore resources");
  await evaluate(`(() => { const select = document.querySelector('[aria-label="Filter outcome"]'); select.value = 'flagged'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(300);
  assert.ok(await evaluate(`document.querySelector('[data-testid="resource-list"]').innerText.includes('net-debug')`), "Flagged filter lost a blocked resource");
  assert.ok(!(await evaluate(`document.querySelector('[data-testid="resource-list"]').innerText.includes('legacy-agent') === false`)), "Flagged filter did not include the second blocked resource");
  await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Tiếng Việt').click()`);
  await sleep(300);
  assert.ok(await evaluate(`!!document.querySelector('[aria-label="Tìm tài nguyên"]')`), "Language switch did not update search label");
  await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'English').click()`);
  await sleep(300);
  // Invalid YAML must surface an actionable error with a line, not a silent pass.
  await evaluate('document.querySelector(".cm-content").focus()');
  await call("Input.insertText", { text: "\nkind: [" });
  await sleep(200);
  await evaluate(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save & run').click()`);
  await sleep(500);
  assert.ok(await evaluate(`!!document.querySelector('[role=alert]')`), "Invalid YAML did not show an error alert");
  assert.ok(await evaluate(`document.querySelector('[role=alert]').innerText.includes('line')`), "Error alert did not identify a line");
  await reloadAndWait();
  // Empty result state must be explicit.
  await evaluate(`(() => { const input = document.querySelector('[aria-label="Search resources"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; setter.call(input, "zzz-no-match"); input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await sleep(300);
  assert.ok(await evaluate(`document.body.innerText.includes('No resources match')`), "Empty filter state was not shown");
  await evaluate(`(() => { const input = document.querySelector('[aria-label="Search resources"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; setter.call(input, ""); input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  // List rows must be keyboard-operable buttons.
  assert.ok(await evaluate(`document.querySelectorAll('[data-testid="resource-list"] button').length > 0`), "Resource rows are not keyboard-focusable buttons");
  // Narrow viewport: layout must stack and stay usable.
  await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await reloadAndWait();
  assert.ok(await evaluate(`getComputedStyle(document.querySelector('main')).gridTemplateColumns.split(' ').filter(Boolean).length === 1`), "Layout did not stack to one column on a narrow viewport");
  assert.ok(await evaluate(`!!document.querySelector('[aria-label="Search resources"]')`), "Search was not usable on a narrow viewport");
  await call("Emulation.clearDeviceMetricsOverride");
  await sleep(500);
  assert.deepEqual(external, [], `Unexpected external requests: ${external.join(", ")}`);
  const leaks = requests.filter((r) => r.url.includes(MARKER) || r.postData.includes(MARKER));
  assert.deepEqual(leaks, [], `Workspace marker was transmitted in requests: ${leaks.map((r) => r.url).join(", ")}`);
  console.log("Static app rendered, accepted YAML input, ran the simulation, preserved the draft, reported invalid YAML with a line, showed empty and narrow-viewport states, and no request to any origin carried workspace data during this smoke test.");
  ws.close();
} finally {
  chrome.kill("SIGTERM");
}
