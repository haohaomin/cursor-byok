async page => {
  // Run against an isolated BYOK console. Never install a CA or talk to a provider.
  const base = new URL("/__byok-api__/#/harness/cursor", page.url());
  if (base.hostname !== "127.0.0.1") throw new Error("Use a local test console");
  const context = await page.context().browser().newContext({ locale: "zh-CN" });
  try {
    const editor = await context.newPage();
    editor.setDefaultTimeout(5000);
    await editor.route("**/api/harness/cursor/status", route => route.fulfill({
      json: { platform: "macos", ca: "ready", configured_models: 0, enabled_models: 0,
        integration: "disabled", settings_applied: false, proxy_url: null, ca_install_command: null },
    }));
    await editor.goto(base.href);
    const add = editor.getByRole("button", { name: "添加模型", exact: true }).last();
    await add.click();
    // Simulate a discovery handler that finishes even after the client aborts.
    await editor.evaluate(() => {
      const original = window.fetch.bind(window);
      window.discoveries = [];
      window.fetch = (input, init) => {
        if (!String(input).endsWith("/api/models/discover")) return original(input, init);
        return new Promise(resolve => window.discoveries.push({
          signal: init.signal,
          finish: () => resolve(Response.json({ models: ["first", "second"] })),
        }));
      };
    });
    const dialog = editor.getByRole("dialog");
    const url = dialog.getByPlaceholder("https://api.openai.com", { exact: true });
    const key = dialog.getByPlaceholder("sk-xxxxxx");
    const fetchModels = dialog.getByRole("button", { name: "获取模型", exact: true });
    const batch = dialog.getByRole("button", { name: "批量添加 2 个模型" });
    const finish = async index => editor.evaluate(async i => {
      const request = window.discoveries[i];
      request.finish();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return request.signal?.aborted;
    }, index);
    await url.fill("https://a.example.test");
    await key.fill("synthetic-a");
    await fetchModels.click();
    await finish(0);
    await batch.waitFor();
    await dialog.getByPlaceholder("例如：主力模型").fill("Label");
    if (!await batch.isVisible()) throw new Error("Label change lost the selection");
    await url.fill("https://b.example.test");
    if (await batch.count()) throw new Error("Previous endpoint remained selectable");
    await fetchModels.click();
    await key.fill("synthetic-b");
    if (!await finish(1) || await batch.count()) throw new Error("Previous key repopulated the list");
    await fetchModels.click();
    await editor.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await add.click();
    if (!await finish(2) || await batch.count()) throw new Error("Old result escaped its editor");
    // Exercise the real form without persisting any input to the console.
    const saved = [];
    await editor.route("**/api/models", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const { models } = route.request().postDataJSON();
      saved.push(models.map(m => [m.model_id, m.display_name, m.tooltip_data]));
      await route.fulfill({ status: 201, json: models });
    });
    const id = dialog.getByPlaceholder("gpt-5", { exact: true });
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    const prepare = async () => {
      await url.fill("https://test.example.test");
      await key.fill("synthetic");
    };
    const checkSave = async (button, expected) => {
      await button.click();
      await dialog.waitFor({ state: "hidden" });
      if (JSON.stringify(saved.shift()) !== JSON.stringify(expected)) throw new Error("Incorrect saved model labels");
    };
    await prepare();
    await id.pressSequentially("deepseek-chat");
    await checkSave(save, [["deepseek-chat", "deepseek-chat", "deepseek-chat"]]);
    await add.click();
    await prepare();
    await dialog.getByPlaceholder("例如：主力模型").fill("My model");
    await dialog.getByPlaceholder("请输入模型备注").fill("My note");
    await fetchModels.click();
    await finish(3);
    await editor.getByText("second", { exact: true }).first().click();
    await checkSave(save, [["second", "My model", "My note"]]);
    await add.click();
    await prepare();
    await fetchModels.click();
    await finish(4);
    await editor.getByText("first", { exact: true }).first().click();
    await checkSave(batch, [["first", "first", "first"], ["second", "second", "second"]]);
    return ["label unchanged", "address switch", "key switch", "close and reopen",
      "full typed model ID", "custom labels", "per-model batch defaults"];
  } finally {
    await context.close();
  }
}
