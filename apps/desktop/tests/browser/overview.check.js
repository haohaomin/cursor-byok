async (page) => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const metrics = page.getByRole("region", { name: "调用统计" });
  const waitForCount = (count) => metrics.getByRole("button", { name: "按模型查看：LLM 调用" })
    .getByText(String(count), { exact: true }).waitFor({ state: "visible" });
  const waitForRequest = (index) => page.waitForFunction(
    index => window.overviewFixture.requests.length > index, index,
  );
  const respond = (index, count) => page.evaluate(
    ({ index, count }) => window.overviewFixture.requests[index].respond(count), { index, count },
  );

  await waitForCount(9);
  await page.evaluate(() => { window.overviewFixture.hold = true; });
  const openedAfter = await page.evaluate(() => Date.now());
  await page.getByRole("button", { name: "自定义", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "自定义概览筛选" });
  await filter.waitFor();
  const openedBefore = await page.evaluate(() => Date.now());
  await filter.getByRole("button", { name: "筛选项：模型，全部", exact: true }).click();
  await page.getByRole("option", { name: "GPT-5.2", exact: true }).click();
  await page.keyboard.press("Escape");
  await filter.getByRole("button", { name: "应用", exact: true }).click();
  await waitForRequest(0);
  const loadingShowsMetrics = await metrics.count() !== 0;
  await respond(0, "error");
  await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新"]')?.disabled);
  const failedShowsMetrics = await metrics.count() !== 0;
  check(!loadingShowsMetrics && !failedShowsMetrics,
    `Unfiltered or old statistics shown under active filter (loading=${loadingShowsMetrics}, failed=${failedShowsMetrics}; errors=${pageErrors.join(", ")})`);
  await page.getByRole("alert").getByText("Fixture overview unavailable").waitFor({ state: "visible" });
  check(pageErrors.length === 0, `Unhandled request error: ${pageErrors.join(", ")}`);

  await page.getByRole("button", { name: "重试", exact: true }).click();
  await waitForRequest(1);
  const [firstQuery, retryQuery] = await page.evaluate(() => window.overviewFixture.requests.map(request => request.query));
  check(firstQuery === retryQuery, "Retry changed the custom filter");
  const range = new URLSearchParams(firstQuery);
  const endMs = Number(range.get("end_ms"));
  check(endMs >= openedAfter && endMs <= openedBefore && endMs - Number(range.get("start_ms")) === 3600000,
    "Default custom range must include calls from the current minute and span one hour");
  check(new URLSearchParams(retryQuery).get("model_hashes") === '["mock-gpt"]', "Model filter missing");
  await respond(1, 7);
  await waitForCount(7);

  await page.getByRole("button", { name: "近1小时", exact: true }).click();
  await waitForRequest(2);
  await page.getByRole("button", { name: "近一周", exact: true }).click();
  await waitForRequest(3);
  await respond(3, 0);
  await waitForCount(0);
  await respond(2, "error");
  // Drain response and rejection callbacks before checking superseded state.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  check(await page.getByRole("alert").count() === 0, "Obsolete failure replaced the current result");
  await waitForCount(0);
  check(pageErrors.length === 0, `Unhandled request error: ${pageErrors.join(", ")}`);
  return { passed: true, scenarios: ["loading", "filtered failure", "same-filter retry", "out-of-order failure", "empty success"] };
}
