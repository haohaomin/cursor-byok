// Exercise the real move control in a local product demo; never call a configured backend.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product-demo/demo/index.html first");
  url.search = "?locale=zh-CN"; url.hash = "/harness/cursor";
  await page.goto(url.href);
  const up = page.getByRole("button", { name: "上移模型 Claude Opus 4", exact: true });
  await up.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.demoOrderWrites = [];
    window.fetch = async (input, init) => {
      const result = await original(input, init);
      if (String(input).endsWith("/models/order") && init?.method === "PUT")
        window.demoOrderWrites.push(result.status);
      return result;
    };
  });
  const state = () => page.evaluate(async () => {
    const root = "/__byok-api__/api";
    const get = async path => (await fetch(root + path)).json();
    const list = await get("/models");
    const query = new URLSearchParams({ start_ms: "1791975600000", end_ms: "1791979200000", model_hashes: '["mock-claude-opus"]' });
    return {
      ids: list.map(x => x.model_hash),
      positions: list.map(x => x.sort_order),
      calls: (await get("/llm-calls")).map(x => [x.call_id, x.model_hash]),
      usage: (await get("/overview?" + query)).model_usage,
    };
  });
  const before = await state();
  await up.click();
  await page.waitForFunction(() => window.demoOrderWrites.length === 1);
  const after = await state();
  const expected = [...before.ids];
  [expected[0], expected[1]] = [expected[1], expected[0]];
  if (JSON.stringify(after.ids) !== JSON.stringify(expected))
    throw new Error("Move Up was discarded; first two after readback: " + after.ids.slice(0, 2));
  await page.waitForFunction(() => [...document.querySelectorAll("button")].find(x => x.getAttribute("aria-label") === "上移模型 Claude Opus 4")?.disabled === true);
  if (after.positions.some((v, i) => v !== i + 1) || JSON.stringify(before.calls) !== JSON.stringify(after.calls) ||
      JSON.stringify(before.usage) !== JSON.stringify(after.usage)) throw new Error("Unexpected positions or historical usage changed");
  const invalid = await page.evaluate(async ids => {
    const invalidOrders = [ids.slice(1), [ids[1], ...ids.slice(1)], ["missing", ...ids.slice(1)]];
    return Promise.all(invalidOrders.map(async model_hashes => (await fetch("/__byok-api__/api/models/order",
      { method: "PUT", body: JSON.stringify({ model_hashes }) })).status));
  }, expected);
  if (invalid.some(status => status !== 400) || JSON.stringify((await state()).ids) !== JSON.stringify(expected))
    throw new Error("Invalid permutation affected the catalog: " + invalid);
  await page.getByRole("button", { name: "下移模型 Claude Opus 4", exact: true }).click();
  await page.waitForFunction(() => window.demoOrderWrites.length === 5);
  if (JSON.stringify((await state()).ids) !== JSON.stringify(before.ids)) throw new Error("Reverse move was not retained");
  return { passed: true, models: before.ids.length, invalid, historicalCalls: before.calls.length };
}
