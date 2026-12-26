// All destructive operations are intercepted in this synthetic product demo.
async page => {
  const demo = new URL("/__byok-api__/demo/index.html#/calls", page.url());
  await page.goto(demo.href);
  const row = page.getByText("mock-call-001", { exact: true });
  await row.waitFor({ state: "attached" });
  await page.evaluate(async () => {
    const prior = window.fetch.bind(window);
    const callsEndpoint = "/__byok-api__/api/llm-calls?limit=200";
    const oldRows = await (await prior(callsEndpoint)).json();
    const f = window.clearProbe = { mode: "row", held: [], attempts: [], reads: [], refuseAll: true };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? "GET";
      if (url.pathname === "/__byok-api__/api/settings/storage/statistics") {
        if (method === "GET") return Promise.resolve(Response.json({ call_count: oldRows.length, trace_count: oldRows.length }));
        if (method !== "DELETE") throw new Error("Unexpected synthetic storage operation");
        const scope = JSON.parse(String(init.body)).scope;
        if (scope !== "all" && scope !== "details") throw new Error("Unexpected synthetic scope");
        f.attempts.push(scope);
        f.mode = "fail";
        if (scope === "all" && f.refuseAll) {
          f.refuseAll = false;
          return Promise.resolve(Response.json({ message: "Synthetic all-clear refused" }, { status: 503 }));
        }
        return Promise.resolve(Response.json({ call_count: scope === "all" ? 0 : oldRows.length, trace_count: 0 }));
      }
      if (url.pathname + url.search === callsEndpoint) {
        if (method !== "GET") throw new Error("A synthetic calls list must only be read");
        f.reads.push(f.mode);
        if (f.mode === "fail") return Promise.resolve(Response.json({ message: "Synthetic calls unavailable" }, { status: 503 }));
        if (f.mode === "hold") return new Promise(resolve => f.held.push(() => resolve(Response.json(oldRows))));
        return Promise.resolve(Response.json(f.mode === "empty" ? [] : oldRows));
      }
      // The product demo handles other reads locally; it is not a live management service.
      if (method !== "GET") throw new Error("Fixture blocks unintended writes: " + method + " " + url.pathname);
      return prior(input, init);
    };
  });

  const navigate = path => page.evaluate(path => { location.hash = path; }, path);
  const heading = name => page.getByRole("heading", { name, exact: true });
  const clear = async (scope, successCopy) => {
    await navigate("/settings");
    await heading("设置").waitFor();
    await page.getByRole("button", { name: "清理存储空间", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "清理范围", exact: true }).click();
    await page.getByRole("option", { name: scope, exact: true }).click();
    await dialog.getByRole("button", { name: "确认清理", exact: true }).click();
    await page.getByText(successCopy, { exact: true }).waitFor();
    if (successCopy === "Synthetic all-clear refused") await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await navigate("/calls");
    await heading("调用").waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  // A successful details-only clear preserves the summary rows even if their next read fails.
  await clear("仅清理详细记录", "详细记录已清理");
  const detailsRetained = await row.isVisible();
  await clear("清理全部统计数据", "Synthetic all-clear refused");
  const failedAllRetained = await row.isVisible();
  await page.evaluate(() => {
    window.clearProbe.mode = "hold";
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForFunction(() => window.clearProbe.held.length > 0);
  // The server confirms all statistics cleared, but every call read thereafter fails.
  await clear("清理全部统计数据", "全部统计数据已清理");
  const oldRowAfterClear = await row.isVisible();
  await page.evaluate(() => {
    const f = window.clearProbe;
    f.held.splice(0).forEach(release => release());
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const oldRowAfterLateRead = await row.isVisible();
  // A later successfully empty response completes the normal refresh lifecycle.
  await page.evaluate(() => {
    window.clearProbe.mode = "empty";
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByText("暂无数据", { exact: true }).waitFor();
  const emptyRecovery = !await row.isVisible();
  const state = await page.evaluate(() => ({ attempts: window.clearProbe.attempts, reads: window.clearProbe.reads }));
  if (!detailsRetained || !failedAllRetained || oldRowAfterClear || oldRowAfterLateRead || !emptyRecovery || state.attempts.join() !== "details,all,all") {
    throw new Error("Confirmed cleared calls still shown: " + JSON.stringify({ detailsRetained, failedAllRetained, oldRowAfterClear, oldRowAfterLateRead, emptyRecovery, state }));
  }
  return { passed: true, detailsRetained, failedAllRetained, oldRowAfterClear, oldRowAfterLateRead, emptyRecovery, state };
}
