async page => {
  const check = (condition, text) => { if (!condition) throw new Error(text); };
  const cursor = page.getByRole("link", { name: /^Cursor/ });
  const settings = page.getByRole("link", { name: "系统设置", exact: true });
  const card = page.locator("section > header").filter({ has: page.getByText("Cursor 模式提示词", { exact: true }) });
  const open = card.getByRole("button", { name: "编辑提示词", exact: true });
  const dialog = page.getByRole("dialog", { name: "Cursor 模式提示词", exact: true });
  const field = dialog.getByRole("textbox", { name: "模式提示词内容", exact: true });
  const closed = () => dialog.waitFor({ state: "hidden" });
  const cancel = async () => {
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await closed();
  };
  const complete = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const away = async () => {
    await cursor.click();
    await page.waitForURL(url => url.hash === "#/harness/cursor");
    await complete();
  };
  const returnToSettings = async () => {
    await settings.click();
    await page.waitForURL(url => url.hash === "#/settings");
    await complete();
  };
  const state = () => page.evaluate(() => {
    const f = window.promptLifecycle;
    return { events: f.events, writes: f.writes, persisted: f.settings.modes.agent };
  });
  const holdOpen = async () => {
    await page.evaluate(() => { window.promptLifecycle.next = "hold"; });
    await open.click();
    await page.waitForFunction(() => Boolean(window.promptLifecycle.release));
  };
  const release = (result) => page.evaluate(result => window.promptLifecycle.release(result), result);
  let setupEpoch = 0;
  async function setup() {
    const entry = new URL(page.url());
    entry.searchParams.set("prompt-lifecycle-case", String(++setupEpoch));
    entry.hash = "/harness/cursor";
    await page.goto(entry.toString());
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(() => {
      const prior = window.fetch;
      const cloneSettings = (agent) => ({ enabled: true, common_prefix: "", modes: { agent } });
      const f = window.promptLifecycle = { next: null, release: null, events: [], writes: [],
        settings: cloneSettings("Synthetic canonical content") };
      const response = (settings) => Response.json({ settings, defaults: { agent: "Synthetic default prompt" }, max_document_bytes: 65536 });
      const problem = (message) => Response.json({ message }, { status: 503 });
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== "/__byok-api__/api/settings/cursor-prompts") return prior(input, init);
        const method = init?.method ?? "GET";
        if (method === "PUT") {
          f.settings = JSON.parse(String(init.body));
          f.writes.push(f.settings.modes.agent);
          return Promise.resolve(response(f.settings));
        }
        if (method !== "GET") return prior(input, init);
        const next = f.next;
        f.next = null;
        if (next === "current-error") {
          f.events.push("current-error");
          return Promise.resolve(problem("Synthetic current prompt read failed"));
        }
        if (next === "hold") {
          f.events.push("held");
          return new Promise(resolve => {
            f.release = (step) => {
              f.events.push(step);
              f.release = null;
              if (step === "inactive-error") resolve(problem("Synthetic inactive prompt read failed"));
              else if (step === "stale-content") resolve(response(cloneSettings("Synthetic older content")));
              else resolve(response(f.settings));
            };
          });
        }
        f.events.push("fresh");
        return Promise.resolve(response(f.settings));
      };
    });
    await returnToSettings();
    await open.waitFor();
  }

  const cases = [];
  await setup();
  await holdOpen();
  check(!await dialog.isVisible(), "No editor before the first usable response");
  await release("normal-delayed");
  await dialog.waitFor();
  check(await field.inputValue() === "Synthetic canonical content", "A slow response on the same page must still open the editor");
  await field.fill("Synthetic discard this draft");
  await cancel();
  check((await state()).writes.length === 0, "Cancel must write nothing");
  await open.click();
  await dialog.waitFor();
  check(await field.inputValue() === "Synthetic canonical content", "Reopening after Cancel must restore confirmed text");
  await cancel();
  cases.push("staying in Settings: normal slow open and Cancel without a write");

  await setup();
  await holdOpen();
  await away();
  const focusBeforeRelease = await page.evaluate(() => document.activeElement?.getAttribute("href"));
  await release("stale-content");
  await complete();
  const focusAfterRelease = await page.evaluate(() => document.activeElement?.getAttribute("href"));
  const wrongRouteDialog = await dialog.isVisible();
  const wrongRouteFocus = wrongRouteDialog && await dialog.evaluate(element => element.contains(document.activeElement));
  check(new URL(page.url()).hash === "#/harness/cursor" && (await state()).writes.length === 0, "This test must stay on Cursor and write nothing");
  if (wrongRouteDialog) await cancel();
  const inactiveSuccessSafe = !wrongRouteDialog && !wrongRouteFocus && focusAfterRelease === focusBeforeRelease;
  if (inactiveSuccessSafe) cases.push("a successful read from the inactive page neither opens a dialog nor steals focus");

  await setup();
  await holdOpen();
  await away();
  await returnToSettings();
  let reopenSafe = false;
  const canReopen = await open.waitFor({ timeout: 1450 }).then(() => open.isEnabled(), () => false);
  if (canReopen) {
    await open.click();
    await dialog.waitFor();
    check(await field.inputValue() === "Synthetic canonical content", "Explicit re-open must use the new request");
    const typed = "Synthetic new editor draft survives";
    await field.fill(typed);
    await release("stale-content");
    await complete();
    reopenSafe = await dialog.isVisible() && await field.inputValue() === typed && (await state()).writes.length === 0;
    if (reopenSafe) {
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await closed();
      check(JSON.stringify((await state()).writes) === JSON.stringify([typed]), "Explicit Save must send exactly one current draft");
      await open.click();
      await dialog.waitFor();
      check(await field.inputValue() === typed, "Confirmed save must be visible in the next editor");
      await cancel();
      cases.push("return and edit before old response: keep new draft; one explicit save and re-open");
    } else if (await dialog.isVisible()) await cancel();
  } else {
    await release("stale-content");
    await complete();
    if (await dialog.isVisible()) await cancel();
  }

  await setup();
  await page.evaluate(() => { window.promptLifecycle.next = "current-error"; });
  await open.click();
  await page.getByText("Synthetic current prompt read failed", { exact: true }).first().waitFor();
  check(!await dialog.isVisible(), "A real current read error must not present an editor");
  await open.click();
  await dialog.waitFor();
  check(await field.inputValue() === "Synthetic canonical content", "Retry must successfully open with confirmed text");
  await cancel();
  check((await state()).writes.length === 0, "Current failure, retry, cancel do not write");
  cases.push("current 503 is shown normally and a retry can open");

  await setup();
  await holdOpen();
  await away();
  await release("inactive-error");
  await complete();
  const inactiveErrorRemainsQuiet = await page.getByText("Synthetic inactive prompt read failed", { exact: true }).count() === 0 &&
    !await dialog.isVisible() && (await state()).writes.length === 0;
  if (inactiveErrorRemainsQuiet) cases.push("an inactive old 503 neither opens a dialog nor shows an unrelated toast");
  return { passed: inactiveSuccessSafe && reopenSafe && inactiveErrorRemainsQuiet, syntheticOnly: true, cases,
    wrongRouteDialog, wrongRouteFocus, focusBeforeRelease, focusAfterRelease, canReopen, reopenSafe, inactiveErrorRemainsQuiet };
}
