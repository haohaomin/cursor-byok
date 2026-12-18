async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const channelId = "fixture-move-channel";
  const channelName = "Synthetic move destination";
  const firstId = "fixture-move-first";
  const firstName = "Synthetic first selected model";
  const secondId = "fixture-move-second";
  const secondName = "Synthetic second selected model";
  const dialog = page.getByRole("dialog", { name: "移动模型", exact: true });
  const move = dialog.getByRole("button", { name: "移动", exact: true });
  const models = dialog.getByRole("button", { name: /筛选项：选择模型/ });
  const scope = dialog.getByRole("button", { name: "目标渠道", exact: true });
  const unavailable = dialog.getByRole("status").getByText("模型不可用", { exact: true });
  const checkState = () => page.evaluate(() => {
    const f = window.moveProbe;
    return { requests: f.requests, members: window.channelFixture.catalog.channels[0].model_hashes };
  });
  const destinationCount = n => page.getByRole("button", { name: channelName + " · " + n, exact: true });

  await page.getByText("Standalone", { exact: true }).waitFor();
  await page.evaluate(async ({ channelId, channelName, firstId, firstName, secondId, secondName }) => {
    const previousFetch = window.fetch;
    const underlying = window.channelFixture;
    const original = underlying.models[0];
    underlying.models = [
      { ...original, model_hash: firstId, model_id: firstId, display_name: firstName },
      { ...original, model_hash: secondId, model_id: secondId, display_name: secondName, sort_order: original.sort_order + 1 },
    ];
    const { type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers } = original;
    underlying.catalog = { selection: { mode: "all" },
      channels: [{ id: channelId, name: channelName, sort_order: 1, type, base_url, use_full_url, api_key, openai_endpoint,
        custom_headers_enabled, custom_headers, model_hashes: [], created_at_ms: 1, updated_at_ms: 1 }] };
    const f = window.moveProbe = { requests: [], failModelRead: false, lastRemoved: null };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === "/__byok-api__/api/models" && (init?.method ?? "GET") === "GET" && f.failModelRead) {
        return Promise.resolve(Response.json({ message: "Synthetic catalog unavailable" }, { status: 503 }));
      }
      if (url.pathname !== "/__byok-api__/api/channels/move-models" || init?.method !== "POST") return previousFetch(input, init);
      const body = JSON.parse(String(init.body));
      const invalid = body.model_hashes.some(id => !underlying.models.some(model => model.model_hash === id));
      f.requests.push({ ids: body.model_hashes, destination: body.channel_id, status: invalid ? 404 : 200 });
      if (invalid) return Promise.resolve(Response.json({ message: "Synthetic model no longer exists" }, { status: 404 }));
      return previousFetch(input, init);
    };
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refresh();
    // Another normal manager view has already deleted this synthetic record.
    f.deleteThenRead = async (id, failRead) => {
      f.failModelRead = failRead;
      f.lastRemoved = underlying.models.find(model => model.model_hash === id);
      underlying.models = underlying.models.filter(m => m.model_hash !== id);
      underlying.catalog.channels = underlying.catalog.channels.map(channel =>
        ({ ...channel, model_hashes: channel.model_hashes.filter(hash => hash !== id) }));
      await appStore.refresh();
    };
    f.readNormally = async () => { f.failModelRead = false; await appStore.refresh(); };
    f.restoreLast = async () => {
      underlying.models = [...underlying.models, f.lastRemoved];
      await appStore.refresh();
    };
  }, { channelId, channelName, firstId, firstName, secondId, secondName });

  await destinationCount(0).waitFor();
  const openMove = async () => {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "移动模型", exact: true }).click();
    await dialog.waitFor();
  };
  const clearSummary = "筛选项：选择模型，未选择模型";
  const option = name => page.getByRole("option", { name, exact: true });
  await openMove();
  check(await models.getAttribute("aria-label") === clearSummary && await move.isDisabled(),
    "An empty move cannot say All or enable a submit that silently does nothing");
  await scope.click();
  await option(channelName).click();
  check(await move.isDisabled() && (await checkState()).requests.length === 0, "Choosing a destination cannot create a source selection");

  await models.click();
  await option(firstName).click();
  await option(secondName).click();
  await page.keyboard.press("Escape");
  check((await models.getAttribute("aria-label")).includes("已选 2 项"), "Could not select two valid sources");

  await page.evaluate(id => window.moveProbe.deleteThenRead(id, true), firstId);
  check((await models.getAttribute("aria-label")).includes("已选 2 项") && await unavailable.count() === 0,
    "An unavailable catalog read cannot by itself prove any model was removed");
  await models.click();
  await option(firstName).waitFor();
  await option(secondName).waitFor();
  await page.keyboard.press("Escape");

  await page.evaluate(() => window.moveProbe.readNormally());
  await unavailable.waitFor();
  check((await models.getAttribute("aria-label")).includes("已选 1 项") && await move.isEnabled()
    && (await checkState()).requests.length === 0, "A confirmed read should prune only the lost source, warn, and not auto-submit");
  await models.click();
  await option(secondName).waitFor();
  check(await option(firstName).count() === 0 && await option(secondName).getAttribute("aria-selected") === "true",
    "The visible selection did not retain exactly the remaining model");
  await page.keyboard.press("Escape");

  const rejected = await page.evaluate(async ({ channelId, firstId, secondId }) => {
    const response = await fetch("/__byok-api__/api/channels/move-models", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel_id: channelId, model_hashes: [firstId, secondId] }),
    });
    return response.status;
  }, { channelId, firstId, secondId });
  check(rejected === 404 && (await checkState()).members.length === 0,
    "An explicit mixed stale/valid request must still fail atomically");

  await move.click();
  await dialog.waitFor({ state: "hidden" });
  await destinationCount(1).waitFor();
  const moved = await checkState();
  check(moved.requests.map(r => r.status).join(",") === "404,200" && moved.requests[1].ids.join(",") === secondId &&
    moved.members.join(",") === secondId, "Explicit submit should move the remaining selection and nothing else");

  await openMove();
  await models.click();
  await option(secondName).click();
  await page.keyboard.press("Escape");
  await page.evaluate(id => window.moveProbe.deleteThenRead(id, false), secondId);
  await unavailable.waitFor();
  check(await models.getAttribute("aria-label") === clearSummary && await move.isDisabled(), "Losing all sources must disable submit");
  await page.evaluate(() => window.moveProbe.restoreLast());
  check(await models.getAttribute("aria-label") === clearSummary && await move.isDisabled() &&
    (await checkState()).requests.length === 2, "Reappearing records must not silently restore previously invalid selections");

  return { passed: true, syntheticOnly: true, scenarios: [
    "empty selection is explicit and cannot silently submit",
    "failed read leaves last-known options; authoritative refresh prunes only the invalid source and warns without a write",
    "intentional submission with stale ID fails atomically; manual move sends only the displayed valid source",
    "losing all sources disables Move; restoring the ID does not reselect it",
  ] };
}
