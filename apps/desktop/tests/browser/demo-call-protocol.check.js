// Local product demo only. These built-in records never call a provider.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.goto(url.href);
  await page.getByRole("button", { name: "刷新", exact: true }).waitFor();
  const { counts, invalid } = await page.evaluate(async () => {
    const root = "/__byok-api__/api/llm-calls";
    const rows = await (await fetch(root)).json();
    const counts = {}, invalid = [];
    for (const row of rows) {
      const { call } = await (await fetch(root + "/" + row.call_id)).json();
      const endpoint = new URL(row.request_url).pathname;
      const protocol = endpoint.endsWith("/messages") ? "anthropic" : endpoint.endsWith("/responses") ? "openai-responses" : "openai-chat";
      counts[protocol] = (counts[protocol] ?? 0) + 1;
      if (row.provider_type !== protocol || row.request_type !== protocol ||
          call.provider_type !== protocol || call.request_type !== protocol || call.request_url !== row.request_url) {
        invalid.push([row.call_id, protocol, row.provider_type, row.request_type, call.provider_type, call.request_type]);
      }
    }
    return { counts, invalid };
  });
  const shown = [];
  for (const [id, name] of [["001","Claude Sonnet 4"],["003","GPT-5.2"],["005","DeepSeek V3.2"]]) {
    await page.evaluate(id => { location.hash = "/calls/mock-call-" + id; }, id);
    await page.getByRole("heading", { name, exact: true }).waitFor();
    const field = label => page.locator("dt").filter({ hasText: label }).locator("..").locator("dd").innerText();
    shown.push([await field("上游类型"), await field("最终请求类型")]);
  }
  const expected = ["anthropic","openai-responses","openai-chat"];
  if (counts.anthropic !== 4 || counts["openai-responses"] !== 4 || counts["openai-chat"] !== 16 || invalid.length ||
      shown.some(([a,b],i) => a !== expected[i] || b !== expected[i])) throw new Error(JSON.stringify({ counts, invalid, shown }));
  return { passed: true, counts, shown };
}
