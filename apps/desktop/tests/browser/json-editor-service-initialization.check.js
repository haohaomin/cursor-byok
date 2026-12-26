// Real production JSON editors with a synthetic model snapshot. No model
// discovery, provider, save, or native requests.
async (page, { origin, mode = "candidate" }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated fixture origin required");
  const apiRoot = "/__byok-api__/api";
  const model = {
    model_hash: "fixture-editor-services", sort_order: 0, display_name: "Synthetic editor fixture",
    group_name: null, type: "openai", base_url: "http://127.0.0.1:9", use_full_url: false,
    api_key: "unused-synthetic-value", tooltip_data: "", model_id: "fixture-model", reasoning_effort: null,
    openai_endpoint: "/v1/responses", openai_extra_params_enabled: false, openai_extra_params: { fixture_number: 7 },
    custom_headers_enabled: false, custom_headers: { "X-Fixture": "saved" }, strip_images: false,
    anthropic_extra_params_enabled: false, anthropic_extra_params: {}, context_window_tokens: null,
    max_completion_tokens: null, anthropic_max_tokens: null, anthropic_thinking_effort: null,
    thinking_budget_tokens: null, system_prompt_enabled: false, system_prompt: "", system_prompt_position: "after",
    created_at_ms: 1, updated_at_ms: 1,
  };
  const replies = {
    "/models": [model], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": {
      platform: "linux", ca: "ready", configured_models: 1, enabled_models: 1,
      integration: "enabled", settings_applied: true, proxy_url: null, ca_install_command: null,
    },
    "/plugins/runtime": { state: "unsupported" }, "/plugins": [],
    "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
  };
  const pageErrors = [], consoleServiceErrors = [], workers = [], unexpected = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && message.text().includes("UNKNOWN service")) consoleServiceErrors.push(message.text());
  });
  page.on("worker", worker => workers.push(worker.url()));
  await page.addInitScript(() => localStorage.setItem("cursor-byok.locale", "zh-CN"));
  await page.route("**/__byok-api__/api/**", route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Management requests must stay synthetic");
    const path = url.pathname.slice(apiRoot.length);
    if (method === "GET" && path === "/settings/theme.js") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    }
    if (method === "GET" && Object.hasOwn(replies, path)) return route.fulfill({ json: replies[path] });
    unexpected.push([method, req.url()]); return route.abort();
  });
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto(origin + "/__byok-api__/#/harness/cursor");
  const row = page.getByText("Synthetic editor fixture", { exact: true }).locator("xpath=..");
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
  const headers = dialog.getByRole("switch", { name: "自定义 Headers", exact: true });
  const extra = dialog.getByRole("switch", { name: "OpenAI 额外参数", exact: true });
  const headerField = headers.locator("xpath=../..");
  const extraField = extra.locator("xpath=../..");
  const headerEditor = headerField.locator(".monaco-editor");
  const extraEditor = extraField.locator(".monaco-editor");
  const headerLines = headerEditor.locator(".view-lines");
  const extraLines = extraEditor.locator(".view-lines");
  const replace = async (lines, text) => {
    await lines.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(text);
    await page.waitForFunction(text => [...document.querySelectorAll(".monaco-editor .view-lines")].some(node =>
      node.innerText.replace(/\u00a0/g, " ").replace(/\s/g, "").includes(text.replace(/\s/g, ""))), text);
  };
  await headers.press("Space");
  await headerLines.waitFor();
  await page.waitForTimeout(650);
  const firstErrorCount = pageErrors.length;
  // JSON diagnostics must work in the first real editor, not a plain textarea.
  await replace(headerLines, '{"X-Broken":}');
  const marker = headerEditor.locator(".squiggly-error").first();
  await marker.waitFor({ state: "attached", timeout: 12000 });
  await replace(headerLines, '{"X-Fixture":"changed"}');
  await marker.waitFor({ state: "detached", timeout: 12000 });
  await headerField.getByRole("button", { name: "格式化", exact: true }).click();
  const changedHeader = await headerLines.innerText();
  check(JSON.parse(changedHeader.replace(/\u00a0/g, " "))["X-Fixture"] === "changed", "Formatting should keep the JSON value");

  // The JSON language worker has now activated. Opening a second editor is
  // where the missing-service errors used to surface.
  await extra.press("Space");
  await extraLines.waitFor();
  await page.waitForTimeout(650);
  const twoEditorErrors = pageErrors.length;
  check(await headerEditor.count() === 1 && await extraEditor.count() === 1, "Both real editors remain mounted");
  await replace(extraLines, '{"number":9}');
  await extraField.getByRole("button", { name: "格式化", exact: true }).click();
  check(JSON.parse((await extraLines.innerText()).replace(/\u00a0/g, " ")).number === 9, "Second editor remains functional");

  await headers.press("Space");
  await headerLines.waitFor({ state: "hidden" });
  await headers.press("Space");
  await headerLines.waitFor();
  await page.waitForTimeout(650);
  check(JSON.parse((await headerLines.innerText()).replace(/\u00a0/g, " "))["X-Fixture"] === "changed", "Reopening keeps the unsaved JSON draft");
  check(await extraEditor.count() === 1, "Second editor remains mounted when re-opening the first");
  const serviceErrors = pageErrors.filter(message => message.includes("UNKNOWN service"));
  if (mode === "baseline") {
    check(serviceErrors.length >= 1 && twoEditorErrors > firstErrorCount, "Old late singleton registration must be observable after opening the next editor");
  } else {
    check(pageErrors.length === 0 && consoleServiceErrors.length === 0, "No editor initialization exceptions after opening/reopening: " + JSON.stringify({ pageErrors, consoleServiceErrors }));
  }
  check(workers.some(url => /json\.worker/i.test(url)), "Actual JSON worker must have started: " + JSON.stringify(workers));
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  check(unexpected.length === 0, "No management mutations or provider requests");
  return { passed: true, mode, firstErrorCount, twoEditorErrors, totalErrors: pageErrors.length,
    serviceErrors: serviceErrors.map(e => e.split("\n")[0]), jsonDiagnostics: true, formattedBoth: true,
    draftPreserved: true, workers, unexpected };
}
