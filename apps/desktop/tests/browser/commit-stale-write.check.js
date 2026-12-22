async page => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const state = () => page.evaluate(() => {
    const { commit, oldId, newId, writes } = window.commitStaleFixture;
    return { commit, oldId, newId, writes };
  });
  const card = page.getByText("Commit 提交代码模型设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const openPrompt = card.getByRole("button", { name: "提示词设置", exact: true });
  await card.getByText("Fixture model before rename（fixture-model）", { exact: true }).waitFor();
  check((await state()).writes.length === 0, "Fixture wrote before starting");

  // Use the actual model editing dialog. Its synthetic server moves the model ID
  // and the persisted Commit selection, as the production rename transaction does.
  await page.locator('nav a[href="#/harness/cursor"]').click();
  const row = page.getByText("Fixture model before rename", { exact: true }).locator("xpath=..");
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const modelModal = page.getByRole("dialog", { name: "编辑模型", exact: true });
  await modelModal.getByRole("textbox", { name: "显示名称", exact: true }).fill("Fixture model after rename");
  await modelModal.getByRole("button", { name: "保存", exact: true }).click();
  await modelModal.waitFor({ state: "hidden" });
  await page.waitForFunction(() => window.commitStaleFixture.commit.model_id === window.commitStaleFixture.newId
    && window.commitStaleFixture.models[0]?.display_name === "Fixture model after rename");
  const renamed = await state();
  check(renamed.commit.model_id === renamed.newId && renamed.writes.length === 0, "Rename fixture failed to migrate Commit selection");

  await page.evaluate(() => { window.commitStaleFixture.holdReads = true; });
  await page.getByRole("link", { name: "系统设置", exact: true }).click();
  await page.waitForFunction(() => window.commitStaleFixture.heldReads.length > 0);
  await openPrompt.click();
  const promptModal = page.getByRole("dialog", { name: "提示词设置", exact: true });
  const prompt = promptModal.getByRole("textbox", { name: "提交信息提示词", exact: true });
  const expected = "Fresh synthetic commit prompt";
  await prompt.fill(expected);
  await promptModal.getByRole("button", { name: "保存", exact: true }).click();
  await promptModal.waitFor({ state: "hidden" });
  const saved = await state();
  check(saved.commit.model_id === saved.newId && saved.commit.prompt === expected
    && saved.writes.length === 1 && saved.writes[0].method === "PATCH"
    && saved.writes[0].language === "zh-CN"
    && Object.keys(saved.writes[0].body).sort().join(",") === "prompt,prompt_locale",
    `Prompt save changed the unrelated Commit selection: after rename=${renamed.commit.model_id}, after prompt=${saved.commit.model_id}, writes=${JSON.stringify(saved.writes)}`);

  // An older read can arrive after the PATCH; it cannot roll the dialog back.
  await page.evaluate(async () => {
    window.commitStaleFixture.holdReads = false;
    for (const release of window.commitStaleFixture.heldReads.splice(0)) release();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await openPrompt.click();
  check(await prompt.inputValue() === expected, "A late read replaced a confirmed prompt in the cached editor");
  await promptModal.getByRole("button", { name: "取消", exact: true }).click();

  // A model-only save in this window must not overwrite a more recent prompt.
  await page.evaluate(() => {
    window.commitStaleFixture.commit = {
      ...window.commitStaleFixture.commit, prompt: "Latest prompt from another window", prompt_locale: "en-US",
    };
  });
  const editModel = () => card.getByRole("button", { name: "编辑", exact: true }).click();
  const modelMenu = () => card.getByRole("button", { name: /^筛选项：生成模型，/ }).click();
  const saveModel = card.getByRole("button", { name: "保存", exact: true });
  await editModel();
  await modelMenu();
  await page.getByRole("option", { name: "直连", exact: true }).click();
  await saveModel.click();
  await openPrompt.waitFor();
  const direct = await state();
  check(direct.commit.model_id === "" && direct.commit.prompt === "Latest prompt from another window"
    && direct.commit.prompt_locale === "en-US" && direct.writes[1]?.method === "PATCH"
    && direct.writes[1].language === "zh-CN"
    && JSON.stringify(direct.writes[1].body) === JSON.stringify({ model_id: "" }),
  "Selecting direct explicitly did not preserve a newer prompt and its locale");

  await editModel();
  await modelMenu();
  await page.getByRole("option", { name: "Fixture model after rename（fixture-model）", exact: true }).click();
  await saveModel.click();
  await openPrompt.waitFor();
  await editModel();
  await page.evaluate(() => { window.commitStaleFixture.models = []; });
  await saveModel.click();
  await page.getByText("所选模型不可用，请重新选择。", { exact: true }).waitFor();
  await card.getByRole("button", { name: "筛选项：生成模型，模型不可用", exact: true }).waitFor();
  const rejected = await state();
  check(rejected.commit.model_id === rejected.newId && rejected.writes.length === 4
    && rejected.writes[3].body.model_id === rejected.newId,
    "An unavailable choice silently fell back to direct or retried the write");
  check(await saveModel.isDisabled(), "Unavailable draft could still be saved after refresh");

  // The old full-object locale reconciliation would erase a parallel custom prompt.
  const localeRaceUrl = new URL(page.url());
  localeRaceUrl.searchParams.set("mode", "locale-race");
  await page.goto(localeRaceUrl.href);
  await page.waitForFunction(() => window.commitStaleFixture.writes.length > 0);
  await openPrompt.waitFor();
  const localeRace = await state();
  check(localeRace.writes.length === 1 && localeRace.writes[0]?.method === "PATCH"
    && JSON.stringify(localeRace.writes[0].body) === JSON.stringify({ prompt_locale: "zh-CN" })
    && localeRace.commit.prompt === "Parallel custom prompt"
    && localeRace.commit.prompt_locale === "en-US",
  "Default-language synchronization overwrote a parallel custom prompt");
  return { passed: true, scenarios: ["renamed selection persists", "prompt-only PATCH", "late GET cannot resurrect saved state", "model-only PATCH preserves newer prompt", "unavailable model does not fall back", "default language alone preserves concurrent custom prompt"] };
}
