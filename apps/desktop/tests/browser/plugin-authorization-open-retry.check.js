// Real production plugin UI with an entirely synthetic authorization session.
// Do not connect a provider, account, callback server or a native browser.
async (page, { origin, mode = "candidate", server = "desktop", device = false }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (a, b, label) => check(JSON.stringify(a) === JSON.stringify(b), label + ": " + JSON.stringify(a));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated fixture origin required");
  const root = "/__byok-api__/api";
  const initial = origin + "/__byok-api__/#/plugins";
  const target = "https://authorization-fixture.invalid/verify?source=synthetic";
  const begin = "/plugins/fixture.authorization/resources/account/add/fixture-method/begin";
  const bridge = "/desktop/open-external-url";
  const error = "Fixture authorization opener unavailable";
  const beginCalls = [], bridgeCalls = [], pollCalls = [], unexpected = [], pageErrors = [];
  let bridgeStatus = 503;
  let holdBridge = false, heldBridge = null, denyFirstSession = false;
  const native = server === "desktop";
  const plugin = {
    id: "fixture.authorization", name: "Fixture plugin", version: "0.0.1", author: null, icon: "data:image/svg+xml,%3Csvg/%3E",
    providers: [], resources: [{
      type: "account", displayName: { "zh-CN": "测试账号" },
      add: [{ id: "fixture-method", type: device ? "oauth2.0" : "oauth2.authorization-code", displayName: { "zh-CN": "合成授权" }, description: null }],
      import: null, canRefresh: false, canExport: false, canRemove: false, selection: null, actions: [], resources: [],
    }],
  };
  const safeReads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false },
    "/plugins/runtime": { state: "ready", version: "fixture" },
    "/plugins": [plugin],
    "/channels": { channels: [], selection: { mode: "all" } },
    "/llm-calls": [],
  };
  await page.addInitScript(({ native, device }) => {
    localStorage.setItem("cursor-byok.locale", "zh-CN");
    window.authorizationFixture = { nativeCalls: [], releaseClipboard: null };
    if (native) {
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Macintosh" });
      Object.defineProperty(window, "isTauri", { value: true, configurable: true });
      Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
        async invoke(command) {
          window.authorizationFixture.nativeCalls.push(command);
          if (command === "plugin:updater|check") return null;
          if (device && command === "plugin:clipboard-manager|write_text") {
            return new Promise(resolve => { window.authorizationFixture.releaseClipboard = resolve; });
          }
          throw new Error("Fixture blocked a native command");
        },
      }});
    }
  }, { native, device });
  page.on("pageerror", err => pageErrors.push(err.message));
  await page.route("**/__byok-api__/api/**", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Management requests must remain synthetic");
    const path = url.pathname.slice(root.length);
    if (path === "/settings/theme.js" && method === "GET") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    }
    if (path === begin && method === "POST") {
      const id = "fixture-session-" + (beginCalls.length + 1);
      beginCalls.push(id);
      return route.fulfill({ json: {
        sessionId: id, userCode: device ? "FIXTURE-CODE" : null, verificationUrl: target, verificationUrlComplete: null,
        expiresAtMs: Date.now() + 60000, pollIntervalMs: 1000,
      } });
    }
    if (path === bridge && method === "POST") {
      const status = bridgeStatus;
      bridgeCalls.push({ url: req.postDataJSON().url, status });
      if (holdBridge) {
        holdBridge = false;
        await new Promise(resolve => { heldBridge = resolve; });
      }
      return status === 204
        ? route.fulfill({ status: 204 })
        : route.fulfill({ status, json: { message: error } });
    }
    if (/^\/plugins\/oauth\/fixture-session-\d+\/poll$/.test(path) && method === "POST") {
      const id = path.split("/").at(-2);
      pollCalls.push(id);
      return route.fulfill({ json: denyFirstSession && id === "fixture-session-1"
        ? { status: "denied", message: "Fixture grant denied" }
        : { status: "pending", pollIntervalMs: 1000 } });
    }
    if (method === "GET" && Object.hasOwn(safeReads, path)) return route.fulfill({ json: safeReads[path] });
    unexpected.push([method, url.href]); return route.abort();
  });
  await page.goto(initial);
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const start = dialog.getByRole("button", { name: "开始登录", exact: true });
  const wait = dialog.getByRole("button", { name: "等待网页端确认授权中…", exact: true });
  const opener = dialog.getByRole("button", { name: "打开授权网页", exact: true });
  await start.click();
  if (device) {
    // The fixture holds the clipboard, rather than touching the system. The
    // user can still try the already available authorization URL.
    await page.waitForFunction(() => typeof window.authorizationFixture.releaseClipboard === "function");
    await opener.click();
  }
  await dialog.getByRole("alert").filter({ hasText: error }).waitFor();
  if (device) {
    await page.evaluate(() => window.authorizationFixture.releaseClipboard());
    await page.waitForTimeout(150);
  }
  same(bridgeCalls, [{ url: target, status: 503 }], "First bridge failure");
  same(beginCalls, ["fixture-session-1"], "First begin only");
  if (mode === "baseline" || !native) {
    same(await start.isEnabled(), true, "Old UI returned to Begin after opener failure");
    same(await opener.count(), 0, "Old UI lost the session's open-again control");
    bridgeStatus = 204;
    await start.click();
    await opener.waitFor();
    same(beginCalls, ["fixture-session-1", "fixture-session-2"], "Retry creates a new authorization session");
    same(bridgeCalls, [{ url: target, status: 503 }, { url: target, status: 204 }], "Original opener plus new session opener");
  } else {
    same(await wait.isDisabled(), true, "Keep the pending session rather than asking for another authorization");
    await opener.waitFor();
    await page.waitForTimeout(1200);
    check(pollCalls.includes("fixture-session-1"), "The original session keeps polling after the launch failure");
    // A second error also remains recoverable and must not surface as an
    // unhandled promise rejection.
    const failedRetry = page.waitForResponse(response => response.url() === origin + root + bridge);
    await opener.click();
    same((await failedRetry).status(), 503, "Failed retry response");
    await dialog.getByRole("alert").filter({ hasText: error }).waitFor();
    check(bridgeCalls.length === 2, "Retry bridge reached");
    bridgeStatus = 204;
    const successfulRetry = page.waitForResponse(response => response.url() === origin + root + bridge);
    await opener.click();
    same((await successfulRetry).status(), 204, "Successful retry response");
    await dialog.getByRole("alert").filter({ hasText: error }).waitFor({ state: "hidden" });
    same(bridgeCalls, [503, 503, 204].map(status => ({ url: target, status })), "Original same-session bridge plus retries");
    same(beginCalls, ["fixture-session-1"], "No new authorization session during open retry");
    check(pollCalls.every(id => id === "fixture-session-1"), "No different session polled");
    same(await wait.isDisabled(), true, "Authorization still pending");
    if (!device) {
      // The grant can end while the system browser request is outstanding.
      // A fresh explicit Begin is then legitimate; a late error from the
      // previous opener must not overwrite the new session.
      bridgeStatus = 503;
      holdBridge = true;
      await opener.click();
      for (let n = 0; !heldBridge && n < 100; n++) await page.waitForTimeout(20);
      check(heldBridge, "Fixture held the old opener");
      denyFirstSession = true;
      await dialog.getByRole("alert").filter({ hasText: "Fixture grant denied" }).waitFor();
      await start.waitFor();
      bridgeStatus = 204;
      const nextSuccess = page.waitForResponse(response => response.url() === origin + root + bridge && response.status() === 204);
      await start.click();
      await nextSuccess;
      await opener.waitFor();
      const lateError = page.waitForResponse(response => response.url() === origin + root + bridge && response.status() === 503);
      heldBridge();
      await lateError;
      await page.waitForTimeout(100);
      same(await dialog.getByRole("alert").filter({ hasText: error }).count(), 0, "Late opener error must not appear in the new session");
      same(await wait.isDisabled(), true, "Replacement grant remains pending");
      same(beginCalls, ["fixture-session-1", "fixture-session-2"], "New Begin only after the first grant ended");
      for (let n = 0; !pollCalls.includes("fixture-session-2") && n < 90; n++) await page.waitForTimeout(20);
      check(pollCalls.includes("fixture-session-2"), "The new session also polls normally");
    }
    same(pageErrors, [], "No unhandled error");
  }
  same(page.url(), initial, "Keep plugin page open");
  same(unexpected, [], "Unexpected fixture traffic");
  const boundary = await page.evaluate(() => window.authorizationFixture);
  check(boundary.nativeCalls.every(command => native && (command === "plugin:updater|check" || (device && command === "plugin:clipboard-manager|write_text"))), "No real native calls");
  if (device) same(boundary.nativeCalls.filter(command => command === "plugin:clipboard-manager|write_text").length, 1, "One synthetic clipboard attempt");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  return { passed: true, mode, native, device, lateErrorDiscarded: mode === "candidate" && native && !device, begins: beginCalls.length, bridgeRequests: bridgeCalls.length, polled: [...new Set(pollCalls)] };
}
