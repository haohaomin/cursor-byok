async (page) => {
  // Existing model-system-prompt.html#/harness/cursor supplies the real console and synthetic catalog.
  const add = page.getByRole("button", { name: "添加模型", exact: true }).last();
  await add.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    const fixture = window.batchModelFixture = { next: [], writes: [] };
    window.fetch = (input, init) => {
      const raw = input instanceof Request ? input.url : String(input);
      const path = new URL(raw, location.href).pathname;
      if (init?.method === "POST" && path.endsWith("/api/models/discover")) {
        return Promise.resolve(Response.json({ models: fixture.next }));
      }
      if (init?.method === "POST" && path.endsWith("/api/models")) {
        const { models } = JSON.parse(String(init.body));
        if (models.some(m => "manualBatchIds" in m)) throw Error("Selection leaked into saved model");
        fixture.writes.push(models.map(m => m.model_id));
        return Promise.resolve(Response.json(models.map((m, i) => ({ ...m, model_hash: "batch-fixture-" + i })), { status: 201 }));
      }
      return original(input, init);
    };
  });
  const dialog = page.getByRole("dialog", { name: "添加模型", exact: true });
  const url = dialog.getByPlaceholder("https://api.openai.com", { exact: true });
  const key = dialog.getByPlaceholder("sk-xxxxxx");
  const batch = dialog.getByRole("button", { name: /^批量添加 \d+ 个模型$/ });
  const picker = dialog.getByRole("button", { name: /^筛选项：选择要添加的模型/ });
  const states = [];
  const open = async () => {
    await add.click(); await url.fill("https://catalog.example.invalid"); await key.fill("local-fixture");
  };
  const refresh = async values => {
    await page.evaluate(values => { window.batchModelFixture.next = values; }, values);
    await dialog.getByRole("button", { name: "获取模型", exact: true }).click();
    const combo = dialog.getByRole("combobox", { expanded: true });
    if (!values.length) {
      await batch.waitFor({ state: "detached" });
      if (await combo.count()) throw Error("Expanded model picker without a catalog");
      return;
    }
    await combo.waitFor(); await combo.press("Escape");
  };
  const count = async (stage, expected) => {
    const actual = Number((await batch.innerText()).match(/\d+/)[0]);
    states.push({ stage, expected, actual, disabled: await batch.isDisabled() });
  };
  await open();
  await refresh(["keep", "drop", "old"]);
  await count("initial", 3);
  await picker.click();
  const menu = page.getByRole("listbox", { name: "选择要添加的模型" });
  await menu.getByRole("option", { name: "drop", exact: true }).click();
  await menu.getByRole("option", { name: "old", exact: true }).click();
  await picker.click();
  await count("picked one", 1);
  await refresh(["old", "drop", "keep"]); await count("same catalog reordered", 1);
  await refresh(["new", "keep", "drop"]); await count("fresh and removed entries", 1);
  await refresh(["drop", "new"]); await count("selected ID no longer available", 0);
  await refresh(["new", "keep", "drop"]); await count("previously picked ID returns", 1);
  await batch.click(); await dialog.waitFor({ state: "hidden" });
  await open(); await refresh(["one", "two"]); await count("new editor", 2);
  await refresh(["two", "one", "three"]); await count("untouched default follows catalog", 3);
  await dialog.getByRole("button", { name: /^清除选择要添加的模型筛选$/ }).click();
  await refresh(["two", "extra"]); await count("explicitly cleared", 0);
  await refresh([]);
  if (await batch.count()) throw Error("Batch action present without a catalog");
  await refresh(["two", "extra"]); await count("cleared choice survives a temporarily empty catalog", 0);
  await url.fill("https://other.example.invalid");
  await refresh(["fresh-a", "fresh-b"]); await count("new endpoint", 2);
  await dialog.getByRole("button", { name: /^清除选择要添加的模型筛选$/ }).click();
  await count("cleared before credential change", 0);
  await key.fill("different-local-fixture");
  await batch.waitFor({ state: "detached" });
  await refresh(["fresh-a", "fresh-b"]); await count("new credential, same model IDs", 2);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  const writes = await page.evaluate(() => window.batchModelFixture.writes);
  if (states.some(s => s.actual !== s.expected || s.disabled !== (s.expected === 0)) || JSON.stringify(writes) !== '[["keep"]]') {
    throw Error(JSON.stringify({ states, writes }));
  }
  return { states, writes };
}
