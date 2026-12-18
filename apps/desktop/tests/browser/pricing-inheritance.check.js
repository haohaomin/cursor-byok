// Run against a local Vite dev server; demo intercepts every management request.
async page => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  await page.goto(new URL("/__byok-api__/demo/index.html?locale=zh-CN#/settings", page.url()).href);
  const card = page.getByText("Token 定价", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const saveDraft = async () => { await save.click(); await edit.waitFor(); };
  const row = hash => card.getByText(hash, { exact: true }).locator("xpath=../..");
  const globalInput = label => card.getByRole("spinbutton", { name: label, exact: true });
  const rowInput = (hash, label) => row(hash).getByRole("spinbutton", { name: label, exact: true });
  const useGlobal = hash => row(hash).getByRole("button", { name: "使用全局单价", exact: true });
  const snapshot = () => page.evaluate(async () => {
    const get = key => fetch("/__byok-api__/api/" + key).then(response => response.json());
    return Promise.all([get("settings/pricing"), get("settings/model-pricing"), get("models")]);
  });
  const fields = [
    ["input_per_million", "输入价格（$/1M）", "输入"],
    ["output_per_million", "输出价格（$/1M）", "输出"],
    ["cache_read_per_million", "缓存读取价格（$/1M）", "缓存读取"],
    ["cache_write_per_million", "缓存写入价格（$/1M）", "缓存写入"],
  ];

  await edit.waitFor();
  const [originalGlobal, originalOverrides, models] = await snapshot();
  const custom = originalOverrides[0];
  const inherited = models.find(model => !originalOverrides.some(entry => entry.model_hash === model.model_hash));
  check(custom && inherited, "Fixture needs one explicit price and one inherited price");
  const inheritedHash = inherited.model_hash;
  const customHash = custom.model_hash;
  const [inputKey, inputGlobalName, inputModelName] = fields[0];
  const matchesOriginal = (overrides) => JSON.stringify(overrides) === JSON.stringify(originalOverrides);

  await edit.click();
  const changedGlobalInput = originalGlobal[inputKey] + 1;
  await globalInput(inputGlobalName).fill(String(changedGlobalInput));
  check(await rowInput(inheritedHash, inputModelName).inputValue() === String(changedGlobalInput), "Inherited model did not follow the global draft");
  check(await rowInput(customHash, inputModelName).inputValue() === String(custom[inputKey]), "Global draft changed an existing override");
  await saveDraft();
  let [current, overrides] = await snapshot();
  check(current[inputKey] === changedGlobalInput && matchesOriginal(overrides), "Saving global pricing created or changed model overrides");

  // Change only global prices until all four values match a saved override.
  await edit.click();
  for (const [key, globalLabel] of fields) await globalInput(globalLabel).fill(String(custom[key]));
  await saveDraft();
  [current, overrides] = await snapshot();
  check(fields.every(([key]) => current[key] === custom[key]), "Global prices did not reach the matching fixture");
  check(matchesOriginal(overrides), "A global-only matching change deleted an existing explicit override");

  // Materialize a second explicit row even though its final numbers match.
  await edit.click();
  const inheritedInput = rowInput(inheritedHash, inputModelName);
  await inheritedInput.fill(String(current[inputKey] + 2));
  await inheritedInput.fill(String(current[inputKey]));
  await saveDraft();
  [, overrides] = await snapshot();
  const created = overrides.find(entry => entry.model_hash === inheritedHash);
  check(overrides.length === originalOverrides.length + 1 &&
    fields.every(([key]) => created?.[key] === current[key]), "An explicitly edited equal-valued model was not retained");

  // Both explicit rows stay pinned when the global price is changed again.
  await edit.click();
  const next = current[inputKey] + 4;
  await globalInput(inputGlobalName).fill(String(next));
  check(await rowInput(inheritedHash, inputModelName).inputValue() === String(current[inputKey]), "The new same-valued override reverted to inheritance");
  check(await rowInput(customHash, inputModelName).inputValue() === String(custom[inputKey]), "The original override stopped pinning its price after global alignment");
  await saveDraft();

  // The explicit action changes the draft immediately, but Cancel does not persist it.
  await edit.click();
  await useGlobal(inheritedHash).click();
  check(await rowInput(inheritedHash, inputModelName).inputValue() === String(next), "Using the global price did not reset the current draft");
  await card.getByRole("button", { name: "取消", exact: true }).click();
  [, overrides] = await snapshot();
  check(overrides.some(entry => entry.model_hash === inheritedHash), "Cancel persisted a reset");

  await edit.click();
  await useGlobal(inheritedHash).click();
  await globalInput(inputGlobalName).fill(String(next + 1));
  check(await rowInput(inheritedHash, inputModelName).inputValue() === String(next + 1), "Cleared row does not inherit later global edits");
  await saveDraft();
  [, overrides] = await snapshot();
  check(matchesOriginal(overrides), "Explicit reset did not remove only the selected row");
  return { passed: true, scenarios: ["unpriced rows inherit", "saved equal override persists", "new equal override persists", "overrides stay pinned", "cancel explicit reset", "save explicit reset"] };
}
