// Run against isolated production assets. Everything under the management API
// is fulfilled here: no real history, request bodies, accounts, or native opens.
async (page, { origin, label, server = "web", bridgeStatus = 404, detailStatuses = [200], backwards = false, oldWeb = false, direct = false }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (actual, expected, label) =>
    check(JSON.stringify(actual) === JSON.stringify(expected), label + ": " + JSON.stringify(actual));
  const apiRoot = "/__byok-api__/api";
  const ids = ["synthetic-browser-detail", "synthetic detail + #雪"];
  const id = label.includes("encoded") ? ids[1] : ids[0];
  const encoded = encodeURIComponent(id);
  const expectedPath = "/__byok-api__/";
  const base = origin + expectedPath + "?fixture=" + encodeURIComponent(label);
  const initial = base + "#/calls";
  const target = base + "#/calls/" + encoded;
  const rowName = "Fixture placeholder call";
  const detailsName = "Fixture placeholder details";
  const call = {
    alias: null, call_kind: "cursor_official", route: "cursor_official", call_id: id,
    run_id: "fixture-run", conversation_id: "fixture-conversation", provider_call_index: 0, model_hash: null,
    provider_type: "fixture", provider_url: "", request_type: "fixture", request_url: "",
    model_id: "fixture", display_name: rowName, reasoning_effort: null, fast: null,
    status: "success", finish_reason: null, created_at_ms: 0, ttfb_ms: null, ttft_ms: null, ttfr_ms: null, duration_ms: null,
    input_tokens: null, output_tokens: null, total_tokens: null, cache_read_tokens: null, cache_write_tokens: null,
    reasoning_tokens: null, message_count: 0, tool_count: 0, http_status: null, error_kind: null, error_message: null, detailed: false,
  };
  const detailErrors = { 503: "Fixture detail temporarily unavailable", 404: "Fixture detail not found" };
  const bridgeError = "Fixture desktop bridge status " + bridgeStatus;
  const replyPlan = [...detailStatuses];
  const detail = [], posts = [], unexpected = [];
  let listReads = 0;
  const overview = { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" };
  const safeReads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": overview, "/settings/observability": { detailed: false },
    "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false },
    "/plugins": [], "/plugins/runtime": { state: "unsupported" },
    "/channels": { channels: [], selection: { mode: "all" } },
  };
  await page.addInitScript(({ native }) => {
    localStorage.setItem("cursor-byok.locale", "zh-CN");
    const events = window.syntheticCallDetailsBoundary = { nativeReads: [], unexpected: [], externalOpen: 0 };
    window.open = () => { events.externalOpen++; return null; };
    if (native) {
      Object.defineProperty(window, "isTauri", { value: true, configurable: true });
      Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
        async invoke(command) {
          if (command === "plugin:updater|check") { events.nativeReads.push(command); return null; }
          events.unexpected.push(command);
          throw new Error("Fixture blocked a native command");
        },
      }});
    }
  }, { native: server === "desktop" });

  await page.route("**/__byok-api__/api/**", route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Fixture only serves the current origin");
    const path = url.pathname.slice(apiRoot.length);
    if (path === "/settings/theme.js" && method === "GET") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    }
    if (path === "/llm-calls" && method === "GET" && url.search === "?limit=200") {
      listReads++;
      return route.fulfill({ json: [call] });
    }
    if (path === "/llm-calls/" + encoded && !url.search && method === "GET") {
      const status = replyPlan.shift();
      if (![200, 404, 503].includes(status)) { unexpected.push([method, path]); return route.abort(); }
      detail.push({ method, path: url.pathname, status });
      return route.fulfill({ status, json: status === 200
        ? { call: { ...call, display_name: detailsName }, request: null, response_chunks: [], cursor_trace: null }
        : { message: detailErrors[status] } });
    }
    if (path === "/desktop/open-external-url" && !url.search && method === "POST") {
      const payload = req.postDataJSON();
      posts.push({ method, path: url.pathname, payload, status: bridgeStatus });
      return bridgeStatus === 204
        ? route.fulfill({ status: 204 })
        : route.fulfill({ status: bridgeStatus, json: { message: bridgeError } });
    }
    if (method === "GET" && !url.search && Object.hasOwn(safeReads, path)) return route.fulfill({ json: safeReads[path] });
    unexpected.push([method, path]); return route.abort();
  });

  await page.goto(initial, { waitUntil: "domcontentloaded" });
  const listing = page.getByRole("row").filter({ hasText: rowName });
  const eye = listing.getByRole("button", { name: "查看详情: " + rowName + " (" + id + ")", exact: true });
  await eye.waitFor();
  const snapshot = () => page.evaluate(() => ({
    ...window.syntheticCallDetailsBoundary, fakePackaged: "__TAURI_INTERNALS__" in window, documents: history.length,
  }));
  const before = await snapshot();
  check(before.fakePackaged === (server === "desktop"), "Fixture incorrectly entered a packaged branch");
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  check(listReads > 0 && detail.length === 0 && posts.length === 0, "The placeholder list read should not prefetch or post");
  if (server === "desktop" || oldWeb) {
    const response = page.waitForResponse(r => r.url() === origin + apiRoot + "/desktop/open-external-url");
    await eye.click();
    check((await response).status() === bridgeStatus, "Unexpected simulated bridge response");
    if (bridgeStatus !== 204) await page.getByRole("status").filter({ hasText: bridgeError }).waitFor();
    await frames();
    same(posts, [{ method: "POST", path: apiRoot + "/desktop/open-external-url", payload: { url: target }, status: bridgeStatus }], "exact bridge intent");
    same(page.url(), initial, "the bridge may not change this browsing context");
    same(detail, [], "a bridge response must not load a detail in the list");
    check(await eye.isVisible(), "Calls list should remain");
    if (direct) {
      await page.evaluate(hash => { location.hash = hash; }, new URL(target).hash);
      await page.getByRole("heading", { name: detailsName, exact: true }).waitFor();
      same(page.url(), target, "the original router already supports the detail path");
      same(detail, [{ method: "GET", path: apiRoot + "/llm-calls/" + encoded, status: 200 }], "direct path control");
    }
  } else {
    await eye.click();
    await page.waitForURL(target);
    const heading = page.getByRole("heading", { name: detailsName, exact: true });
    for (const [i, status] of detailStatuses.entries()) {
      if (status === 200) await heading.waitFor();
      else await page.getByRole("alert").filter({ hasText: detailErrors[status] }).waitFor();
      same(detail.slice(0, i + 1), detailStatuses.slice(0, i + 1)
        .map(v => ({ method: "GET", path: apiRoot + "/llm-calls/" + encoded, status: v })), "method/id/count");
      if (status === 404) check(await page.getByRole("button", { name: "重试", exact: true }).count() === 0, "Not found must retain its existing no-retry behavior");
      if (i + 1 < detailStatuses.length) {
        check(status === 503 && detail.length === i + 1, "No background retry should precede an explicit retry");
        await page.getByRole("button", { name: "重试", exact: true }).click();
      }
    }
    await frames();
    same(posts, [], "standalone details must not post to the desktop bridge");
    same(detail.length, detailStatuses.length, "one call-detail GET per explicit action");
    same(page.url(), target, "same path/query/origin and exactly encoded detail hash");
    check((await snapshot()).documents === before.documents + 1, "The in-page navigation should leave one browser history entry");
    if (backwards) {
      await page.goBack();
      await page.waitForURL(initial);
      await eye.waitFor();
      same(detail.length, detailStatuses.length, "Back should not read the detail again");
    }
  }
  const after = await snapshot();
  same(after.externalOpen, 0, "no new window");
  check(page.context().pages().length === 1, "no popup context");
  same(after.unexpected, [], "no other native commands");
  same(unexpected, [], "no other management endpoints or methods");
  if (server !== "desktop") same(after.nativeReads, [], "standalone Web never invokes native");
  return { passed: true, label, listReads, detail, posts, nativeFlag: after.fakePackaged, nativeCommands: after.nativeReads,
    rawRequestedId: id, originPreserved: true, actualOpen: false, payloadBodies: 0, backToList: backwards };
}
