// Build the demo, serve it locally, then run this against /product-demo/demo/index.html.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.setViewportSize({ width: 820, height: 558 });
  await page.goto(url.href);
  await page.waitForFunction(() => document.querySelector('main'));
  await page.evaluate(() => {
    const old = window.fetch;
    window.syntheticPageReads = 0;
    window.fetch = async (input, init) => {
      const response = await old(input, init);
      if (new URL(String(input), location.href).pathname !== "/__byok-api__/api/llm-calls" || !response.ok) return response;
      window.syntheticPageReads++;
      const [sample] = await response.json();
      return Response.json(Array.from({ length: 75 }, (_, i) => ({
        ...sample, call_id: "synthetic-pagination-" + i, display_name: "Fixture " + (i + 1),
      })));
    };
    location.hash = "/calls";
  });
  await page.getByRole("cell", { name: "Fixture 1", exact: true }).waitFor();
  const view = await page.locator("table").evaluateHandle(table => {
    for (let e = table.parentElement; e; e = e.parentElement)
      if (e.scrollHeight > e.clientHeight + 20 && ["auto", "scroll"].includes(getComputedStyle(e).overflowY)) return e;
    throw new Error("Could not find the real scrolling viewport");
  });
  const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const scrollDown = async () => {
    await view.evaluate(el => { el.scrollLeft = 155; el.scrollTop = el.scrollHeight; });
    await frame();
  };
  const snapshot = () => view.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const top = bounds.top + el.querySelector("thead").getBoundingClientRect().height;
    const first = [...el.querySelectorAll("tbody tr")].find(row => row.getBoundingClientRect().bottom > top + 1 && row.getBoundingClientRect().top < bounds.bottom);
    return { y: el.scrollTop, x: el.scrollLeft, first: first?.cells[1].textContent };
  });
  const result = [];
  const assertTop = async (n) => {
    await page.getByRole("cell", { name: "Fixture " + n, exact: true }).waitFor();
    await frame();
    const state = await snapshot();
    if (state.y !== 0 || state.x !== 155 || state.first !== "Fixture " + n)
      throw new Error("Expected page to start on Fixture " + n + " without moving columns: " + JSON.stringify(state));
    result.push(state);
  };
  const go = async (button, n) => {
    await scrollDown();
    await page.getByRole("button", { name: button, exact: true }).click();
    await assertTop(n);
  };
  await go("下一页", 21);
  // The two-second data refresh must not reset a reader partway down this same page.
  await scrollDown();
  const before = await snapshot();
  const reads = await page.evaluate(() => window.syntheticPageReads);
  await page.waitForFunction(n => window.syntheticPageReads > n, reads);
  await frame();
  if (JSON.stringify(await snapshot()) !== JSON.stringify(before)) throw new Error("Same-page poll moved the reader");
  await go("下一页", 41); await go("上一页", 21); await go("第一页", 1);
  await scrollDown();
  await page.getByRole("button", { name: "每页条数", exact: true }).click();
  await page.getByRole("option", { name: "50 条/页", exact: true }).click();
  await assertTop(1);
  await go("最后一页", 51);
  return { passed: true, result, pollPosition: before };
}
