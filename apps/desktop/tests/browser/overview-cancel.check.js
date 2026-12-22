async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const calls = page.getByRole("region", { name: "调用统计" }).getByRole("button", { name: "按模型查看：LLM 调用" });
  const count = n => calls.getByText(String(n), { exact: true }).waitFor();
  const custom = page.getByRole("button", { name: "自定义", exact: true });
  const filter = page.getByRole("dialog", { name: "自定义概览筛选" });
  const apply = filter.getByRole("button", { name: "应用", exact: true });
  const cancel = filter.getByRole("button", { name: "取消", exact: true });
  const clear = filter.getByRole("button", { name: "清除模型筛选", exact: true });
  const all = filter.getByRole("button", { name: "筛选项：模型，全部", exact: true });
  const one = filter.getByRole("button", { name: "筛选项：模型，已选 1 项", exact: true });
  const start = filter.getByRole("textbox", { name: "开始时间", exact: true });
  const end = filter.getByRole("textbox", { name: "结束时间", exact: true });
  const firstStart = "2026-02-03 09:00:17";
  const firstEnd = "2026-02-03 10:05:43";
  const nextStart = "2026-02-04 11:03:09";
  const nextEnd = "2026-02-04 12:09:50";
  const modelOption = name => page.getByRole("option", { name, exact: true });
  const requestCount = () => page.evaluate(() => window.overviewFixture.requests.length);
  const millis = text => page.evaluate(value => new Date(value.replace(" ", "T")).getTime(), text);
  async function query(index) {
    await page.waitForFunction(index => window.overviewFixture.requests.length > index, index);
    return new URLSearchParams(await page.evaluate(i => window.overviewFixture.requests[i].query, index));
  }
  const respond = (index, n) => page.evaluate(({ index, n }) => window.overviewFixture.requests[index].respond(n), { index, n });
  async function timeRange(a, b) { await start.fill(a); await end.fill(b); }
  async function select(name) {
    await all.click();
    await modelOption(name).click();
    await page.keyboard.press("Escape");
    await one.waitFor();
  }

  await count(9);
  await page.evaluate(() => { window.overviewFixture.hold = true; });
  await custom.click();
  await select("GPT-5.2");
  await timeRange(firstStart, firstEnd);
  await apply.click();
  const q0 = await query(0);
  check(q0.get("model_hashes") === '["mock-gpt"]' && Number(q0.get("start_ms")) === await millis(firstStart)
    && Number(q0.get("end_ms")) === await millis(firstEnd), "Fixture did not apply exact model and second-level range");
  await respond(0, 7);
  await count(7);

  await custom.click();
  await clear.click();
  await timeRange(nextStart, nextEnd);
  await cancel.click();
  await filter.waitFor({ state: "hidden" });
  check(await requestCount() === 1, "Cancel unexpectedly sent a new request");
  await count(7);

  await custom.click();
  check(await one.isVisible() && await start.inputValue() === firstStart && await end.inputValue() === firstEnd,
    "Reopening after Cancel kept the discarded model or time draft instead of the applied filter");
  await one.click();
  check(await modelOption("GPT-5.2").getAttribute("aria-selected") === "true", "The selection count came from the wrong model");
  await page.keyboard.press("Escape");
  await apply.click();
  const q1 = await query(1);
  check(q1.toString() === q0.toString(), "Applying without new edits changed previously confirmed model or time");

  await custom.click();
  await clear.click();
  await select("Claude Sonnet 4");
  await timeRange(nextStart, nextEnd);
  await apply.click();
  const q2 = await query(2);
  check(q2.get("model_hashes") === '["mock-claude-sonnet"]' && Number(q2.get("start_ms")) === await millis(nextStart)
    && Number(q2.get("end_ms")) === await millis(nextEnd), "Intentional edits did not apply as the new filter");
  await respond(2, 3);
  await count(3);
  await respond(1, 77);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await calls.getByText("3", { exact: true }).isVisible() && await calls.getByText("77", { exact: true }).count() === 0,
    "A late response from the old model/range replaced the newly applied result");

  await custom.click();
  check(await start.inputValue() === nextStart && await end.inputValue() === nextEnd, "Reopen lost the newly applied range");
  await clear.click();
  await start.fill("discard this draft");
  await page.keyboard.press("Escape");
  await filter.waitFor({ state: "hidden" });
  check(await requestCount() === 3, "Escape unexpectedly applied a draft");
  await custom.click();
  check(await one.isVisible() && await start.inputValue() === nextStart && await end.inputValue() === nextEnd,
    "Escape kept a cleared selection or invalid time instead of the applied filter");
  await clear.click();
  await apply.click();
  const q3 = await query(3);
  check(!q3.has("model_hashes") && q3.get("start_ms") === q2.get("start_ms") && q3.get("end_ms") === q2.get("end_ms"),
    "Explicit clear and Apply should remove model IDs without changing the confirmed range");
  await respond(3, 9);
  await count(9);

  return { passed: true, syntheticOnly: true, scenarios: [
    "Cancel sends no query and restores model selection and exact second-level time inputs on reopen",
    "Apply without further editing sends the same confirmed model and range",
    "Intentional edits update both filters and a late old response cannot replace the new result",
    "Escape discards drafts and explicitly clearing and applying sends no stale model IDs",
  ] };
}
