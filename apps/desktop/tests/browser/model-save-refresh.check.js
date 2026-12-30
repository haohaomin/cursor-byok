async page => {
  const check = (condition, why) => { if (!condition) throw new Error(why); };
  const originalName = "Synthetic JSON fixture model";
  const channelName = "Synthetic fixture channel";
  const row = label => page.getByText(label, { exact: true }).locator("xpath=..");
  const edit = label => row(label).getByRole("button", { name: "编辑", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "编辑模型", exact: true });
  const name = modal.getByRole("textbox", { name: "显示名称", exact: true });
  const save = modal.getByRole("button", { name: "保存", exact: true });
  const channel = page.getByRole("button", { name: channelName + " · 1", exact: true });
  const observe = () => page.evaluate(() => {
    const fx = window.modelSaveProbe;
    return { hash: fx.model.model_hash, name: fx.model.display_name, writes: fx.writes,
      freshModelsReturned: fx.freshModelsReturned, overviewFailures: fx.overviewFailures };
  });

  // Origin: tests/browser/model-json-drafts.html#/harness/cursor with its in-memory API.
  async function arm(mode) {
    await page.getByText(originalName, { exact: true }).waitFor();
    await page.evaluate(async ({ mode, channelName }) => {
      const demo = window.fetch;
      const original = window.modelJsonDraftFixture.model;
      const fx = window.modelSaveProbe = {
        model: structuredClone(original), writes: [], freshModelsReturned: 0,
        overviewFailures: 0, holdNextRead: false, releaseOldRead: null, oldRefreshFinished: false,
      };
      const prefix = "/__byok-api__/api";
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method || "GET";
        if (url.pathname === prefix + "/models" && method === "GET") {
          const models = [fx.model];
          if (fx.holdNextRead) {
            fx.holdNextRead = false;
            return new Promise(resolve => { fx.releaseOldRead = () => resolve(Response.json(models)); });
          }
          if (fx.model.model_hash !== original.model_hash) fx.freshModelsReturned++;
          return Promise.resolve(Response.json(models));
        }
        if (url.pathname === prefix + "/channels" && method === "GET") {
          const { type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers } = original;
          return Promise.resolve(Response.json({
            selection: { mode: "channel", channel_id: "fixture-channel" },
            channels: [{ id: "fixture-channel", name: channelName, sort_order: 1, type, base_url, use_full_url,
              api_key, openai_endpoint, custom_headers_enabled, custom_headers, model_hashes: [fx.model.model_hash] }],
          }));
        }
        if (url.pathname === prefix + "/overview" && method === "GET"
          && mode === "overview-fails" && fx.model.model_hash !== original.model_hash) {
          fx.overviewFailures++;
          return Promise.resolve(Response.json({ message: "Synthetic statistics temporarily unavailable" }, { status: 503 }));
        }
        if (url.pathname.startsWith(prefix + "/models/") && method === "PUT") {
          const id = decodeURIComponent(url.pathname.slice((prefix + "/models/").length));
          const body = JSON.parse(String(init.body));
          if (mode === "save-fails-once" && fx.writes.length === 0) {
            fx.writes.push({ id, status: 503 });
            return Promise.resolve(Response.json({ message: "Synthetic model save temporarily unavailable" }, { status: 503 }));
          }
          if (id !== fx.model.model_hash) {
            fx.writes.push({ id, status: 404 });
            return Promise.resolve(Response.json({ message: "Synthetic model no longer exists" }, { status: 404 }));
          }
          fx.model = { ...fx.model, ...body, model_hash: "fixture-confirmed-model-" + fx.writes.length };
          fx.writes.push({ id, status: 200 });
          return Promise.resolve(Response.json(fx.model));
        }
        return demo(input, init);
      };
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refresh();
      if (mode === "overview-fails") {
        fx.holdNextRead = true;
        void appStore.refresh().finally(() => { fx.oldRefreshFinished = true; });
      }
    }, { mode, channelName });
    await channel.waitFor();
  }

  await arm("save-fails-once");
  await edit(originalName);
  await name.fill("Synthetic retry succeeded");
  await save.click();
  await page.getByRole("status").getByText("Synthetic model save temporarily unavailable", { exact: true }).waitFor();
  await modal.getByRole("alert").getByText("Synthetic model save temporarily unavailable", { exact: true }).waitFor();
  check(await modal.isVisible() && (await name.inputValue()) === "Synthetic retry succeeded"
    && (await observe()).name === originalName, "True write failure discarded the user's draft");
  await save.click();
  await modal.waitFor({ state: "hidden" });
  await page.getByText("Synthetic retry succeeded", { exact: true }).waitFor();
  check((await observe()).writes.map(entry => entry.status).join(",") === "503,200", "Retry failed");

  await page.reload();
  await arm("overview-fails");
  await page.waitForFunction(() => Boolean(window.modelSaveProbe.releaseOldRead));
  const beforeHash = (await observe()).hash;
  const confirmedName = "Synthetic confirmed rename";
  await edit(originalName);
  await name.fill(confirmedName);
  await save.click();
  await page.getByText("Synthetic statistics temporarily unavailable", { exact: true }).waitFor();
  await modal.waitFor({ state: "hidden" });
  const after = await observe();
  check(after.writes[0].status === 200 && after.writes[0].id === beforeHash
    && after.name === confirmedName && after.hash !== beforeHash && after.freshModelsReturned > 0
    && after.overviewFailures > 0, "Fixture did not observe a confirmed rename with failed statistics refresh");
  try {
    await page.getByText(confirmedName, { exact: true }).waitFor({ timeout: 3000 });
  } catch {
    throw new Error("A confirmed model rename did not reach the list when only statistics failed");
  } finally {
    await page.evaluate(() => window.modelSaveProbe.releaseOldRead());
  }
  await page.waitForFunction(() => window.modelSaveProbe.oldRefreshFinished);
  await channel.waitFor();
  check(await page.getByText(confirmedName, { exact: true }).isVisible()
    && await page.getByText(originalName, { exact: true }).count() === 0, "Older read replaced the confirmed rekey");

  await edit(confirmedName);
  check(await name.inputValue() === confirmedName, "Next edit did not use the returned model");
  await name.fill("Synthetic second edit");
  await save.click();
  await modal.waitFor({ state: "hidden" });
  await page.getByText("Synthetic second edit", { exact: true }).waitFor();
  await channel.waitFor();
  const twice = await observe();
  check(twice.writes.length === 2 && twice.writes[1].id === after.hash && twice.writes[1].status === 200,
    "The next edit sent the original model hash again");
  return { passed: true, scenarios: [
    "write failure retains draft and retries", "confirmed model appears despite unrelated overview failure",
    "older read does not revert confirmed model or channel membership", "second edit uses confirmed model ID",
  ] };
}
