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
  return { rows, saved };
}
