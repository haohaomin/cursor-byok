async page => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const fixtureURL = new URL("/__byok-api__/tests/browser/model-json-drafts.html", page.url());
  const card = page.getByText("Cursor 官方生图", { exact: true }).locator("xpath=ancestor::section[1]");
  const keeper = card.getByRole("switch", { name: "在 BYOK 服务端保留原图", exact: true });
  const engine = card.getByRole("switch", { name: "在 BYOK 对话中使用官方生图", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const spinner = card.getByRole("button", { name: "保存中…", exact: true });
  const json = () => page.evaluate(() => {
    const f = window.fixtureImageSave;
    return { reads: [...f.reads], writes: [...f.writes], consumed: [...f.consumed], confirmed: f.confirmed.keep_originals };
  });
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const wakeNav = async (link, hash) => {
    await page.getByRole("link", { name: link, exact: true }).click();
    await page.waitForURL((url) => url.hash === hash);
  };
  const away = async () => {
    await wakeNav("数据概览", "#/");
    await card.waitFor({ state: "hidden" });
    await frames();
  };
  const back = async () => {
    await wakeNav("系统设置", "#/settings");
    await card.waitFor({ state: "visible" });
    await frames();
  };
  const unlocked = async (why) => {
    try { await keeper.locator("xpath=self::button[not(@disabled)]").waitFor({ timeout: 3500 }); }
    catch (cause) { throw new Error(why, { cause }); }
    check(await engine.getAttribute("aria-checked") === "false", "The generation feature must remain off");
    check(await spinner.count() === 0, "A completed save must not have a spinner");
  };
  const ready = () => keeper.locator("xpath=self::button[not(@disabled)]").waitFor();
  const expectChecked = async (expected) => {
    await keeper.locator('xpath=self::button[@aria-checked="' + expected + '"]').waitFor();
  };
  async function start(which, readFails = false) {
    const entry = new URL(fixtureURL.href);
    entry.searchParams.set("fixtureImageSave", which);
    entry.hash = "#/harness/cursor";
    await page.goto(entry.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(({ readFails }) => {
      const endpoint = "/__byok-api__/api/settings/image-generation";
      const prior = window.fetch;
      const f = window.fixtureImageSave = {
        confirmed: { enabled: false, output_directory: "assets", keep_originals: false },
        reads: [], writes: [], consumed: [], pending: {}, readFails,
        holdNext: false, nextStatus: 200,
      };
      const replies = (value, status, writeIndex) => {
        const r = Response.json(value, { status });
        for (const name of ["json", "text"]) {
          const consume = r[name].bind(r);
          r[name] = async () => {
            const body = await consume();
            f.consumed.push({ status, writeIndex });
            return body;
          };
        }
        return r;
      };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== endpoint) return prior(input, init);
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (method === "GET") {
          const status = f.readFails ? 503 : 200;
          f.readFails = false;
          f.reads.push({ status, keep: f.confirmed.keep_originals });
          return Promise.resolve(replies(status === 200 ? f.confirmed : { message: "Fixture image settings were not read" }, status, -1));
        }
        if (method !== "PUT") throw new Error("Only synthetic preferences may be read or saved");
        const next = JSON.parse(init.body);
        if (next.enabled !== false || next.output_directory !== "assets" || typeof next.keep_originals !== "boolean") {
          throw new Error("The fixture only changes an invented retention boolean while generation stays off");
        }
        const status = f.nextStatus;
        f.nextStatus = 200;
        const index = f.writes.length;
        f.writes.push({ status, keep: next.keep_originals });
        const reply = () => {
          if (status === 200) f.confirmed = next;
          return replies(status === 200 ? next : { message: "Fixture image settings save failed" }, status, index);
        };
        if (!f.holdNext) return Promise.resolve(reply());
        f.holdNext = false;
        return new Promise((resolve) => { f.pending[index] = () => { delete f.pending[index]; resolve(reply()); }; });
      };
    }, { readFails });
    await back();
  }

  async function hold(status, duplicate = false) {
    await ready();
    check(await engine.getAttribute("aria-checked") === "false", "Do not enable generation");
    await page.evaluate((status) => {
      window.fixtureImageSave.holdNext = true;
      window.fixtureImageSave.nextStatus = status;
    }, status);
    await keeper.click();
    if (duplicate) await save.evaluate((el) => { el.click(); el.click(); });
    else await save.click();
    await spinner.waitFor();
    await page.waitForFunction(() => Boolean(window.fixtureImageSave.pending[0]));
    check((await json()).writes.length === 1 && await keeper.isDisabled(), "Only one pending save and controls must lock");
  }

  async function finish(index = 0) {
    await page.evaluate((i) => window.fixtureImageSave.pending[i](), index);
    await page.waitForFunction((i) => window.fixtureImageSave.consumed.some((x) => x.writeIndex === i), index);
    await frames();
  }

  async function readBack(value, atLeast) {
    await page.waitForFunction(({ value, atLeast }) => {
      const reads = window.fixtureImageSave.consumed.filter((r) => r.writeIndex === -1);
      return reads.length >= atLeast && window.fixtureImageSave.reads.at(-1)?.keep === value;
    }, { value, atLeast });
    await expectChecked(value);
  }

  async function nextSave(value) {
    await keeper.click();
    await expectChecked(value);
    const index = (await json()).writes.length;
    await save.click();
    await page.waitForFunction((i) => window.fixtureImageSave.consumed.some((x) => x.writeIndex === i && x.status === 200), index);
    await unlocked("A normal follow-up save must clear its own lock");
    check((await json()).confirmed === value, "The confirmed fake server value must match the action");
  }

  await start("outside-success");
  await hold(200, true);
  await away();
  await finish();
  check(new URL(page.url()).hash === "#/", "The synthetic response must finish while away");
  await back();
  await readBack(true, 2);
  await unlocked("A completed away save still locks the confirmed image preference");
  await nextSave(false);

  await start("outside-failure");
  await hold(503);
  await away();
  await finish();
  await back();
  await readBack(false, 2);
  await unlocked("An away failure must leave the old confirmed value editable on return");
  await nextSave(true);

  await start("return-before-response");
  await hold(200);
  await away();
  await back();
  await spinner.waitFor();
  check(await keeper.isDisabled() && (await json()).reads.length === 1, "Returning while in flight must stay locked, with no competing read");
  await finish();
  await expectChecked(true);
  await unlocked("A save finishing after return must settle normally");
  await nextSave(false);

  await start("active-failure");
  await hold(503);
  await finish();
  await page.getByText("Fixture image settings save failed", { exact: true }).waitFor();
  await unlocked("An in-page failure must release the save lock");
  check(await save.isEnabled() && (await json()).confirmed === false, "A failed save preserves a retryable draft, not a fictitious confirmation");
  await save.click();
  await page.waitForFunction(() => window.fixtureImageSave.consumed.some((x) => x.writeIndex === 1 && x.status === 200));
  await unlocked("Retry must finish");
  check((await json()).confirmed === true, "An explicit in-page retry may confirm the draft");

  await start("pure-unsaved-navigation");
  await ready();
  await keeper.click();
  await away();
  await back();
  await readBack(false, 2);
  await unlocked("Returning without a save must render the last confirmation");
  check((await json()).writes.length === 0, "Leaving an unsaved edit must never write a preference");

  await start("initial-read-retry", true);
  const retry = card.getByRole("button", { name: "重试", exact: true });
  await retry.waitFor();
  check(await keeper.isDisabled() && await card.getByRole("alert").count() === 1, "Keep the existing fail-closed startup read and retry UI");
  await retry.click();
  await readBack(false, 2);
  await unlocked("The old first-read recovery must still unlock a confirmed card");
  check((await json()).writes.length === 0, "Read retry must not save any value");
  return { passed: true, away200Reopened: true, away503ConfirmedOldValue: true, stillPendingStayedLocked: true,
    duplicateSaveBlocked: true, active503Retryable: true, unsavedNavigationDidNotWrite: true, firstReadRetryPreserved: true };
}
