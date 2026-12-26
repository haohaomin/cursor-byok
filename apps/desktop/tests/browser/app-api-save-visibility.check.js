async (page, { origin, firstStatus, scenario } = {}) => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const fixtureOrigin = new URL(origin ?? page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(fixtureOrigin), "Use only a loopback fixture origin with synthetic outer routes");
  check([undefined, "away", "pending"].includes(scenario), "Unknown fixture scenario");
  check([undefined, 200, 503].includes(firstStatus), "Unsupported fixture receipt");
  // Production invocation requires an outer mock for startup reads; without
  // origin the existing browser demo supplies them. This page mocks its own
  // closed App API preference exclusively, including every submitted body.
  const endpoint = "/__byok-api__/api/settings/app-api";
  const fixture = new URL(origin ? "/__byok-api__/" : "/__byok-api__/tests/browser/model-json-drafts.html", fixtureOrigin);
  const matches = (url) => url.origin === fixtureOrigin && url.pathname === endpoint;
  const card = page.getByText("应用 API", { exact: true }).locator("xpath=ancestor::section[1]");
  const method = card.getByRole("button", { name: "应用 API 验证方式", exact: true });
  const spinner = card.getByRole("button", { name: "保存中…", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const bearer = "Authorization: Bearer";
  const alternative = "X-Api-Key";
  const indicated = () => method.locator(":scope > span > span").textContent();
  const editable = () => method.locator("xpath=self::button[not(@disabled)]");
  let f;
  await page.addInitScript(() => { window.fixtureClosedApiOriginalFetch = window.fetch.bind(window); });
  const handle = async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      const snapshot = f.saved;
      f.reads.push(snapshot.auth_method);
      if (f.readGate) await f.readGate;
      return route.fulfill({ json: snapshot });
    }
    check(request.method() === "PUT", "Unexpected operation on a proof-only settings route");
    const next = request.postDataJSON();
    check(Object.keys(next).sort().join("|") === "auth_method|auth_required|enabled" &&
      next.enabled === false && next.auth_required === false && ["bearer", "x_api_key"].includes(next.auth_method),
      "The fixture may only save a synthetic choice while closed and without credentials");
    const index = f.writes.length, status = index === 0 ? f.firstStatus : 200;
    f.writes.push({ value: next.auth_method, status });
    if (index === 0) await new Promise((resolve) => { f.finish = resolve; });
    if (status === 200) f.saved = { ...next, has_api_key: false };
    return route.fulfill({ status, json: status === 200 ? f.saved : { message: "Fixture App API save failed" } });
  };
  await page.route(matches, handle);
  const nav = async (name, hash) => {
    await page.getByRole("link", { name, exact: true }).click();
    await page.waitForURL((url) => url.hash === hash);
  };
  const away = async () => {
    await nav("数据概览", "#/");
    await card.waitFor({ state: "hidden" });
    await page.waitForTimeout(420);
  };
  const back = async () => {
    await nav("系统设置", "#/settings");
    await card.waitFor();
  };
  async function choose(label) {
    await method.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    check(await indicated() === label, "The synthetic unsaved choice must be visible");
  }
  async function start(id, status) {
    f = { saved: { enabled: false, auth_required: false, auth_method: "bearer", has_api_key: false },
      reads: [], writes: [], firstStatus: status, finish: null };
    const entry = new URL(fixture.href);
    entry.searchParams.set("closedAppApiVisibility", id);
    entry.hash = origin ? "#/" : "#/harness/cursor";
    await page.goto(entry.href);
    await page.getByRole("link", { name: "系统设置", exact: true }).waitFor();
    await page.evaluate(({ endpoint }) => {
      const demo = window.fetch;
      const native = window.fixtureClosedApiOriginalFetch;
      window.fixtureClosedAppApiParsed = [];
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== endpoint) return demo(input, init);
        // Playwright intercepts this exact route before any real connection.
        const response = await native(input, init);
        if ((init?.method ?? "GET") === "PUT") {
          for (const reader of ["json", "text"]) {
            const parse = response[reader].bind(response);
            response[reader] = async () => {
              const data = await parse();
              window.fixtureClosedAppApiParsed.push(response.status);
              return data;
            };
          }
        }
        return response;
      };
    }, { endpoint });
    await back();
    await editable().waitFor();
    check(await indicated() === bearer, "Fixture starts at its confirmed initial preference");
    await choose(alternative);
    await save.evaluate((el) => { el.click(); el.click(); });
    await spinner.waitFor();
    for (let i = 0; i < 100 && f.finish === null; i++) await page.waitForTimeout(20);
    check(typeof f.finish === "function" && f.writes.length === 1 && await method.isDisabled(), "Duplicate submits must remain blocked");
  }
  async function finish() {
    f.finish();
    await page.waitForFunction(() => window.fixtureClosedAppApiParsed.length === 1);
    await page.waitForTimeout(310);
  }
  async function unlocked(reason) {
    try { await editable().waitFor({ timeout: 4000 }); }
    catch (cause) { throw new Error(reason, { cause }); }
    check(await spinner.count() === 0, "No completed save can continue to show a spinner");
    for (const label of ["开启应用 API", "要求密钥验证"])
      check(await card.getByRole("switch", { name: label, exact: true }).getAttribute("aria-checked") === "false",
        "The simulated interface and its validation settings must remain off");
  }

  const awayStatuses = scenario === "pending" ? [] : firstStatus === undefined ? [200, 503] : [firstStatus];
  const results = [];
  try {
    for (const status of awayStatuses) {
      await start("away-" + status, status);
      await away();
      await finish();
      check(new URL(page.url()).hash === "#/", "The response body must be read while away");
      await back();
      await unlocked("A settled away response still locks the App API form");
      const confirmed = status === 200 ? "x_api_key" : "bearer";
      check(f.reads.at(-1) === confirmed && await indicated() === (status === 200 ? alternative : bearer),
        "Return must paint the confirmed fixture value");
      await choose(status === 200 ? bearer : alternative);
      await save.click();
      await page.waitForFunction(() => window.fixtureClosedAppApiParsed.length === 2);
      await unlocked("The next ordinary save must be usable");
      results.push({ status, rereadConfirmed: true, unlocked: true, laterSaveUsable: true });
    }

    const pendingReadbacks = [];
    if (scenario !== "away") {
      for (const order of ["read-first", "write-first"]) {
        await start("return-before-reply-" + order, 200);
        await away();
        if (order === "write-first") f.readGate = new Promise(resolve => { f.releaseRead = resolve; });
        const readComplete = page.waitForResponse(response => matches(new URL(response.url())) &&
          response.request().method() === "GET").then(response => response.finished());
        await back();
        await spinner.waitFor();
        check(await method.isDisabled() && f.writes.length === 1, "An outstanding request must keep the form locked");
        if (order === "read-first") await readComplete;
        else {
          // The pre-write snapshot is captured, but its delivery is held until after the PUT.
          for (let i = 0; i < 100 && f.reads.length < 2; i++) await page.waitForTimeout(20);
          check(f.reads.length >= 2 && f.reads.at(-1) === "bearer", "Expected the return visit to capture the old value");
        }
        await finish();
        f.releaseRead?.();
        await readComplete;
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        await unlocked("A reply received after return must release the lock");
        pendingReadbacks.push({ order, displayed: await indicated(), saved: f.saved.auth_method,
          clean: await save.isDisabled(), writes: f.writes.length });
      }
      check(pendingReadbacks.every(x => x.displayed === alternative && x.saved === "x_api_key" && x.clean && x.writes === 1),
        "The return read must not revert a confirmed save: " + JSON.stringify(pendingReadbacks));
    }
    return { passed: true, results, pendingStayedLocked: scenario !== "away",
      duplicateSubmitBlocked: true, fixtureClosedNoKeys: true, pendingReadbacks };
  } finally {
    f?.finish?.();
    f?.releaseRead?.();
    await page.unroute(matches, handle);
  }
}
