async page => {
  const check = (ok, text) => { if (!ok) throw new Error(text); };
  const title = "搜索子代理";
  const switchLabel = "为 Explore 自动选择单价更低的模型";
  const loadFailure = "Synthetic Explore read temporarily failed";
  const inactiveFailure = "Synthetic older Explore read replied after navigation";
  const writeFailure = "Synthetic Explore write failed";
  const card = page.locator("section > header").filter({ has: page.getByText(title, { exact: true }) }).locator("xpath=..");
  const toggle = card.getByRole("switch", { name: switchLabel, exact: true });
  const retry = card.getByRole("button", { name: "重试", exact: true });
  const sidebarSettings = page.getByRole("link", { name: "系统设置", exact: true });
  const sidebarCursor = page.getByRole("link", { name: /^Cursor/ });
  const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const ready = (bool) => page.waitForFunction(({ switchLabel, bool }) => {
    const node = [...document.querySelectorAll('button[role="switch"]')].find(button => button.getAttribute("aria-label") === switchLabel);
    return node && !node.disabled && (bool === undefined || node.getAttribute("aria-checked") === String(bool));
  }, { switchLabel, bool });
  const snapshot = () => page.evaluate(() => {
    const f = window.exploreRecovery;
    return { gets: f.gets, puts: f.puts, persisted: f.persisted };
  });
  const held = () => page.waitForFunction(() => Boolean(window.exploreRecovery.release));
  const release = (value) => page.evaluate(value => window.exploreRecovery.release(value), value);
  const away = async () => { await sidebarCursor.click(); await page.waitForURL(u => u.hash === "#/harness/cursor"); await flush(); };
  const back = async () => { await sidebarSettings.click(); await page.waitForURL(u => u.hash === "#/settings"); await flush(); };
  let scenario = 0;
  async function setup(plans, persisted = true) {
    const entry = new URL(page.url());
    entry.searchParams.set("explore-recovery-case", String(++scenario));
    entry.hash = "/harness/cursor";
    await page.goto(entry.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(({ plans, persisted, loadFailure, inactiveFailure, writeFailure }) => {
      const prior = window.fetch;
      const f = window.exploreRecovery = { plans, persisted, gets: [], puts: [], release: null };
      const failure = message => Response.json({ message }, { status: 503 });
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== "/__byok-api__/api/settings/cheaper-explore") return prior(input, init);
        const method = init?.method ?? "GET";
        if (method === "GET") {
          const next = f.plans.shift() ?? "normal";
          if (next === "error") {
            f.gets.push(503);
            return Promise.resolve(failure(loadFailure));
          }
          if (next === "hold") {
            f.gets.push("pending");
            return new Promise(resolve => {
              f.release = value => {
                f.release = null;
                f.gets[f.gets.indexOf("pending")] = value === "error" ? 503 : 200;
                resolve(value === "error" ? failure(inactiveFailure) : Response.json(value));
              };
            });
          }
          f.gets.push(200);
          return Promise.resolve(Response.json(f.persisted));
        }
        if (method === "PUT") {
          const value = JSON.parse(String(init.body));
          if (typeof value !== "boolean") throw new Error("the product API uses JSON boolean, not an object");
          const status = f.puts.length ? 200 : 503;
          f.puts.push({ status, value });
          if (status === 503) return Promise.resolve(failure(writeFailure));
          f.persisted = value;
          return Promise.resolve(Response.json(value));
        }
        return prior(input, init);
      };
    }, { plans, persisted, loadFailure, inactiveFailure, writeFailure });
    await back();
    await card.waitFor();
  }

  const cases = [];
  await setup(["error", "hold"], false);
  await page.getByText(loadFailure, { exact: true }).first().waitFor();
  const initialNoInventedOff = await toggle.count() === 0;
  const localRetry = await retry.isVisible() && await card.getByRole("alert").innerText() === loadFailure;
  let soleRepeatedRead = false;
  let confirmedOffVisible = false;
  if (localRetry) {
    await retry.evaluate(button => { button.click(); button.click(); });
    await held();
    await flush();
    const pending = await snapshot();
    soleRepeatedRead = JSON.stringify(pending.gets) === '[503,"pending"]' && await card.getByRole("status").isVisible() &&
      await card.getByRole("status").textContent() === "加载中…" && await toggle.count() === 0 &&
      pending.puts.length === 0;
    await release(false);
    await ready(false);
    const done = await snapshot();
    confirmedOffVisible = done.persisted === false && JSON.stringify(done.gets) === "[503,200]" && await retry.count() === 0;
    if (initialNoInventedOff && soleRepeatedRead && confirmedOffVisible) {
      cases.push("temporary read failure remains visibly unknown; repeated retry issues one new read; a real saved false is then selectable");
    }
  }

  await setup(["hold", "normal"], true);
  await held();
  await away();
  await release(false);
  await flush();
  await back();
  await ready(undefined);
  const returnAfterLateSuccess = await snapshot();
  const staleSuccessIgnored = JSON.stringify(returnAfterLateSuccess.gets) === "[200,200]" &&
    await toggle.getAttribute("aria-checked") === "true" && returnAfterLateSuccess.puts.length === 0;
  if (staleSuccessIgnored) cases.push("a late read success outside Settings cannot publish old false; reentry reads the confirmed true");

  await setup(["hold", "normal"], true);
  await held();
  await away();
  await release("error");
  await flush();
  const noCrossPageAlert = await page.getByText(inactiveFailure, { exact: true }).count() === 0;
  await back();
  let reentryResumed = false;
  if (noCrossPageAlert) {
    await ready(true);
    reentryResumed = JSON.stringify((await snapshot()).gets) === "[503,200]";
  }
  if (noCrossPageAlert && reentryResumed) cases.push("a late inactive failure does not toast on another page; Settings reentry finishes a new read");

  await setup(["normal"], true);
  await ready(true);
  await toggle.click();
  await page.getByText(writeFailure, { exact: true }).first().waitFor();
  await ready(true);
  const failed = await snapshot();
  check(failed.persisted === true && JSON.stringify(failed.puts) === '[{"status":503,"value":false}]',
    "a genuine write failure must leave the last confirmed state intact and send only once");
  await toggle.evaluate(button => { button.click(); button.click(); });
  await ready(false);
  await flush();
  const saved = await snapshot();
  const oneSuccessfulWrite = saved.persisted === false &&
    JSON.stringify(saved.puts) === '[{"status":503,"value":false},{"status":200,"value":false}]';
  if (oneSuccessfulWrite) cases.push("failed write preserves confirmed true; accepted retry writes false exactly once");

  return { passed: initialNoInventedOff && localRetry && soleRepeatedRead && confirmedOffVisible && staleSuccessIgnored &&
      noCrossPageAlert && reentryResumed && oneSuccessfulWrite,
    syntheticOnly: true, cases, initialNoInventedOff, localRetry, soleRepeatedRead, confirmedOffVisible, staleSuccessIgnored,
    returnAfterLateSuccess, noCrossPageAlert, reentryResumed, oneSuccessfulWrite, writes: saved.puts };
}
