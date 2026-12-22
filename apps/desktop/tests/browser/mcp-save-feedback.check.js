async page => {
  const check = (ok, text) => { if (!ok) throw new Error(text); };
  const originalName = "Synthetic primary";
  const duplicate = "Synthetic existing";
  const duplicateError = "MCP backend names and IDs must be unique";
  const testError = "Synthetic connection check is temporarily unavailable";
  const lateTestError = "Synthetic old connection check replied late";
  const dialog = page.getByRole("dialog", { name: "编辑 MCP 后端", exact: true });
  const name = dialog.getByRole("textbox", { name: /后端名称/ });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  const test = dialog.getByRole("button", { name: "测试连接", exact: true });
  const alert = dialog.getByRole("alert");
  const edits = () => page.getByText(originalName, { exact: true }).locator("xpath=..").getByRole("button", { name: `编辑 MCP 后端: ${originalName}`, exact: true });
  const state = () => page.evaluate(() => ({
    history: window.mcpSaveFeedback.history, primary: window.mcpSaveFeedback.settings.backends[0].name,
  }));
  const mutations = history => history.filter(event => event.method === "PUT").map(event => event.status);
  const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  let fixtureRun = 0;
  async function setup() {
    const entry = new URL(page.url());
    entry.searchParams.set("mcp-save-feedback", String(++fixtureRun));
    entry.hash = "/harness/cursor";
    await page.goto(entry.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(({ originalName, duplicate, duplicateError, testError, lateTestError }) => {
      const prior = window.fetch;
      const f = window.mcpSaveFeedback = { history: [], nextTest: "error", completeTest: null, settings: {
        revision: "fixture-1", enabled: true,
        backends: [
          { id: "backend-a", name: originalName, url: "http://127.0.0.1:9/mcp-a", enabled: true, has_token: false },
          { id: "backend-b", name: duplicate, url: "http://127.0.0.1:9/mcp-b", enabled: true, has_token: false },
        ],
      } };
      const assertNoSecret = value => {
        if (Object.hasOwn(value, "token")) throw new Error("This fixture must not submit a credential");
      };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/__byok-api__/api/mcp" && method === "GET") return Promise.resolve(Response.json(f.settings));
        if (url.pathname === "/__byok-api__/api/mcp" && method === "PUT") {
          const next = JSON.parse(String(init.body));
          next.backends.forEach(assertNoSecret);
          if (new Set(next.backends.map(model => model.name)).size !== next.backends.length) {
            f.history.push({ method: "PUT", status: 400 });
            return Promise.resolve(Response.json({ code: "invalid_argument", message: duplicateError }, { status: 400 }));
          }
          f.settings = { ...f.settings, revision: "fixture-2", backends: next.backends.map(model => ({ ...model, has_token: false })) };
          f.history.push({ method: "PUT", status: 200 });
          return Promise.resolve(Response.json(f.settings));
        }
        if (url.pathname === "/__byok-api__/api/mcp/test" && method === "POST") {
          assertNoSecret(JSON.parse(String(init.body)));
          if (f.nextTest === "hold") {
            f.history.push({ method: "POST", status: "pending" });
            return new Promise(resolve => {
              f.completeTest = () => {
                f.completeTest = null;
                f.history.push({ method: "POST", status: 200, error: lateTestError });
                resolve(Response.json({ serverName: "Synthetic fixture", error: lateTestError }));
              };
            });
          }
          const result = f.nextTest === "success"
            ? { serverName: "Synthetic fixture", tools: [] }
            : { serverName: "Synthetic fixture", error: testError };
          f.history.push({ method: "POST", status: 200, error: result.error });
          return Promise.resolve(Response.json(result));
        }
        return prior(input, init);
      };
    }, { originalName, duplicate, duplicateError, testError, lateTestError });
    await page.getByRole("link", { name: "MCP 网关", exact: true }).click();
    await edits().click();
    await dialog.waitFor();
  }
  const cases = [];
  async function rejectAndRetry(precededByTest) {
    await setup();
    if (precededByTest) {
      await test.click();
      await alert.waitFor();
      check(await alert.innerText() === testError, "The current synthetic connectivity error must initially be visible");
    }
    await name.fill(duplicate);
    await save.click();
    await page.getByText(duplicateError, { exact: true }).first().waitFor();
    const rejected = await state();
    const shown = await alert.innerText();
    check(await dialog.isVisible() && await name.inputValue() === duplicate && rejected.primary === originalName &&
      JSON.stringify(mutations(rejected.history)) === "[400]", "One rejected save must keep the form open and the original persisted name");
    await name.fill("Synthetic renamed");
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Synthetic renamed", { exact: true }).waitFor();
    const accepted = await state();
    check(accepted.primary === "Synthetic renamed" && JSON.stringify(mutations(accepted.history)) === "[400,200]",
      "One explicit valid retry should write once and close the editor");
    return shown;
  }
  const controlAlert = await rejectAndRetry(false);
  check(controlAlert === duplicateError, "Without earlier tests the normal save error must be shown");
  cases.push("ordinary duplicate 400 keeps draft and one explicit valid retry succeeds");
  const latestAlert = await rejectAndRetry(true);
  const mostRecentSaveVisible = latestAlert === duplicateError;
  if (mostRecentSaveVisible) cases.push("after a failing test the explicit save shows its own duplicate 400 rather than the historical test error");

  await setup();
  await test.click();
  await alert.waitFor();
  check(await alert.innerText() === testError, "Current direct test errors are not suppressed");
  await page.evaluate(() => { window.mcpSaveFeedback.nextTest = "success"; });
  await test.click();
  await page.getByText("MCP 连接成功，共 0 个工具", { exact: true }).waitFor();
  check(await alert.count() === 0, "Successful test should no longer show the old test error");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  check(mutations((await state()).history).length === 0, "Tests and Cancel do not write configuration");
  cases.push("a current test failure shows, then successful ordinary test clears it; Cancel performs zero writes");

  await setup();
  await name.fill(duplicate);
  await page.evaluate(() => { window.mcpSaveFeedback.nextTest = "hold"; });
  // Two real button click handlers in one DOM turn. Never force a disabled button.
  const saveDisabledImmediately = await dialog.evaluate(element => {
    const buttons = [...element.querySelectorAll("button")];
    const start = buttons.find(button => button.textContent.trim() === "测试连接");
    const save = buttons.find(button => button.textContent.trim() === "保存");
    start.click();
    const disabled = save.disabled;
    save.click();
    return disabled;
  });
  await page.waitForFunction(() => Boolean(window.mcpSaveFeedback.completeTest));
  await flush();
  const overlapReached = mutations((await state()).history).length === 1;
  let lateLatestSaveWins = null;
  let overlapAlert = null;
  if (overlapReached) {
    await page.getByText(duplicateError, { exact: true }).first().waitFor();
    check(await alert.innerText() === duplicateError, "The new save error must precede the test reply");
    await page.evaluate(() => window.mcpSaveFeedback.completeTest());
    await flush();
    overlapAlert = await alert.innerText();
    lateLatestSaveWins = overlapAlert === duplicateError;
    const pending = await state();
    check(await name.inputValue() === duplicate && pending.primary === originalName &&
      JSON.stringify(mutations(pending.history)) === "[400]", "Overlapping rejected save must preserve the draft and send once");
    if (lateLatestSaveWins) cases.push("a late test reply from the same-turn overlap cannot replace the newest single 400");
  } else {
    check(saveDisabledImmediately && await save.isDisabled(), "If the overlap does not occur the browser must block Save during the test");
    await page.evaluate(() => window.mcpSaveFeedback.completeTest());
    await alert.waitFor();
    check(await alert.innerText() === lateTestError, "The still-current test reply should appear when no Save occurred");
    cases.push("the browser blocked Save while testing; latest test remains visible (no same-turn overlap on this run)");
  }
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  return { passed: mostRecentSaveVisible && lateLatestSaveWins !== false, syntheticOnly: true, cases, mostRecentSaveVisible,
    controlAlert, latestAlert, saveDisabledImmediately, overlapReached, lateLatestSaveWins, overlapAlert };
}
