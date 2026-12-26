// Against local production assets, with only synthetic responses/downloads.
// No real plugin accounts, provider APIs, or native external browser launches.
async (page, { origin, mode = "candidate", server = "web" }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (actual, expected, label) =>
    check(JSON.stringify(actual) === JSON.stringify(expected), label + ": " + JSON.stringify(actual));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Use an isolated loopback fixture");
  const apiRoot = "/__byok-api__/api";
  const initial = origin + "/__byok-api__/#/plugins";
  const pluginId = "fixture.export";
  const resourceType = "fixture-account";
  const path = "/plugins/" + pluginId + "/resources/" + resourceType + "/export";
  const filename = pluginId + "-" + resourceType + ".json";
  const ports = { proxy_port: 32000, service_port: 32001 };
  const body = '{\n  "accounts": [{"id":"synthetic-only","marker":"雪","integer":9007199254740993}]\n}\n';
  const native = server === "desktop";
  const exported = [], bridges = [], unexpected = [], downloads = [], pageErrors = [];
  const fixtureError = "Fixture export temporarily unavailable";
  let status = mode === "baseline" ? 404 : 503;
  const account = {
    id: "placeholder", displayName: "Synthetic placeholder", enabled: true, description: null,
    state: { status: "ready" }, metrics: [], automations: {}, createdAtMs: 0,
  };
  const plugin = {
    id: pluginId, name: "Fixture plugin", version: "0.0", author: null, icon: "data:image/svg+xml,%3Csvg/%3E",
    providers: [], resources: [{
      type: resourceType, displayName: { "zh-CN": "测试账号" }, add: [], import: null,
      canRefresh: false, canExport: true, canRemove: false, selection: null, actions: [], resources: [account],
    }],
  };
  const otherPlugins = [
    { ...plugin, id: "fixture.disabled", name: "Export disabled",
      resources: [{ ...plugin.resources[0], canExport: false }] },
    { ...plugin, id: "fixture.empty", name: "No accounts",
      resources: [{ ...plugin.resources[0], resources: [] }] },
  ];
  const safeReads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": ports,
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false },
    "/plugins/runtime": { state: "ready", version: "fixture" },
    "/plugins": [plugin, ...otherPlugins],
    "/channels": { channels: [], selection: { mode: "all" } },
    "/llm-calls": [],
  };
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("download", download => downloads.push(download));
  await page.addInitScript(native => {
    localStorage.setItem("cursor-byok.locale", "zh-CN");
    window.exportFixtureBoundary = { nativeCalls: [], openCalls: [] };
    window.open = (...args) => { window.exportFixtureBoundary.openCalls.push(args); return null; };
    if (native) {
      // Native macOS title-bar mode avoids invoking real window controls.
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Macintosh" });
      Object.defineProperty(window, "isTauri", { value: true, configurable: true });
      Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
        async invoke(command) {
          window.exportFixtureBoundary.nativeCalls.push(command);
          if (command === "plugin:updater|check") return null;
          throw new Error("Fixture blocked a native command");
        },
      }});
    }
  }, native);
  await page.route("**/__byok-api__/api/**", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Synthetic management traffic must remain same-origin");
    const endpoint = url.pathname.slice(apiRoot.length);
    if (endpoint === "/settings/theme.js" && method === "GET") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    }
    if (endpoint === path && method === "GET") {
      exported.push({ method, url: req.url(), status });
      return status === 200
        ? route.fulfill({ status, headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="' + filename + '"' }, body })
        : route.fulfill({ status, json: { message: fixtureError } });
    }
    if (endpoint === "/desktop/open-external-url" && method === "POST") {
      bridges.push({ method, payload: req.postDataJSON(), status });
      return status === 204
        ? route.fulfill({ status })
        : route.fulfill({ status, json: { message: fixtureError } });
    }
    if (method === "GET" && Object.hasOwn(safeReads, endpoint)) return route.fulfill({ json: safeReads[endpoint] });
    unexpected.push([method, req.url()]); return route.abort();
  });
  await page.goto(initial);
  const menus = page.getByRole("button", { name: "更多", exact: true });
  await menus.nth(2).waitFor();
  // No export action for a disabled resource or empty group.
  for (const i of [1, 2]) {
    await menus.nth(i).click();
    same(await page.getByRole("menuitem", { name: "批量导出", exact: true }).count(), 0, "Export should remain absent from non-exportable cards");
    await menus.nth(i).click();
  }
  const chooseExport = async (keyboard = false) => {
    if (keyboard) {
      await menus.first().focus();
      await page.keyboard.press("ArrowDown");
    } else await menus.first().click();
    const action = page.getByRole("menuitem", { name: "批量导出", exact: true });
    await action.waitFor();
    if (keyboard) {
      same(await action.evaluate(el => el === document.activeElement), true, "Keyboard should reach the real menu item");
      await page.keyboard.press("Enter");
    } else await action.click();
  };
  const bridgeUrl = origin + apiRoot + "/desktop/open-external-url";
  const exportUrl = origin + apiRoot + path;
  const endpoint = native || mode === "baseline" ? bridgeUrl : exportUrl;
  const firstResponse = page.waitForResponse(response => response.url() === endpoint);
  await chooseExport();
  same((await firstResponse).status(), status, "First simulated failure");
  if (mode === "baseline") {
    await page.waitForTimeout(200);
    same(bridges, [{ method: "POST", payload: { url: "http://127.0.0.1:" + ports.service_port + apiRoot + path }, status: 404 }], "Old Web path was a native bridge request");
    same(exported, [], "Old Web path did not request the existing attachment");
    same(downloads.length, 0, "Old Web path did not save a file");
    same(page.url(), initial, "Old console URL");
    same(unexpected, [], "Unexpected fixture traffic");
    return { passed: true, bridgePosts: bridges.length, attachmentReads: 0, downloads: 0, pageErrors };
  }
  await page.getByRole("status").filter({ hasText: fixtureError }).waitFor();
  same(downloads.length, 0, "Failure must not save an error response as a backup");

  status = native ? 204 : 200;
  const secondResponse = page.waitForResponse(response => response.url() === endpoint);
  const nextDownload = native ? null : page.waitForEvent("download");
  await chooseExport(true);
  same((await secondResponse).status(), status, "Successful retry");
  if (nextDownload) {
    const download = await nextDownload;
    same(download.suggestedFilename(), filename, "Preserve the JSON attachment filename");
    const stream = await download.createReadStream();
    check(stream, "Browser should produce a real downloadable file");
    let bytes = "";
    stream.setEncoding("utf8");
    for await (const chunk of stream) bytes += chunk;
    same(bytes, body, "Preserve exact attachment bytes, not a JSON re-serialization");
    same(await download.failure(), null, "Browser download success");
  }
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await frames();
  same(page.url(), initial, "Export must retain the current console");
  if (native) {
    same(exported, [], "Preserve native system browser flow");
    same(bridges, [503, 204].map(status => ({
      method: "POST", payload: { url: "http://127.0.0.1:" + ports.service_port + apiRoot + path }, status,
    })), "Exact native bridge URL and retry");
    same(downloads.length, 0, "Desktop fixture does not download inside the WebView");
  } else {
    same(bridges, [], "Web must never invoke a desktop-only route");
    same(exported, [503, 200].map(status => ({ method: "GET", url: exportUrl, status })), "Current-origin exact attachment GET and retry");
    same(downloads.length, 1, "Exactly one successful file");
  }
  same(unexpected, [], "Unexpected fixture traffic");
  same(pageErrors, [], "No unhandled errors");
  const boundary = await page.evaluate(() => window.exportFixtureBoundary);
  same(boundary.openCalls, [], "No arbitrary popups");
  check(boundary.nativeCalls.every(command => native && command === "plugin:updater|check"), "Unexpected native call");
  return { passed: true, native, bridgePosts: bridges.length, attachmentReads: exported.length, downloads: downloads.length, retry: true };
}
