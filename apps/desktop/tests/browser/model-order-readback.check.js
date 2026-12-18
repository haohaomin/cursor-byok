// Real browser on the channels fixture. All model names and API replies are synthetic.
async page => {
  const detailed = () => page.evaluate(async () => {
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    return appStore.getSnapshot().detailed;
  });
  const row = name => page.getByRole("button", { name: "上移模型 Fixture model " + name, exact: true });
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  const order = () => page.locator("[data-cursor-model-focus]").evaluateAll(els => els.map(el => el.getAttribute("data-cursor-model-focus")));
  const snapshot = () => page.evaluate(() => ({
    requested: window.orderFixture.requests.map(x => [...x]),
    authority: window.channelFixture.models.map(x => x.model_hash),
    replies: [...window.orderFixture.replies],
  }));

  async function setup(scenario) {
    await page.goto(new URL("/__byok-api__/tests/browser/channels.html?orderReadback=" + scenario + "#/harness/cursor", page.url()).href);
    await page.getByRole("button", { name: "新建渠道", exact: true }).waitFor();
    await page.evaluate(() => {
      const fixture = window.channelFixture;
      const seed = fixture.models[0];
      const sow = (letter, index) => ({ ...seed, model_hash: "fixture-" + letter, model_id: "synthetic-" + letter, display_name: "Fixture model " + letter, type: "openai", base_url: "http://fixture.invalid", api_key: "", custom_headers: {}, sort_order: index + 1 });
      fixture.models = [sow("A", 0), sow("B", 1)];
      const state = window.orderFixture = {
        requests: [], replies: [], release: null, detailed: false,
        simulateIndependentCatalog: () => {
          fixture.models.push(sow("C", 2));
          state.detailed = true;
        },
      };
      const previous = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        if (url.pathname === "/__byok-api__/api/settings/observability" && (init?.method ?? "GET") === "GET") {
          return Response.json({detailed: state.detailed});
        }
        if (url.pathname !== "/__byok-api__/api/models/order" || init?.method !== "PUT") return previous(input, init);
        const hashes = JSON.parse(String(init.body)).model_hashes;
        state.requests.push(hashes);
        const success = await new Promise(resolve => { state.release = resolve; });
        state.release = null;
        const existing = fixture.models.map(x => x.model_hash);
        if (hashes.length !== existing.length || hashes.some(x => !existing.includes(x))) {
          state.replies.push(400);
          return Response.json({code: "invalid_argument", message: "model configuration changed; refresh and try sorting again"}, {status: 400});
        }
        if (!success) {
          state.replies.push(503);
          return Response.json({code: "unavailable", message: "Fixture model order unavailable"}, {status: 503});
        }
        fixture.models = hashes.map((hash, i) => ({...fixture.models.find(x => x.model_hash === hash), sort_order: i + 1}));
        state.replies.push(200);
        return Response.json(fixture.models);
      };
    });
    await refresh.click();
    await row("B").waitFor();
    if (!(await row("B").isEnabled())) throw new Error("initial control fixture not ready");
    const original = await order();
    await row("B").click();
    await page.waitForFunction(() => window.orderFixture.release !== null);
    const optimistic = await order();
    return {original, optimistic};
  }

  async function waitDone() {
    await page.waitForFunction(() => [...document.querySelectorAll("button")].find(e => e.getAttribute("aria-label") === "上移模型 Fixture model A")?.disabled === false
      || [...document.querySelectorAll("button")].find(e => e.getAttribute("aria-label") === "上移模型 Fixture model B")?.disabled === false);
  }
  const release = value => page.evaluate(value => window.orderFixture.release(value), value);

  const normalSuccess = await setup("success");
  await release(true);
  await waitDone();
  normalSuccess.end = await order();
  normalSuccess.snapshot = await snapshot();

  const normalFailure = await setup("failure");
  await release(false);
  await page.getByText("Fixture model order unavailable", {exact:true}).waitFor();
  await waitDone();
  normalFailure.end = await order();
  normalFailure.snapshot = await snapshot();

  const conflict = await setup("authoritative-read-before-rejected-order");
  conflict.normalRefreshUsableWhileOrdering = await refresh.isEnabled();
  conflict.detailedBeforeRefresh = await detailed();
  await page.evaluate(() => window.orderFixture.simulateIndependentCatalog());
  await refresh.click();
  await row("C").waitFor();
  conflict.independentlyRefreshed = await order();
  conflict.detailedAfterRefresh = await detailed();
  await release(true);
  await page.getByText("model configuration changed; refresh and try sorting again", {exact:true}).waitFor();
  await waitDone();
  conflict.afterRejection = await order();
  conflict.detailedAfterRejection = await detailed();
  conflict.snapshot = await snapshot();
  // Allow the negative run to finish its recovery/retry control as well.
  conflict.hadToRecover = !(await row("C").count());
  if (conflict.hadToRecover) {
    await refresh.click();
    await row("C").waitFor();
  }
  conflict.recovered = await order();
  await row("B").click();
  await page.waitForFunction(() => window.orderFixture.release !== null);
  await release(true);
  await waitDone();
  conflict.afterExplicitRetry = await order();
  conflict.retrySnapshot = await snapshot();

  const ab = "fixture-A,fixture-B", ba = "fixture-B,fixture-A", abc = ab + ",fixture-C", bac = ba + ",fixture-C";
  const cases = {
    normalRequests: [normalSuccess, normalFailure, conflict].every(x => x.original.join() === ab && x.optimistic.join() === ba
          && x.snapshot.requested.length === 1 && x.snapshot.requested[0].join() === ba),
    confirmedSuccess: normalSuccess.end.join() === ba && normalSuccess.snapshot.authority.join() === ba && normalSuccess.snapshot.replies.join() === "200",
    unrefreshedFailureReverts: normalFailure.end.join() === ab && normalFailure.snapshot.authority.join() === ab && normalFailure.snapshot.replies.join() === "503",
    parallelReadConfirmed: conflict.normalRefreshUsableWhileOrdering && conflict.independentlyRefreshed.join() === abc
      && conflict.snapshot.authority.join() === abc && conflict.snapshot.replies.join() === "400",
    refreshedCatalogPreserved: conflict.afterRejection.join() === abc && !conflict.hadToRecover,
    independentSettingPreserved: !conflict.detailedBeforeRefresh && conflict.detailedAfterRefresh && conflict.detailedAfterRejection,
    explicitRetry: conflict.recovered.join() === abc && conflict.afterExplicitRetry.join() === bac
      && conflict.retrySnapshot.requested.length === 2 && conflict.retrySnapshot.requested[1].join() === bac
      && conflict.retrySnapshot.authority.join() === bac && conflict.retrySnapshot.replies.join() === "400,200",
  };
  return {passed: Object.values(cases).every(Boolean), cases, normalSuccess, normalFailure, conflict,
    boundary: "Chrome real exact R24 React/store, synthetic local management replies. No native write, certificate, account, model calls, or persistence."};
}
