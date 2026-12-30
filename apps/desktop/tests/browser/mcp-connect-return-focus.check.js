// Real keyboard on the synthetic MCP page. No copy, connection test or rotation:
// the only config response is a held GET with a data-free fixture marker.
async page => {
  const entry = new URL("/__byok-api__/tests/browser/mcp.html?locale=zh-CN#/mcp", page.url());
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.goto(entry.href);
  await page.getByRole("heading", { name: "MCP 网关", exact: true }).waitFor();
  await page.evaluate(() => {
    window.mcpFixture.settings.enabled = true;
    const original = window.fetch.bind(window);
    const probe = window.mcpFocusProbe = { pending: [], forbidden: [], settled: 0 };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        probe.forbidden.push(method);
        return Promise.resolve(Response.json({ message: "Read-only fixture" }, { status: 405 }));
      }
      if (url.pathname === "/__byok-api__/api/mcp/config") {
        return new Promise(resolve => probe.pending.push(() => {
          probe.settled++;
          resolve(Response.json({ fixtureOnly: "focus-control" }));
        }));
      }
      return original(input, init);
    };
  });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  const opener = page.getByRole("button", { name: "连接配置", exact: true });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(b => b.textContent === "连接配置" && !b.disabled));
  const original = await opener.elementHandle();
  assert(original, "Missing connection-config opener");
  const config = page.getByRole("dialog", { name: "连接 MCP 网关", exact: true });
  const review = page.getByRole("alertdialog", { name: "重置网关密钥？", exact: true });
  const inDialog = role => page.waitForFunction(role => !!document.activeElement?.closest(`[role="${role}"]`), role);
  const cases = [];

  for (const mode of ["escape", "close-button", "cancel-review"]) {
    await opener.focus();
    assert(await original.evaluate(el => document.activeElement === el), "Precondition: original opener must hold focus");
    await page.keyboard.press("Enter");
    const count = cases.length + 1;
    await page.waitForFunction(n => window.mcpFocusProbe.pending.length === n, count);
    await frames();
    assert(!await opener.isEnabled() && !await config.isVisible(), "Expected a disabled opener and pending config");
    await page.evaluate(n => window.mcpFocusProbe.pending[n - 1](), count);
    await config.waitFor();
    await inDialog("dialog");

    if (mode === "close-button") {
      await config.getByRole("button", { name: "关闭", exact: true }).focus();
      await page.keyboard.press("Enter");
    } else if (mode === "cancel-review") {
      await config.getByRole("button", { name: "重置网关密钥", exact: true }).focus();
      await page.keyboard.press("Enter");
      await config.waitFor({ state: "hidden" });
      await review.waitFor();
      await inDialog("alertdialog");
      await page.keyboard.press("Escape");
      await review.waitFor({ state: "hidden" });
    } else {
      await page.keyboard.press("Escape");
    }
    await config.waitFor({ state: "hidden" });
    await frames();
    const same = await opener.evaluate((el, original) => el === original && el.isConnected && !el.disabled && el.getClientRects().length > 0, original);
    assert(same, "Opener must still be the same visible, enabled element");
    cases.push({ mode, returned: await original.evaluate(el => document.activeElement === el), target: await page.evaluate(() => document.activeElement?.tagName) });
  }
  const end = await page.evaluate(() => ({
    forbidden: window.mcpFocusProbe.forbidden, settled: window.mcpFocusProbe.settled,
    writes: window.mcpFixture.writes.length, tests: window.mcpFixture.tests.length, rotations: window.mcpFixture.rotations,
  }));
  assert(!end.forbidden.length && end.settled === 3 && end.writes === 0 && end.tests === 0 && end.rotations === 0, "Read-only fixture audit failed");
  return { passed: cases.every(c => c.returned), cases, end };
}
