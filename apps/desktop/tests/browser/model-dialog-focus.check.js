async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const startName = "Synthetic JSON fixture model";
  const savedName = "Synthetic re-keyed model";
  const oldHash = "fixture-model-json-drafts";
  const newHash = "fixture-renamed-model-focus";
  const channelId = "fixture-collapsed-focus-channel";
  const channelName = "Synthetic collapsed focus destination";
  const modelText = name => page.getByText(name, { exact: true });
  const editorButton = name => modelText(name).locator("xpath=..").getByRole("button", { name: "编辑", exact: true });
  const preciseRenamedEdit = modelText("fixture-model").locator("xpath=..").getByRole("button", { name: "编辑", exact: true });
  const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
  const title = dialog.getByRole("textbox", { name: "显示名称", exact: true });
  const notes = dialog.getByRole("textbox", { name: /^备注/ });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  const toolbar = page.locator('button[aria-label="添加模型"]');
  const state = () => page.evaluate(() => ({ saved: window.modelJsonDraftFixture.model.model_hash,
    requests: window.modelFocusWitness.requests }));
  async function setup(hidden) {
    await modelText(startName).waitFor();
    await page.evaluate(async ({ oldHash, newHash, hidden, channelId, channelName }) => {
      const demo = window.fetch;
      const fixture = window.modelJsonDraftFixture;
      const f = window.modelFocusWitness = { requests: [], failNext: false, another: null };
      const source = fixture.model;
      const { type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers } = source;
      const channel = { id: channelId, name: channelName, sort_order: 1, type, base_url, use_full_url, api_key, openai_endpoint,
        custom_headers_enabled, custom_headers, model_hashes: [], created_at_ms: 1, updated_at_ms: 1 };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.pathname === "/__byok-api__/api/models") {
          return Promise.resolve(Response.json(f.another ? [fixture.model, f.another] : [fixture.model]));
        }
        if (hidden && method === "GET" && url.pathname === "/__byok-api__/api/channels") {
          return Promise.resolve(Response.json({ channels: [channel], selection: { mode: "all" } }));
        }
        if (method === "PUT" && url.pathname === "/__byok-api__/api/models/" + oldHash) {
          const old = fixture.model;
          const next = JSON.parse(String(init.body));
          if (f.failNext) {
            f.failNext = false;
            f.requests.push({ status: 503 });
            return Promise.resolve(Response.json({ message: "Synthetic model save failed" }, { status: 503 }));
          }
          const rename = next.display_name !== old.display_name;
          fixture.model = { ...old, ...next, model_hash: rename ? newHash : oldHash };
          if (rename && hidden) channel.model_hashes = [newHash];
          if (rename && !hidden) {
            f.another = { ...fixture.model, model_id: "fixture-other-with-same-label", model_hash: "fixture-other-focus-hash" };
          }
          f.requests.push({ status: 200, rename });
          return Promise.resolve(Response.json(fixture.model));
        }
        return demo(input, init);
      };
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refresh();
    }, { oldHash, newHash, hidden, channelId, channelName });
  }
  async function open() {
    await editorButton(startName).focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
  }
  async function closeAndWait() {
    await dialog.waitFor({ state: "hidden" });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const hasFocus = locator => locator.evaluate(node => node === document.activeElement);

  const cases = [];
  await setup(false);
  await open();
  await title.fill("Synthetic cancelled rename");
  await page.keyboard.press("Escape");
  await closeAndWait();
  check(await hasFocus(editorButton(startName)) && (await state()).requests.length === 0, "Cancel lost a still-usable opener");

  cases.push("keyboard cancel restores the same edit button and performs no write");

  await open();
  await notes.fill("Synthetic saved notes only");
  await save.click();
  await closeAndWait();
  check((await state()).saved === oldHash && await hasFocus(editorButton(startName)), "Same-hash save should retain the original focus");

  cases.push("same-ID save (notes only) restores the original edit button");

  await open();
  await page.evaluate(() => { window.modelFocusWitness.failNext = true; });
  await title.fill("Synthetic rejected draft");
  await save.click();
  await page.getByText("Synthetic model save failed", { exact: true }).first().waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await dialog.isVisible() && await dialog.evaluate(element => element.contains(document.activeElement)) && await title.inputValue() === "Synthetic rejected draft" && (await state()).saved === oldHash,
    "Failed save must leave the original model and editable draft intact");
  await page.keyboard.press("Escape");
  await closeAndWait();
  check(await hasFocus(editorButton(startName)), "Dismissing a failed edit should return to that edit button");

  cases.push("failed save leaves focus in the dialog, preserves draft, and Escape restores original focus");

  await open();
  await title.fill(savedName);
  await save.click();
  await closeAndWait();
  await preciseRenamedEdit.waitFor();
  check((await state()).saved === newHash && await modelText(savedName).count() === 2,
    "The fixture must precondition the visible saved row and duplicate label");
  const rekeyFocus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 260));
  const visibleExact = await hasFocus(preciseRenamedEdit);
  if (visibleExact) cases.push("changed ID focuses the saved row rather than another model with the same label");

  await page.reload();
  await setup(true);
  const group = page.getByRole("button", { name: channelName + " · 0", exact: true });
  await group.click();
  check(await group.getAttribute("aria-expanded") === "false", "Fixture failed to collapse the destination");
  await open();
  await title.fill(savedName);
  await save.click();
  await closeAndWait();
  const collapsed = page.getByRole("button", { name: channelName + " · 1", exact: true });
  await collapsed.waitFor();
  check((await state()).saved === newHash && await collapsed.getAttribute("aria-expanded") === "false" &&
    await modelText(savedName).count() === 0, "The new row must actually be hidden by the collapsed channel");
  const collapsedFocus = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 260));
  const fallbackExact = await hasFocus(toolbar);
  if (fallbackExact) cases.push("hidden changed ID falls back to the visible Add model button");

  await page.reload();
  await setup(true);
  await group.click();
  await open();
  const tabIndexBefore = await toolbar.getAttribute("tabindex");
  await toolbar.evaluate(element => { element.style.transform = "translateY(-200vh)"; });
  await title.fill(savedName);
  await save.click();
  await closeAndWait();
  await collapsed.waitFor();
  check((await state()).saved === newHash && !(await hasFocus(toolbar)) &&
      await toolbar.getAttribute("tabindex") === tabIndexBefore,
    "An out-of-viewport Add model control must not receive focus or change tabindex");
  cases.push("out-of-viewport fallback keeps existing tabindex and does not take focus");
  return { passed: visibleExact && fallbackExact, syntheticOnly: true, rekeyFocus, collapsedFocus, cases };

}
