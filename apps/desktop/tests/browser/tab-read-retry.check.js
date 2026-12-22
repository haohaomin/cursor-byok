// Run with the actual production frontend served through synthetic outer routes.
// The fixture reads TAB settings only, and returns no configured address.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const check = (valid, label) => { if (!valid) throw new Error(label); };
  const equal = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected),
    label + ": " + JSON.stringify(actual) + " != " + JSON.stringify(expected));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "The harness must intercept the loopback origin");
  check(["baseline", "candidate"].includes(mode), "Unknown expected test result");

  const entry = new URL("/__byok-api__/#/settings", origin);
  const endpoint = "/__byok-api__/api/settings/tab";
  const matches = (url) => url.origin === origin && url.pathname === endpoint;
  const create = createPage ?? (() => page.context().newPage());
  const allPages = [], gates = [], mutations = [], extraReads = [];
  const diagnostics = "Synthetic TAB settings read refused";
  const labels = {
    "zh-CN": { card: "TAB 设置", edit: "编辑", unavailable: "来源不可用", loading: "加载中…", retry: "重试", direct: "直连" },
    "en-US": { card: "TAB settings", edit: "Edit", unavailable: "Source unavailable", loading: "Loading…", retry: "Retry", direct: "Direct" },
  };
  const defer = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  const awaitFrames = (tab) => tab.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));

  async function open(locale, statuses) {
    const tab = await create(locale);
    allPages.push(tab);
    const replies = statuses.map((status) => {
      const gate = { status, seen: defer(), release: defer() };
      gates.push(gate);
      return gate;
    });
    const requests = [];
    await tab.addInitScript((value) => localStorage.setItem("cursor-byok.locale", value), locale);
    await tab.route(matches, async (route) => {
      const method = route.request().method();
      if (method !== "GET") {
        mutations.push(method);
        return route.abort();
      }
      const next = replies[requests.length];
      if (!next) {
        extraReads.push(locale);
        return route.fulfill({ status: 503, json: { message: diagnostics } });
      }
      requests.push(next.status);
      next.seen.resolve();
      await next.release.promise;
      return route.fulfill({ status: next.status,
        json: next.status === 200 ? { mode: "direct", address: "" } : { message: diagnostics } });
    });
    const first = tab.waitForRequest((r) => matches(new URL(r.url())) && r.method() === "GET");
    await tab.goto(entry.href);
    await first;
    const names = labels[locale];
    const card = tab.getByText(names.card, { exact: true }).locator("xpath=ancestor::section[1]");
    const find = (label) => card.getByText(label, { exact: true });
    await card.waitFor();
    return { tab, card, requests, names, replies, loading: find(names.loading), failure: find(names.unavailable),
      direct: find(names.direct), retry: card.getByRole("button", { name: names.retry, exact: true }),
      edit: card.getByRole("button", { name: names.edit, exact: true }) };
  }
  const reply = (ui) => ui.tab.waitForResponse((r) => matches(new URL(r.url())) && r.request().method() === "GET");
  async function finish(ui, index) {
    const seen = reply(ui);
    ui.replies[index].release.resolve();
    equal((await seen).status(), ui.replies[index].status, "Intercepted TAB response status");
  }
  async function loading(ui) {
    await ui.loading.waitFor();
    equal(await ui.retry.count(), 0, "No retry control whilst pending");
    equal(await ui.edit.isDisabled(), true, "Read has not confirmed any editable preferences");
    if (mode === "candidate")
      equal(await ui.loading.getAttribute("role"), "status", "Pending state status is accessible");
  }
  async function failure(ui) {
    await ui.failure.waitFor();
    equal(await ui.failure.getAttribute("role"), "status", "Failure state status is accessible");
    equal(await ui.loading.count(), 0, "A settled failure should not still claim it is loading");
    equal(await ui.retry.isEnabled(), true, "Failure exposes explicit GET-only recovery");
    equal(await ui.edit.count(), 0, "Unknown configuration cannot be edited");
  }
  async function direct(ui) {
    await ui.direct.waitFor();
    equal(await ui.edit.isEnabled(), true, "Confirmed direct configuration has its usual Edit action");
    equal(await ui.retry.count(), 0, "No retry control after confirmed success");
    equal(await ui.loading.count(), 0, "Confirmed success is not loading");
    equal(await ui.card.getByRole("textbox").count(), 0, "No editing or TAB address in this test");
  }
  async function nav(ui, label, hash) {
    await ui.tab.getByRole("link", { name: label, exact: true }).click();
    await ui.tab.waitForURL((url) => url.hash === hash);
    await ui.card.waitFor({ state: hash === "#/settings" ? "visible" : "hidden" });
    await awaitFrames(ui.tab);
  }
  async function globalRefresh(ui) {
    const response = ui.tab.waitForResponse((r) => r.request().method() === "GET" &&
      new URL(r.url()).pathname === "/__byok-api__/api/overview");
    await ui.tab.getByRole("button", { name: "刷新", exact: true }).click();
    equal((await response).status(), 200, "Existing unrelated global refresh completed");
    await ui.tab.getByRole("button", { name: "刷新", exact: true, disabled: false }).waitFor();
    await awaitFrames(ui.tab);
  }
  async function retry(ui, index, rapid = false) {
    const requested = ui.tab.waitForRequest((r) => matches(new URL(r.url())) && r.method() === "GET");
    if (rapid) await ui.retry.evaluate((element) => { element.click(); element.click(); element.click(); });
    else await ui.retry.click();
    await requested;
    await ui.replies[index].seen.promise;
    await loading(ui);
    await awaitFrames(ui.tab);
    equal(ui.requests.length, index + 1, "One GET for one retry action even under rapid repeated activation");
  }

  try {
    const slow = await open("zh-CN", [200]);
    await loading(slow);
    await finish(slow, 0);
    await direct(slow);
    equal(slow.requests, [200], "Normal slow first read only");
    await slow.tab.close();

    const failed = await open("zh-CN", mode === "baseline" ? [503, 200] : [503, 503, 200]);
    await loading(failed);
    await finish(failed, 0);
    await failed.tab.getByText(diagnostics, { exact: true }).waitFor();
    if (mode === "baseline") {
      await loading(failed);
      await globalRefresh(failed);
      await nav(failed, "数据概览", "#/");
      await nav(failed, "系统设置", "#/settings");
      await loading(failed);
      equal(failed.requests, [503], "Older UI did not retry a settled failure through top refresh or return");
      const reloaded = reply(failed);
      await failed.tab.reload();
      await failed.replies[1].seen.promise;
      failed.replies[1].release.resolve();
      equal((await reloaded).status(), 200, "Actual document reload recovers the old card");
      await direct(failed);
    } else {
      await failure(failed);
      await globalRefresh(failed);
      await nav(failed, "数据概览", "#/");
      await nav(failed, "系统设置", "#/settings");
      await failure(failed);
      equal(failed.requests, [503], "Top refresh and kept-alive return do not silently start a retry");
      await retry(failed, 1, true);
      await nav(failed, "数据概览", "#/");
      await nav(failed, "系统设置", "#/settings");
      await loading(failed);
      equal(failed.requests, [503, 503], "Returning during retry does not send a parallel read");
      await finish(failed, 1);
      await failure(failed);
      equal(failed.requests, [503, 503], "A second failure becomes retryable without a loop");
      await retry(failed, 2);
      await nav(failed, "数据概览", "#/");
      await finish(failed, 2);
      await nav(failed, "系统设置", "#/settings");
      await direct(failed);
      equal(failed.requests, [503, 503, 200], "Only explicit retry requests and confirmed direct restore original UI");
    }
    await failed.tab.close();

    if (mode === "candidate") {
      const english = await open("en-US", [503, 200]);
      await loading(english);
      await finish(english, 0);
      await failure(english);
      await retry(english, 1);
      await finish(english, 1);
      await direct(english);
      await english.tab.close();
    }
    equal(mutations, [], "No request attempts to write any TAB setting");
    equal(extraReads, [], "No unexpected extra TAB read");
    return { passed: true, mode, slowFirstRead: true, firstFailureReads: failed.requests,
      sawFailureInsteadOfLoading: mode === "candidate", localRetryOnly: mode === "candidate",
      warmedDirectWithEmptyAddress: true, reusedEnglishLabels: mode === "candidate", writeAttempts: 0 };
  } finally {
    for (const item of gates) item.release.resolve();
    await Promise.all(allPages.filter((tab) => !tab.isClosed()).map((tab) => tab.close()));
  }
}
