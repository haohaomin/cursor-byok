// Open the locally built product demo; fixtures are synthetic and never sent to a backend.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html")) {
    throw new Error("Open the locally served product-demo/demo/index.html first");
  }
  url.search = "?locale=zh-CN";
  url.hash = "/";
  await page.goto(url.href);
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  await refresh.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(b => b.getAttribute("aria-label") === "刷新" && !b.disabled));
  const names = await page.evaluate(() => {
    const prefix = "NorthAmericaEnterpriseStreamingDeployment".repeat(3);
    const names = [prefix + "Cluster-A", prefix + "Cluster-B", "Short"];
    const metrics = { llm_calls: 1, successful_calls: 1, failed_calls: 0, input_tokens: 100, output_tokens: 100,
      prompt_tokens: 100, token_usage: 200, cache_read_tokens: 0, cache_write_tokens: 0 };
    const model_usage = names.map((display_name, i) => ({ model_hash: "test-" + i, display_name,
      model_id: "shared-upstream-id", provider_type: "openai", provider_url: "https://example.invalid/", metrics }));
    const original = window.fetch;
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path !== "/__byok-api__/api/overview") return original(input, init);
      return Promise.resolve(Response.json({ metrics: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, 3 * v])),
        model_usage, token_usage_granularity: "day", token_usage_series: [] }));
    };
    return names;
  });
  await refresh.click();
  const button = page.getByRole("button", { name: "按模型查看：Token 消耗", exact: true });
  await button.getByText("600", { exact: true }).waitFor();
  await button.click();
  const dialog = page.getByRole("dialog");
  const measurements = [];
  for (const width of [390, 820]) {
    await page.setViewportSize({ width, height: 850 });
    await dialog.getByText(names[2], { exact: true }).waitFor();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    for (const name of names) {
      const title = dialog.getByText(name, { exact: true });
      await title.scrollIntoViewIfNeeded();
      const m = await title.evaluate(el => {
        const range = document.createRange(), node = el.firstChild;
        range.setStart(node, Math.max(0, node.length - 9));
        range.setEnd(node, node.length);
        const box = el.getBoundingClientRect(), rects = [...range.getClientRects()];
        const metric = el.parentElement.querySelector("span").getBoundingClientRect();
        const panel = el.closest('[role="dialog"]').getBoundingClientRect();
        const whole = document.createRange(); whole.selectNodeContents(el);
        return { suffixVisible: rects.length > 0 && rects.every(r => r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 &&
          r.top >= box.top - 1 && r.bottom <= box.bottom + 1), metricFits: metric.right <= panel.right + 1 && metric.left >= box.right - 1,
          lines: whole.getClientRects().length, upstream: el.title };
      });
      measurements.push({ width, suffix: name.slice(-9), ...m });
    }
  }
  if (measurements.some(m => !m.suffixVisible || !m.metricFits || m.upstream !== "shared-upstream-id" ||
      (m.suffix === "Short" && m.lines !== 1))) throw new Error(JSON.stringify(measurements));
  return { passed: true, measurements };
}
