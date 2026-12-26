async (page) => {
  // model-system-prompt.html#/harness/cursor uses a synthetic management API.
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型" });
  const input = dialog.getByRole("textbox", { name: /^服务器地址/ });
  const chip = dialog.getByRole("button", { name: "智谱 GLM", exact: true });
  const url = "https://open.bigmodel.cn/api/anthropic";
  await input.fill("https://example.invalid");
  const inactive = await chip.getAttribute("class");
  await input.fill(url);
  const active = await chip.getAttribute("class");
  if (active === inactive) throw Error("Expected a distinct highlight for the exact preset endpoint");
  const rows = [];
  for (const [raw, expected] of [
    [url, true], [url + "/", true], [" " + url, true], [url + "  ", true],
    ["\u00a0" + url + "/  ", true], [url + "/other", false], [url + "?v=2", false],
  ]) {
    await input.fill(raw);
    rows.push({ raw, expected, highlighted: (await chip.getAttribute("class")) === active });
  }
  await input.fill(" " + url + "  ");
  const model = dialog.getByRole("combobox");
  await model.fill("glm-");
  await page.getByRole("option", { name: "glm-5.2", exact: true }).click();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const saved = await page.evaluate(() => {
    const body = window.modelPromptFixture.saves.at(-1);
    return { url: body?.base_url, model: body?.model_id, writes: window.modelPromptFixture.saves.length };
  });
  if (rows.some(row => row.expected !== row.highlighted) || saved.url !== url || saved.model !== "glm-5.2" || saved.writes !== 1) {
    throw Error(JSON.stringify({ rows, saved }));
  }
  await page.getByRole("button", { name: "添加模型", exact: true }).last().click();
  const add = page.getByRole("dialog", { name: "添加模型", exact: true });
  const address = add.getByRole("textbox", { name: /^服务器地址/ });
  const key = add.getByPlaceholder("sk-xxxxxx");
  const option = add.getByRole("combobox");
  const button = name => add.getByRole("button", { name, exact: true });
  const moonshot = "https://api.moonshot.cn";
  const coding = "https://api.kimi.com/coding";
  const labels = new Set();
  for (const [origin, name, id] of [
    [moonshot, "Moonshot Kimi API", "kimi-k3"], [coding, "Kimi Code", "k3"],
  ]) {
    await address.fill(origin);
    const highlighted = await button(name).getAttribute("class");
    await address.fill(" " + origin + "/v1/ ");
    if (await button(name).getAttribute("class") !== highlighted) throw Error("Unrecognized versioned endpoint " + origin);
    await option.fill(id.slice(0, -1));
    await page.getByRole("option", { name: id, exact: true }).click();
    await key.fill("fixture-key");
    await button(name).click();
    if (await key.inputValue() !== "fixture-key" || await option.inputValue() !== id) throw Error("Wrong key or model for " + origin);
    await button("请求协议").getByText("Chat Completions API", { exact: true }).waitFor();
    labels.add(await add.getByRole("textbox", { name: /^显示名称/ }).inputValue());
  }
  if (labels.size !== 2) throw Error("Kimi Code and public API are indistinguishable in the model list");
  await button("请求协议").click();
  await page.getByRole("option", { name: "Responses API", exact: true }).click();
  await address.fill(coding + "/v1");
  for (const type of ["Anthropic", "OpenAI"]) {
    await button("模型类型").click();
    await page.getByRole("option", { name: type, exact: true }).click();
  }
  await button("请求协议").getByText("Responses API", { exact: true }).waitFor();
  for (const raw of [coding + "/v1", moonshot + "/v2", moonshot + "/v1/v1", moonshot + "/v1?q=1",
    moonshot + ".invalid/v1", moonshot + "@other.invalid/v1"]) {
    await address.fill(raw);
    await key.fill("must-clear");
    await button("Moonshot Kimi API").click();
    if (await key.inputValue()) throw Error("Carried an unrelated key from " + raw);
  }
  await button("取消").click();
  return { passed: true, rows, saved };
}
