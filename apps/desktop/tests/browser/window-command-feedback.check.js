// Actual built application titlebar, using only a synthetic Tauri bridge.
// No real OS window will be minimized, maximized, or closed.
async (page, { origin, platform = "Windows", locale = "zh-CN", native = true }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated fixture origin required");
  const reads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false }, "/plugins/runtime": { state: "unsupported" },
    "/plugins": [], "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
  };
  const errors = [], unexpected = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ platform, locale, native }) => {
    localStorage.setItem("cursor-byok.locale", locale);
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => platform });
    const fixture = window.titlebarFixture = { commands: [], failures: { minimize: true, toggle_maximize: true, close: true },
      max: false, unexpected: [] };
    if (!native) return;
    Object.defineProperty(window, "isTauri", { value: true, configurable: true });
    let id = 0;
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {
      metadata: { currentWindow: { label: "main" } }, transformCallback() { return ++id; },
      async invoke(command) {
        fixture.commands.push(command);
        if (command === "plugin:app|version") return "1.2.69-fixture";
        if (command === "plugin:event|listen") return ++id;
        if (command === "plugin:event|unlisten") return null;
        if (command === "check_portable_update" || command === "plugin:updater|check") return null;
        if (command === "plugin:window|is_maximized") return fixture.max;
        const action = command.replace("plugin:window|", "");
        if (Object.hasOwn(fixture.failures, action)) {
          if (fixture.failures[action]) {
            fixture.failures[action] = false;
            // Native IPC can reject with a raw string as well as Error.
            const reason = "Synthetic " + action + " denied";
            throw action === "minimize" ? reason : new Error(reason);
          }
          if (action === "toggle_maximize") fixture.max = !fixture.max;
          return null;
        }
        fixture.unexpected.push(command);
        throw Error("Unexpected native fixture call: " + command);
      },
    } });
  }, { platform, locale, native });
  await page.route("**/__byok-api__/api/**", route => {
    const request = route.request(), url = new URL(request.url());
    check(url.origin === origin, "Do not reach a real management endpoint");
    const path = url.pathname.slice("/__byok-api__/api".length);
    if (request.method() === "GET" && path === "/settings/theme.js")
      return route.fulfill({ contentType: "application/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    if (request.method() === "GET" && Object.hasOwn(reads, path)) return route.fulfill({ json: reads[path] });
    unexpected.push([request.method(), path]); return route.abort();
  });
  const labels = locale === "en-US"
    ? ["Minimize window", "Maximize window", "Close window", "Restore window"]
    : ["最小化窗口", "最大化窗口", "关闭窗口", "还原窗口"];
  await page.goto(origin + "/__byok-api__/#/calls");
  await page.getByRole("navigation").waitFor();
  const header = page.locator("header");
  if (!native) {
    for (const label of labels) check(await header.getByRole("button", { name: label, exact: true }).count() === 0,
      "Ordinary Web must not expose native window actions");
    check(errors.length === 0 && unexpected.length === 0, "Unexpected Web error");
    return { passed: true, platform, locale, native, nativeActionButtons: 0 };
  }
  const results = [];
  for (const [label, action] of [[labels[0], "minimize"], [labels[1], "toggle_maximize"], [labels[2], "close"]]) {
    const command = "plugin:window|" + action;
    const count = () => page.evaluate(command => window.titlebarFixture.commands.filter(item => item === command).length, command);
    const button = header.getByRole("button", { name: label, exact: true });
    await button.waitFor();
    check(await count() === 0, "No automatic window mutations");
    await button.press("Enter");
    await page.waitForFunction(command => window.titlebarFixture.commands.filter(item => item === command).length === 1, command);
    const reason = "Synthetic " + action + " denied";
    const status = page.getByRole("status").filter({ hasText: reason });
    // On the unpatched app a rejected action is an actual pageerror and no
    // visible status. Preserve the observation rather than stopping before the
    // other titlebar controls can be checked.
    let notice = true;
    try { await status.waitFor({ timeout: 800 }); } catch { notice = false; }
    const focused = await button.evaluate(e => e === document.activeElement);
    const stillSameLabel = await button.count() === 1;
    const errorCount = errors.length;
    await button.press("Enter");
    await page.waitForFunction(command => window.titlebarFixture.commands.filter(item => item === command).length === 2, command);
    if (action === "toggle_maximize") await header.getByRole("button", { name: labels[3], exact: true }).waitFor();
    await page.waitForTimeout(100);
    results.push({ action, notice, focused, stillSameLabel, errorCount, invocationCount: await count() });
  }
  const fixture = await page.evaluate(() => window.titlebarFixture);
  check(results.every(row => row.notice && row.focused && row.stillSameLabel && row.errorCount === 0 && row.invocationCount === 2) &&
    errors.length === 0 && unexpected.length === 0 && fixture.unexpected.length === 0 && fixture.max,
    "Window command failures not handled correctly: " + JSON.stringify({ platform, locale, results, errors, unexpected, fixture }));
  return { passed: true, platform, locale, native, results, errors, unexpected, fixture };
}
