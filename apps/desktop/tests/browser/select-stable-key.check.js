async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const all = "全部 API 模型";
  const none = "不发布 API 模型";
  const last = "Synthetic temporarily last channel";
  const middle = "Synthetic intended middle channel";
  const following = "Synthetic unrelated following channel";
  const trigger = page.getByRole("button", { name: "发布到 Cursor 的 API 模型", exact: true });
  const option = name => page.getByRole("option", { name, exact: true });
  const list = page.getByRole("listbox");
  const state = () => page.evaluate(() => ({ modelCount: window.channelFixture.models.length, selection: window.channelFixture.catalog.selection,
    writes: window.channelFixture.events.filter(event => event === "PUT /channels/selection") }));
  const observedErrors = [];
  page.on("pageerror", error => observedErrors.push(error.message));
  await page.getByText("Standalone", { exact: true }).waitFor();
  await page.evaluate(async ({ last, middle, following }) => {
    const fixture = window.channelFixture;
    const model = fixture.models[0];
    const { type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers } = model;
    const connection = { type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers };
    const first = { ...connection, id: "fixture-permanent-channel", name: "Synthetic unaffected channel",
      sort_order: 1, model_hashes: [model.model_hash], created_at_ms: 1, updated_at_ms: 1 };
    const changing = { ...connection, id: "fixture-removable-channel", name: last,
      sort_order: 2, model_hashes: [], created_at_ms: 1, updated_at_ms: 1 };
    fixture.catalog = { ...fixture.catalog, channels: [first, changing] };
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refresh();
    window.keyboardSelectProbe = {
      deleteLastInAnotherClientThenRead: async () => {
        fixture.catalog = { ...fixture.catalog, channels: [first] };
        await appStore.refresh();
      },
      prepareThree: async () => {
        fixture.catalog = { ...fixture.catalog, channels: [
          { ...first, model_hashes: [] },
          { ...changing, id: "fixture-middle-channel", name: middle, sort_order: 2 },
          { ...first, id: "fixture-following-channel", name: following, sort_order: 3 },
        ] };
        await appStore.refresh();
      },
      deletePrecedingInAnotherClient: async () => {
        fixture.catalog = { ...fixture.catalog, channels: fixture.catalog.channels.slice(1) };
        await appStore.refresh();
      },
    };
  }, { last, middle, following });
  await trigger.getByText(all, { exact: true }).waitFor();
  await trigger.click();
  await list.waitFor();
  await trigger.press("ArrowUp");
  await page.waitForFunction(name => [...document.querySelectorAll('[role="option"]')]
    .some(option => option.textContent.trim() === name && option.getAttribute("data-active") === "true"), last);

  await page.evaluate(() => window.keyboardSelectProbe.deleteLastInAnotherClientThenRead());
  check(await list.isVisible() && await option(last).count() === 0, "Fixture did not update this open selector from a fresh catalog read");
  check((await state()).selection.mode === "all" && (await state()).writes.length === 0, "Fixture unexpectedly changed the stored scope");
  await trigger.press("Enter");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(observedErrors.length === 0 && await list.isVisible() && (await state()).writes.length === 0
    && await trigger.getByText(all, { exact: true }).isVisible()
    && await trigger.evaluate(element => element === document.activeElement),
    "Enter after removal must neither crash nor submit an inactive value, and must keep focus");

  await trigger.press("Escape");
  await list.waitFor({ state: "hidden" });
  await trigger.click();
  await option(none).click();
  await trigger.getByText(none, { exact: true }).waitFor();
  const recovered = await state();
  check(recovered.selection.mode === "none" && recovered.writes.length === 1 && recovered.modelCount === 1,
    "A normal close/reopen click did not recover the intended selection");
  await page.evaluate(() => window.keyboardSelectProbe.prepareThree());
  await trigger.click();
  await option(middle).waitFor();
  await trigger.press("ArrowDown");
  await trigger.press("ArrowDown");
  await page.waitForFunction(name => [...document.querySelectorAll('[role="option"]')]
    .some(option => option.textContent.trim() === name && option.getAttribute("data-active") === "true"), middle);
  await page.evaluate(() => window.keyboardSelectProbe.deletePrecedingInAnotherClient());
  check(await option(middle).getAttribute("data-active") === "true" && await option(following).getAttribute("data-active") === null,
    "Removing a preceding option moved the highlight onto an unrelated value");
  await trigger.press("Enter");
  await trigger.getByText(middle, { exact: true }).waitFor();
  const shifted = await state();
  check(shifted.selection.mode === "channel" && shifted.selection.channel_id === "fixture-middle-channel" &&
    shifted.writes.length === 2 && !observedErrors.length, "Enter did not persist the original highlighted value");

  await page.goto(new URL("/__byok-api__/tests/browser/select-stable-key.html", page.url()).href);
  const generic = page.getByRole("button", { name: "Synthetic keyboard selector", exact: true });
  const duplicate = page.getByRole("option", { name: "Synthetic repeated label", exact: true });
  await generic.click();
  await generic.press("ArrowUp");
  check(await duplicate.nth(1).getAttribute("data-active") === "true", "Arrow up did not wrap from the selected initial value");
  await page.evaluate(() => window.selectStableKeyFixture.reorderLabels());
  await page.waitForFunction(() => window.selectStableKeyFixture.order[1] === "duplicate-right");
  check(await duplicate.nth(0).getAttribute("data-active") === "true" && await duplicate.nth(1).getAttribute("data-active") === null,
    "Reordering equal display labels changed the highlighted value");
  await generic.press("Enter");
  check((await page.evaluate(() => window.selectStableKeyFixture.writes.join(","))) === "duplicate-right",
    "Duplicate labels were selected by text or position instead of distinct value");
  await page.evaluate(() => window.selectStableKeyFixture.clearOptions());
  await page.waitForFunction(() => window.selectStableKeyFixture.order.length === 0);
  await generic.click();
  await generic.press("ArrowUp");
  await generic.press("ArrowDown");
  await generic.press("Enter");
  check((await page.evaluate(() => window.selectStableKeyFixture.writes.length)) === 1 && !observedErrors.length,
    "Using arrow keys or Enter with no options allowed a write or threw");
  await generic.press("Escape");
  check(await generic.getAttribute("aria-expanded") === "false" && await generic.evaluate(element => element === document.activeElement),
    "Escape should close the empty selector and leave focus on its trigger");

  return { passed: true, syntheticOnly: true, scenarios: [
    "removing the highlighted option keeps focus and makes Enter a harmless no-op",
    "Escape closes; reopening and normal selection write the selected value",
    "removing a preceding item keeps the intended channel and the subsequent Enter saves it",
    "duplicate labels keep identity by value; empty-list arrows/Enter/Escape do not write or throw",
  ] };
}
