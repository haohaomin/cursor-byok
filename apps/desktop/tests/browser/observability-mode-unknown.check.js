// Browser regression for standard production assets served by an intercepted fixture.
// Only GET replies are injected. Never click or change detailed logging.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const same = (a, b, reason) => check(JSON.stringify(a) === JSON.stringify(b),
    reason + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use only the host of fully intercepted synthetic routes");
  check(["baseline", "candidate"].includes(mode), "Unknown test expectation");

  const root = "/__byok-api__/";
  const api = root + "api";
  const overviewPath = api + "/overview";
  const detailedPath = api + "/settings/observability";
  const portPath = api + "/settings/ports";
  const commitPath = api + "/settings/commit";
  const matched = (url) => url.origin === origin && [overviewPath, detailedPath, portPath, commitPath].includes(url.pathname);
  const messages = {
    "zh-CN": "详细模式状态未确认，请刷新。",
    "en-US": "Detailed mode status is unconfirmed. Refresh to check.",
    "pt-BR": "O estado do modo detalhado ainda não foi confirmado. Atualize os dados para verificar.",
    "ru-RU": "Состояние подробного режима не подтверждено. Обновите данные, чтобы проверить.",
  };
  const overview = { metrics: { llm_calls: 0, successful_calls: 0, failed_calls: 0, token_usage: 0 },
    model_usage: [], token_usage_series: [], token_usage_granularity: "day" };
  const makePage = createPage ?? (() => page.context().newPage());
  const pages = [], attempts = [], gates = [];

  function gate() {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    const entry = { release, wait };
    gates.push(entry);
    return entry;
  }
  const pathIs = (request, path) => request.method() === "GET" && new URL(request.url()).pathname === path;

  async function open(returnedDetailed, { overviewFailure = false, detailFailure = false, locale = "zh-CN" } = {}) {
    const tab = await makePage(locale);
    pages.push(tab);
    const data = {
      overviewFailure, detailFailure, returnedDetailed,
      withheld: overviewFailure ? gate() : null,
      ports: { proxy_port: 32100, service_port: 32200 },
      seen: [],
    };
    await tab.addInitScript((locale) => localStorage.setItem("cursor-byok.locale", locale), locale);
    await tab.route(matched, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET") {
        attempts.push(request.method() + " " + path);
        return route.abort();
      }
      if (path === detailedPath) {
        const status = data.detailFailure ? 503 : 200;
        data.seen.push({ path, status });
        return route.fulfill({ status, json: data.detailFailure
          ? { message: "Synthetic observation preference unavailable" }
          : { detailed: data.returnedDetailed } });
      }
      if (path === overviewPath) {
        const failure = data.overviewFailure;
        if (failure && data.withheld) await data.withheld.wait;
        data.seen.push({ path, status: failure ? 503 : 200 });
        return route.fulfill({ status: failure ? 503 : 200,
          json: failure ? { message: "Synthetic unrelated overview unavailable" } : overview });
      }
      if (path === portPath) return route.fulfill({ json: data.ports });
      // Supply an already matching fictional commit locale, so the unrelated
      // Commit card has no reason to attempt its automatic language-only save.
      return route.fulfill({ json: { model_id: "", prompt: "", default_prompt: "FIXTURE-PLACEHOLDER",
        prompt_locale: locale === "zh-CN" ? "zh-CN" : "en-US" } });
    });
    const detail = tab.waitForResponse((r) => pathIs(r.request(), detailedPath));
    const port = tab.waitForResponse((r) => pathIs(r.request(), portPath));
    const entry = new URL(root, origin); entry.hash = "#/settings";
    await tab.goto(entry.href);
    const received = await detail;
    same(received.status(), detailFailure ? 503 : 200, "Synthetic preference read status");
    if (!detailFailure) same(await received.json(), { detailed: returnedDetailed }, "Injected read only");
    same(await (await port).json(), data.ports, "Received unrelated synthetic port value");
    const card = tab.getByText("调用观测", { exact: true }).locator("xpath=ancestor::section[1]");
    if (locale === "zh-CN") await card.waitFor();
    return {
      tab, data, card,
      checkbox: card.getByRole("checkbox", { name: "详细模式", exact: true }),
      refresh: tab.getByRole("button", { name: "刷新", exact: true }),
      ports: tab.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]"),
      status: tab.getByText(messages[locale], { exact: true }),
    };
  }

  async function state(ui) {
    if (!await ui.checkbox.count()) return null;
    return { checked: await ui.checkbox.isChecked(), enabled: await ui.checkbox.isEnabled() };
  }
  const settled = (ui) => ui.tab.getByRole("button", { name: "刷新", exact: true, disabled: false }).waitFor();
  async function releaseOverview(ui) {
    const reply = ui.tab.waitForResponse((r) => pathIs(r.request(), overviewPath));
    ui.data.withheld.release();
    same((await reply).status(), 503, "Unrelated overview rejected after observation value arrived");
  }
  async function refresh(ui, fail) {
    ui.data.overviewFailure = fail;
    const detail = ui.tab.waitForResponse((r) => pathIs(r.request(), detailedPath));
    const summary = ui.tab.waitForResponse((r) => pathIs(r.request(), overviewPath));
    await ui.refresh.click(); // Read-only refresh, never the detailed-mode checkbox.
    same((await summary).status(), fail ? 503 : 200, "Synthetic overview read");
    same(await (await detail).json(), { detailed: ui.data.returnedDetailed }, "Synthetic observation read");
    await settled(ui);
    return state(ui);
  }
  async function unknown(ui) {
    await ui.status.waitFor();
    same(await ui.status.getAttribute("role"), "status", "The unknown state has accessible status semantics");
    same(await ui.status.locator("xpath=ancestor::section[1]").getByRole("checkbox").count(), 0,
      "An unknown preference must not expose an actionable checkbox");
  }

  const on = { checked: true, enabled: true };
  const off = { checked: false, enabled: true };
  try {
    const cold = await open(true, { overviewFailure: true });
    same(await cold.refresh.isDisabled(), true, "Overview is actually pending");
    same(cold.data.seen, [{ path: detailedPath, status: 200 }], "Detailed response arrives first");
    if (mode === "baseline") same(await state(cold), off, "Old form looked off even while cold");
    else {
      const pending = cold.card.getByText("正在加载…", { exact: true });
      await pending.waitFor();
      same(await pending.getAttribute("role"), "status", "Cold loading state notice");
      same(await cold.checkbox.count(), 0, "Cold pending preference has no input");
    }
    same(await cold.ports.getByText("32200", { exact: true }).count(), 0, "Pending refresh must not publish individual reads");
    await releaseOverview(cold);
    await settled(cold);
    const afterFailure = await state(cold);
    if (mode === "baseline") same(afterFailure, off, "Old form mistook an unknown preference for OFF");
    else { await unknown(cold); same(afterFailure, null, "New cold state is unknown"); }
    same(await cold.ports.getByText("32200", { exact: true }).count(), 0, "Failed refresh must remain atomic");
    same(await refresh(cold, false), on, "A fully confirmed read can display returned on");
    await cold.ports.getByText("32200", { exact: true }).waitFor();
    cold.data.ports = { proxy_port: 32100, service_port: 32201 };
    same(await refresh(cold, true), on, "Unrelated later failure must retain confirmed on");
    await cold.ports.getByText("32200", { exact: true }).waitFor();
    same(await cold.ports.getByText("32201", { exact: true }).count(), 0, "A later failure may not partially publish a port read");
    await cold.tab.close();

    const offUi = await open(false);
    await settled(offUi);
    same(await state(offUi), off, "Actually confirmed off is still actionable");
    same(await refresh(offUi, true), off, "Unrelated later failure must retain confirmed off");
    await offUi.tab.close();

    const testedLocales = ["zh-CN"];
    if (mode === "candidate") {
      const primaryFailure = await open(true, { detailFailure: true });
      await settled(primaryFailure);
      await unknown(primaryFailure);
      await primaryFailure.tab.close();
      for (const locale of ["en-US", "pt-BR", "ru-RU"]) {
        const ui = await open(true, { overviewFailure: true, locale });
        await releaseOverview(ui);
        await unknown(ui);
        testedLocales.push(locale);
        await ui.tab.close();
      }
    }
    same(attempts, [], "The proof must not attempt any settings or logging write");
    return { passed: true, mode, coldAfterFailedAggregate: afterFailure, recoveredOn: true,
      warmConfirmedBothStatesPreserved: true, portReadsRemainAtomic: true, testedLocales,
      readOnly: true, writesAttempted: attempts.length };
  } finally {
    gates.forEach((entry) => entry.release());
    await Promise.all(pages.filter((tab) => !tab.isClosed()).map((tab) => tab.close()));
  }
}
