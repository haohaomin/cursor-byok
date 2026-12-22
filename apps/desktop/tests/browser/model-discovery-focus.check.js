async page => {
  const results = ["synthetic-option-a", "synthetic-option-b"];
  const fakeProblem = "Fixture directory unavailable";
  const cases = {};
  const details = {};
  const open = page.getByRole("button", { name: "添加模型", exact: true }).last();
  const dialog = page.getByRole("dialog", { name: "添加模型", exact: true });
  const source = dialog.getByPlaceholder("https://api.openai.com", { exact: true });
  const dummy = dialog.getByPlaceholder("sk-xxxxxx", { exact: true });
  const model = dialog.getByPlaceholder("gpt-5", { exact: true });
  const memo = dialog.locator("label").filter({ has: page.getByText("备注", { exact: true }) }).locator("input");
  const discovery = dialog.getByRole("button", { name: "获取模型", exact: true });
  const manual = dialog.getByRole("button", { name: "打开模型列表: 已发现模型", exact: true });
  const batch = dialog.getByRole("button", { name: "批量添加 2 个模型", exact: true });
  const expanded = async () => await model.getAttribute("aria-expanded") === "true";
  const focused = control => control.evaluate(node => document.activeElement === node);
  const status = () => page.evaluate(() => {
    const x = window.discoveryFocusFixture;
    return { reads: x.reads, writes: x.writes, aborted: x.signal?.aborted ?? false };
  });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const visibleOptions = modelId => page.getByRole("option", { name: modelId, exact: true }).isVisible();

  async function setPage(tag) {
    await page.goto(new URL("/__byok-api__/tests/browser/model-json-drafts.html?discoveryFocus=" + tag + "#/harness/cursor", page.url()).href);
    await page.evaluate(() => {
      const demoFetch = window.fetch.bind(window);
      const watcher = window.discoveryFocusFixture = { reads: 0, writes: 0, reply: null, signal: null };
      window.fetch = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/__byok-api__/api/models/discover") {
          watcher.reads++;
          watcher.signal = init?.signal;
          return new Promise(resolve => {
            watcher.reply = (list, failure) => {
              watcher.reply = null;
              resolve(failure
                ? Response.json({ message: "Fixture directory unavailable" }, { status: 503 })
                : Response.json({ models: list }));
            };
          });
        }
        if (url.pathname.startsWith("/__byok-api__/api/models") && method !== "GET") {
          watcher.writes++;
          return Promise.resolve(Response.json({ message: "No writes allowed by this fixture" }, { status: 400 }));
        }
        return demoFetch(input, init);
      };
    });
  }
  async function start() {
    await open.click();
    await source.fill("https://discovery-fixture.invalid");
    await dummy.fill("synthetic-placeholder");
    await model.fill("typed-model-id");
    await discovery.click();
    await page.waitForFunction(() => !!window.discoveryFocusFixture.reply);
  }
  async function finish(list, failure = false) {
    await page.evaluate(({ list, failure }) => window.discoveryFocusFixture.reply(list, failure), { list, failure });
    await settle();
  }

  await setPage("late-memo");
  await start();
  await memo.fill("dummy memo");
  await memo.press("End");
  const startedInMemo = await focused(memo);
  await finish(results);
  await batch.waitFor();
  const memoStillFocused = await focused(memo);
  const popupOpenedWhileEditing = await expanded();
  await page.keyboard.type("-tail");
  const afterTyping = { model: await model.inputValue(), memo: await memo.inputValue() };
  const foundButton = await manual.isVisible();
  cases["late catalog preserves the focused memo, and subsequent real typing cannot alter the model ID"] =
    startedInMemo && memoStillFocused && !popupOpenedWhileEditing
      && afterTyping.model === "typed-model-id" && afterTyping.memo === "dummy memo-tail";
  if (foundButton) {
    await manual.click();
    await settle();
  }
  const afterExplicit = await status();
  cases["multiple deferred results remain manually usable without fetching again"] =
    foundButton && await visibleOptions(results[0]) && await focused(model)
      && await discovery.isVisible() && afterExplicit.reads === 1 && afterExplicit.writes === 0;
  await discovery.click();
  await page.waitForFunction(() => window.discoveryFocusFixture.reads === 2 && !!window.discoveryFocusFixture.reply);
  await finish([], true);
  await page.getByText(fakeProblem, { exact: false }).waitFor();
  const afterRequery = await status();
  cases["explicit Get after opening cached options still makes a fresh request; its failure leaves no deferred button"] =
    afterRequery.reads === 2 && afterRequery.writes === 0 && !await manual.count() && !await expanded();
  details.editing = { startedInMemo, memoStillFocused, popupOpenedWhileEditing, afterTyping, foundButton, afterExplicit, afterRequery };

  await setPage("single");
  await start();
  await memo.focus();
  await finish([results[0]]);
  const singleStayed = await focused(memo) && !await expanded();
  const singleButton = await manual.isVisible();
  if (singleButton) await manual.click();
  cases["single deferred result is explicitly accessible even without a batch action"] =
    singleStayed && singleButton && await visibleOptions(results[0]) && (await status()).reads === 1 && !await batch.count();

  await setPage("idle");
  await start();
  await finish(results);
  await batch.waitFor();
  cases["normally waiting still opens the result list and focuses the model"] =
    await focused(model) && await visibleOptions(results[1]) && !await manual.count() && (await status()).reads === 1;

  await setPage("empty");
  await start();
  await finish([]);
  await discovery.waitFor();
  cases["empty result does not fabricate a popup or alter the typed model"] =
    !await expanded() && !await manual.count() && !await batch.count()
      && await model.inputValue() === "typed-model-id" && (await status()).reads === 1;

  await setPage("failed");
  await start();
  await memo.fill("retained on error");
  await finish([], true);
  await page.getByText(fakeProblem, { exact: false }).waitFor();
  cases["normal 503 keeps the existing failure feedback and current editing focus"] =
    await focused(memo) && await memo.inputValue() === "retained on error" && !await expanded()
      && !await manual.count() && (await status()).reads === 1;

  await setPage("address");
  await start();
  await source.fill("https://new-discovery-fixture.invalid");
  await finish(results);
  const addressState = await status();
  cases["address change still aborts and discards the earlier catalog"] =
    addressState.aborted && addressState.reads === 1 && addressState.writes === 0
      && !await expanded() && !await manual.count() && !await batch.count();

  await setPage("address-after-defer");
  await start();
  await memo.focus();
  await finish(results);
  await batch.waitFor();
  const hadDeferred = await manual.isVisible();
  await source.fill("https://new-discovery-fixture.invalid");
  await settle();
  cases["changing address after receiving a deferred list clears its manual action and batch data"] =
    hadDeferred && !await manual.count() && !await batch.count() && await discovery.isEnabled()
      && (await status()).reads === 1;

  await setPage("close");
  await start();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await open.click();
  await dialog.waitFor();
  await finish(results);
  const closeState = await status();
  cases["cancel and reopen still discard the old editor's response"] =
    closeState.aborted && closeState.reads === 1 && closeState.writes === 0
      && !await expanded() && !await manual.count() && !await batch.count();
  cases["no model save or provider request in the recording"] =
    afterExplicit.writes === 0 && addressState.writes === 0 && closeState.writes === 0;

  return { passed: Object.values(cases).every(value => value === true), cases, details,
    boundary: "R19 actual React editor, isolated Chromium, deferred fake catalog only; no real credential, provider, inference, test call or save" };
}
