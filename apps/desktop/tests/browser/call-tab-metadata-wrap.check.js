// Synthetic model names and request identifiers in the actual history and trace tabs.
async page => {
  const modelName = "FixtureProviderModelIdentifier".repeat(4);
  const requestId = "fixtureproviderrequestid".repeat(5);
  await page.getByText("mock-call-001", { exact: true }).waitFor({ state: "attached" });
  await page.evaluate(({ modelName, requestId }) => {
    const original = window.fetch.bind(window);
    const target = "/__byok-api__/api/llm-calls/mock-call-001";
    window.fixtureHistoryReads = 0;
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === target + "/cursor-history") {
        if (init?.method !== "POST") throw new Error("Expected the history lookup method");
        window.fixtureHistoryReads++;
        return Response.json({ status: "matched", reason: null, match_kind: "request_id", request: {
          request_id: requestId, model_name: modelName, reconstructed_from: "conversation_state", messages: [],
        }, response: null });
      }
      const response = await original(input, init);
      if (path !== target || !response.ok) return response;
      return Response.json({ ...await response.json(), request: null,
        cursor_trace: { trace: { request_id: requestId }, artifacts: [] },
      });
    };
    location.hash = "/calls/mock-call-001";
  }, { modelName, requestId });
  const samples = [];
  const measure = async (tab, id) => {
    const meta = page.getByText("Request ID：" + requestId, { exact: false }).filter({ hasText: id });
    await meta.waitFor();
    for (const width of [820, 390, 320]) {
      await page.setViewportSize({ width, height: 558 });
      const sample = await meta.evaluate((element, id) => {
        const bounds = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = Array.from(range.getClientRects());
        return {
          identifierPreserved: element.textContent?.includes(id),
          overflow: Math.ceil(Math.max(0, ...lines.map(line => line.right - bounds.right))),
        };
      }, id);
      samples.push({ tab, width, ...sample });
    }
  };
  await page.getByRole("tab", { name: "请求", exact: true }).click();
  await page.getByRole("button", { name: "查询 Cursor 本地历史", exact: true }).click();
  await measure("history", modelName);
  await page.getByRole("tab", { name: "Cursor 追踪", exact: true }).click();
  await measure("trace", requestId);
  const reads = await page.evaluate(() => window.fixtureHistoryReads);
  if (reads !== 1 || samples.some(s => !s.identifierPreserved || s.overflow > 1)) {
    throw new Error("Call tab metadata clipping: " + JSON.stringify({ samples, reads }));
  }
  return { passed: true, samples, reads };
}
