// Run in a locally built product demo. All call IDs below are synthetic.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product-demo/demo/index.html first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.goto(url.href);
  await page.getByRole("button", { name: "刷新", exact: true }).waitFor();
  await page.evaluate(async () => {
    const original = window.fetch;
    const base = await (await original("/__byok-api__/api/llm-calls/mock-call-001")).json();
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const id = path.match(/^\/__byok-api__\/api\/llm-calls\/(qa-tab-[a-z]+)$/)?.[1];
      if (!id) return original(input, init);
      const official = !["qa-tab-empty", "qa-tab-full"].includes(id);
      const payload = id === "qa-tab-full" || id === "qa-tab-attached";
      return Promise.resolve(Response.json({ ...base,
        call: { ...base.call, call_id: id, display_name: id, detailed: official || payload,
          call_kind: official ? "cursor_official" : "provider_llm", route: official ? "cursor_official" : "local_byok" },
        request: payload || id === "qa-tab-request" ? base.request : null,
        response_chunks: payload || id === "qa-tab-response" ? base.response_chunks : [],
        cursor_trace: official ? { trace: { request_id: id, route: "cursor_official", status: "completed" }, artifacts: [] } : null,
      }));
    };
  });
  const tab = name => page.getByRole("tab", { name, exact: true });
  const warnings = {}, results = {};
  for (const kind of ["official", "empty", "full", "attached", "request", "response"]) {
    const id = "qa-tab-" + kind;
    await page.evaluate(id => { location.hash = "/calls/" + id; }, id);
    await page.getByRole("heading", { name: id, exact: true }).waitFor();
    results[kind] = await page.getByRole("tab").allTextContents();
    for (const label of ["请求", "响应流"]) {
      if (await tab(label).count()) {
        await tab(label).click();
        warnings[kind + ":" + label] = (await page.getByRole("tabpanel").textContent()).includes("请开启详细记录后重试");
      }
    }
    if (!["empty", "full"].includes(kind)) {
      await tab("Cursor 追踪").click();
      await page.getByText("Request ID：" + id, { exact: false }).waitFor();
    }
  }
  const expected = {
    official: ["调用信息", "Cursor 追踪"], empty: ["调用信息", "请求", "响应流", "对话图片"],
    full: ["调用信息", "请求", "响应流", "对话图片"], attached: ["调用信息", "请求", "响应流", "Cursor 追踪"],
    request: ["调用信息", "请求", "Cursor 追踪"], response: ["调用信息", "响应流", "Cursor 追踪"],
  };
  if (JSON.stringify(results) !== JSON.stringify(expected) || !warnings["empty:请求"] || !warnings["empty:响应流"] ||
      warnings["full:请求"] || warnings["full:响应流"]) throw new Error(JSON.stringify({ results, warnings }));
  return { passed: true, results, warnings };
}
