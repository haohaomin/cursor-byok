// Run the actual app route with synthetic, read-only management responses.
async page => {
  const origin = new URL(page.url()).origin;
  const prefix = "/__byok-api__/api";
  const root = origin + "/__byok-api__/#/calls";
  const row = {
    alias: null, call_kind: "cursor_official", route: "cursor_official", call_id: "synthetic-calls-load-state",
    run_id: "fixture", conversation_id: "fixture", provider_call_index: 0, model_hash: null,
    provider_type: "fixture", provider_url: "", request_type: "fixture", request_url: "",
    model_id: "fixture", display_name: "Fixture retained call", reasoning_effort: null, fast: null,
    status: "success", finish_reason: null, created_at_ms: 0, ttfb_ms: null, ttft_ms: null, ttfr_ms: null, duration_ms: null,
    input_tokens: null, output_tokens: null, total_tokens: null, cache_read_tokens: null, cache_write_tokens: null,
    reasoning_tokens: null, message_count: 0, tool_count: 0, http_status: null, error_kind: null, error_message: null, detailed: false,
  };
  const safeReads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false }, "/plugins": [], "/plugins/runtime": { state: "unsupported" },
    "/channels": { channels: [], selection: { mode: "all" } },
  };
  let mode = "hold";
  const held = [], unexpected = [];
  const samples = [];
  await page.addInitScript(() => localStorage.setItem("cursor-byok.locale", "zh-CN"));
  const fail = route => route.fulfill({ status: 503, json: { message: "Synthetic call source failure" } });
  const serve = async route => {
    if (mode === "hold") { held.push(route); return; }
    if (mode === "fail") return fail(route);
    return route.fulfill({ json: mode === "row" ? [row] : [] });
  };
  await page.route("**/__byok-api__/api/**", async route => {
    const request = route.request(), url = new URL(request.url());
    const endpoint = url.pathname.slice(prefix.length);
    if (url.origin !== origin || request.method() !== "GET") { unexpected.push([request.method(), endpoint]); return route.abort(); }
    if (endpoint === "/settings/theme.js") return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    if (endpoint === "/llm-calls" && url.search === "?limit=200") return serve(route);
    if (!url.search && Object.hasOwn(safeReads, endpoint)) return route.fulfill({ json: safeReads[endpoint] });
    unexpected.push([request.method(), endpoint]);
    return route.abort();
  });
  const status = (text) => page.getByText(text, { exact: true });
  const measure = async phase => samples.push({
    phase, loading: await status("正在加载…").count() > 0,
    unavailable: await status("调用 · 来源不可用").count() > 0,
    empty: await status("暂无数据").isVisible(),
    row: await status(row.display_name).count() > 0,
  });
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function refresh(next) {
    mode = next;
    const response = page.waitForResponse(r => new URL(r.url()).pathname === prefix + "/llm-calls");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await response;
    await frame();
  }
  await page.goto(root, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "调用", exact: true }).waitFor();
  // Wait until the initial read is genuinely in flight.
  for (let i = 0; i < 100 && held.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 20));
  if (held.length === 0) throw new Error("Fixture did not observe a call-list request");
  await frame();
  await measure("pending initial read");
  mode = "fail";
  await Promise.all(held.splice(0).map(fail));
  await page.getByText("Synthetic call source failure", { exact: true }).waitFor();
  await frame();
  await measure("initial failure");
  await refresh("empty");
  await status("暂无数据").waitFor();
  await measure("confirmed empty");
  await page.getByRole("button", { name: "每页条数", exact: true }).click();
  await page.getByRole("option", { name: "50 条/页", exact: true }).click();
  await refresh("fail");
  await measure("empty snapshot refresh fails");
  await refresh("row");
  await status(row.display_name).waitFor();
  await measure("confirmed row");
  const pageSizeRetained = await page.getByRole("button", { name: "每页条数", exact: true }).textContent() === "50 条/页";
  await refresh("fail");
  await measure("failed refresh retains row");
  await refresh("empty");
  await status("暂无数据").waitFor();
  await measure("empty recovery");
  const expected = [
    [true, false, false, false],
    [false, true, false, false],
    [false, false, true, false],
    [false, true, false, false],
    [false, false, false, true],
    [false, true, false, true],
    [false, false, true, false],
  ];
  if (!pageSizeRetained || unexpected.length || samples.some((s, i) => JSON.stringify([s.loading, s.unavailable, s.empty, s.row]) !== JSON.stringify(expected[i]))) {
    throw new Error("Call read state mismatch: " + JSON.stringify({ samples, unexpected, pageSizeRetained }));
  }
  return { passed: true, samples, pageSizeRetained };
}
