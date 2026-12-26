// Real Settings page, intercepted statistics counts only. No clearing requests.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  await page.goto(new URL("/__byok-api__/tests/browser/connection-settings.html#/settings", page.url()).href);
  const away = () => page.getByRole("link", { name: "数据概览", exact: true }).click();
  const back = () => page.getByRole("link", { name: "系统设置", exact: true }).click();
  const card = page.getByText("存储管理", { exact: true }).locator("xpath=ancestor::section[1]");
  const status = () => card.getByRole("status");
  const retry = card.getByRole("button", { name: "刷新", exact: true });
  await card.waitFor();
  // Start from a fresh route to exercise a truly unavailable first read.
  await page.goto(new URL("/__byok-api__/tests/browser/connection-settings.html?storageRead=fixture#/", page.url()).href);
  await page.getByRole("link", { name: "系统设置", exact: true }).waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.storageRead = { reads: 0, writes: 0, responses: [] };
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path !== "/__byok-api__/api/settings/storage/statistics") return original(input, init);
      const state = window.storageRead;
      if ((init?.method || "GET") !== "GET") {
        state.writes++;
        throw Error("Unexpected write: this fixture must never clear statistics");
      }
      state.reads++;
      return new Promise(resolve => state.responses.push(ok => resolve(ok
        ? Response.json({ call_count: 17, trace_count: 0 })
        : Response.json({ error: "Synthetic statistics read failure" }, { status: 503 }))));
    };
  });
  const start = n => page.waitForFunction(n => window.storageRead.reads === n, n);
  const reply = (n, ok) => page.evaluate(({ n, ok }) => window.storageRead.responses[n - 1](ok), { n, ok });
  await back();
  await start(1);
  await card.getByText("计算中…", { exact: true }).waitFor();
  await reply(1, false);
  await page.getByText("Synthetic statistics read failure", { exact: false }).first().waitFor();
  check(await card.getByText("来源不可用", { exact: true }).count() === 1,
    "A failed statistics read still implies that counts are being calculated: " + await card.innerText());
  await retry.click();
  await start(2);
  check(await status().textContent() === "计算中…" && await retry.isDisabled(),
    "The retry should announce pending counts and prevent duplicate reads");
  await retry.evaluate(button => button.click());
  check(await page.evaluate(() => window.storageRead.reads) === 2, "Duplicate retry dispatched another read");
  await reply(2, false);
  await card.getByText("来源不可用", { exact: true }).waitFor();
  await retry.click();
  await start(3);
  await reply(3, true);
  await card.getByText("调用记录 17 条 · 追踪记录 0 条", { exact: true }).waitFor();
  check(await retry.count() === 0, "A successful retry should restore normal counts");
  // Re-read on page return, and don't label a stale cached count as current.
  await away();
  await card.waitFor({ state: "hidden" });
  await page.waitForTimeout(350);
  await back();
  await start(4);
  await reply(4, false);
  await card.getByText("来源不可用", { exact: true }).waitFor();
  check(await retry.isEnabled(), "A subsequent failed read should remain recoverable");
  await retry.click();
  await start(5);
  await reply(5, true);
  await card.getByText("调用记录 17 条 · 追踪记录 0 条", { exact: true }).waitFor();
  const counts = await page.evaluate(() => ({ reads: window.storageRead.reads, writes: window.storageRead.writes }));
  check(counts.reads === 5 && counts.writes === 0, "Storage read recovery must never clear statistics");
  return { passed: true, ...counts, zeroTraceCountRetained: true };
}
