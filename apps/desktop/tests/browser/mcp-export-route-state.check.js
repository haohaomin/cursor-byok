// Synthetic connection config only. No real key, token, write or tool request.
async page => {
  const fixture = new URL("/__byok-api__/tests/browser/mcp.html#/mcp", page.url());
  await page.goto(fixture.href);
  const connect = page.getByRole("button", { name: "连接配置", exact: true });
  await page.getByRole("heading", { name: "MCP 网关", exact: true }).waitFor();
  await page.evaluate(() => {
    const prior = window.fetch.bind(window);
    window.mcpFixture.settings.enabled = true;
    const probe = window.mcpExportProbe = { requests: [], forbidden: [] };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? "GET";
      if (method !== "GET") { probe.forbidden.push(method + " " + url.pathname); throw new Error("Read-only fixture"); }
      if (url.pathname === "/__byok-api__/api/mcp/config") {
        return new Promise(resolve => {
          probe.requests.push(value => resolve(value === null || value === "active-error"
            ? Response.json({ message: value === null ? "Synthetic abandoned configuration error" : "Synthetic active configuration error" }, { status: 503 })
            : Response.json({ mcpServers: { fixture: { url: "https://fixture.invalid", headers: { Authorization: "placeholder-" + value } } } })));
        });
      }
      return prior(input, init);
    };
  });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent === "连接配置" && !button.disabled));

  const nav = page.getByRole("navigation", { name: "主菜单" });
  const calls = async () => {
    await nav.getByRole("link", { name: "调用详细", exact: true }).click();
    await page.getByRole("heading", { name: "调用", exact: true }).waitFor();
  };
  const mcp = async () => {
    await nav.getByRole("link", { name: "MCP 网关", exact: true }).click();
    await page.getByRole("heading", { name: "MCP 网关", exact: true }).waitFor();
  };
  const dialog = page.getByRole("dialog", { name: "连接 MCP 网关", exact: true });
  const data = page.getByRole("textbox", { name: "MCP 连接配置", exact: true });
  const rawData = page.locator('textarea[aria-label="MCP 连接配置"]');
  const close = async () => { if (await dialog.isVisible()) await dialog.getByRole("button", { name: "关闭", exact: true }).click(); };
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const requested = (count) => page.waitForFunction(n => window.mcpExportProbe.requests.length === n, count);
  const release = (n, value) => page.evaluate(({ n, value }) => window.mcpExportProbe.requests[n - 1](value), { n, value });
  const start = async n => { await connect.click(); await requested(n); };
  const observations = {};
  await start(1);
  await calls();
  await page.getByRole("heading", { name: "调用", exact: true }).waitFor();
  await release(1, "abandoned");
  await frame();
  await page.waitForTimeout(300);
  observations.abandonedDialog = await dialog.isVisible();
  observations.abandonedDom = await rawData.count();
  if (observations.abandonedDialog) {
    throw new Error("Abandoned config remained in dialog: " + JSON.stringify(observations));
  }
  await mcp();
  await connect.waitFor();
  await frame();
  await page.waitForTimeout(300);
  observations.abandonedAfterReturn = await rawData.count();
  if (observations.abandonedDialog || observations.abandonedDom || observations.abandonedAfterReturn) {
    throw new Error("Abandoned config remained in dialog: " + JSON.stringify(observations));
  }
  await start(2);
  await calls();
  await mcp();
  await connect.waitFor();
  observations.canRestartWhileOldPending = await connect.isEnabled();
  if (observations.canRestartWhileOldPending) {
    await start(3);
    await release(3, "fresh");
    await dialog.waitFor();
    await release(2, "older");
    await frame();
    const latest = await data.inputValue();
    observations.newestPreserved = latest.includes("placeholder-fresh") && !latest.includes("placeholder-older");
    // A browser Back action can navigate away even with a modal open.
    await page.goBack();
    await page.getByRole("heading", { name: "调用", exact: true }).waitFor();
    await frame();
    observations.openConfigDisposed = await rawData.count() === 0;
    await mcp();
    await connect.waitFor();
    observations.openConfigStillDisposed = await rawData.count() === 0;
  } else {
    await release(2, "older");
    await frame();
    observations.newestPreserved = false;
    await close();
  }
  const nextRequest = observations.canRestartWhileOldPending ? 4 : 3;
  await start(nextRequest);
  await calls();
  await release(nextRequest, null);
  await frame();
  await page.waitForTimeout(300);
  observations.abandonedError = await page.getByText("Error: Synthetic abandoned configuration error", { exact: true }).count() > 0;
  await mcp();
  await start(nextRequest + 1);
  await release(nextRequest + 1, "active-error");
  await page.getByText("Error: Synthetic active configuration error", { exact: true }).waitFor();
  observations.activeErrorReported = await connect.isEnabled() && await rawData.count() === 0;
  const state = await page.evaluate(() => ({ requests: window.mcpExportProbe.requests.length, forbidden: window.mcpExportProbe.forbidden }));
  if (state.forbidden.length || observations.abandonedDialog || observations.abandonedDom
    || !observations.canRestartWhileOldPending || !observations.newestPreserved || !observations.openConfigDisposed || !observations.openConfigStillDisposed || observations.abandonedError || !observations.activeErrorReported) {
    throw new Error("MCP connection config leaked across navigation: " + JSON.stringify({ observations, state }));
  }
  return { passed: true, observations, state };
}
