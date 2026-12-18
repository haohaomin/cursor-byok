async page => {
  const check = (condition, detail) => { if (!condition) throw new Error(detail); };
  const card = page.getByText("Commit 提交代码模型设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const openPrompt = card.getByRole("button", { name: "提示词设置", exact: true });
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const modelMenu = card.getByRole("button", { name: /^筛选项：生成模型，/ });
  const option = name => page.getByRole("option", { name, exact: true });
  const unavailable = "模型不可用";
  const plugin = "Synthetic compatible plugin group";
  const api = "Synthetic selectable API group";
  const mixed = "Synthetic mixed Commit group";
  const state = () => page.evaluate(() => {
    const { commit, ids, writes } = window.commitAvailableAliasFixture;
    return { commit, ids, writes };
  });

  await card.waitFor();
  await page.waitForFunction(() => window.commitAvailableAliasFixture.reads > 0);
  await page.evaluate(async () => {
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refresh();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  check(await card.getByText(unavailable, { exact: true }).isVisible(),
    "An enabled group with no live target was shown as an available saved Commit model");
  const before = await state();
  check(before.commit.model_id === before.ids.existing && before.writes.length === 0,
    "Opening settings must not erase a saved unavailable model or switch to direct");

  await openPrompt.click();
  const promptDialog = page.getByRole("dialog", { name: "提示词设置", exact: true });
  await promptDialog.getByRole("textbox", { name: "提交信息提示词", exact: true }).fill("Synthetic prompt-only update");
  await promptDialog.getByRole("button", { name: "保存", exact: true }).click();
  await promptDialog.waitFor({ state: "hidden" });
  const promptOnly = await state();
  check(promptOnly.commit.model_id === before.ids.existing && promptOnly.commit.prompt === "Synthetic prompt-only update" &&
    promptOnly.writes[0]?.status === 200 && Object.keys(promptOnly.writes[0].body).sort().join(",") === "prompt,prompt_locale",
    "Prompt-only save did not preserve the existing unavailable model ID");

  await edit.click();
  check(await save.isDisabled(), "An unavailable saved model was valid to submit as a new selection");
  await modelMenu.click();
  await option(api).waitFor();
  await option(plugin).waitFor();
  await option(mixed).waitFor();
  for (const old of ["Synthetic empty Commit group", "Synthetic missing Commit source group", "Synthetic disabled Commit member group", "Synthetic disabled Commit group"]) {
    check(await option(old).count() === 0, "An invalid group was still selectable: " + old);
  }
  await option(plugin).click();
  await save.click();
  await openPrompt.waitFor();
  check((await state()).commit.model_id === before.ids.plugin, "A traditionally supported plugin target was rejected because its plugin was not installed");

  await edit.click();
  await modelMenu.click();
  await option(api).click();
  // The stored catalog changes after the UI menu has offered the group.
  await page.evaluate(() => {
    const f = window.commitAvailableAliasFixture;
    f.aliases = f.aliases.map(group => group.id === f.ids.api
      ? { ...group, targets: group.targets.map(target => ({ ...target, source: { type: "api", model_hash: null } })) } : group);
  });
  await save.click();
  await page.getByText("所选模型不可用，请重新选择。", { exact: true }).waitFor();
  await card.getByRole("button", { name: "筛选项：生成模型，模型不可用", exact: true }).waitFor();
  const rejected = await state();
  check(rejected.writes[2].status === 409 && rejected.writes[2].body.model_id === before.ids.api
    && rejected.commit.model_id === before.ids.plugin && await save.isDisabled(), "A racing unavailable group changed the saved selection or retried");

  await modelMenu.click();
  await option("直连").click();
  await save.click();
  await openPrompt.waitFor();
  const cleared = await state();
  check(cleared.commit.model_id === "" && cleared.commit.prompt === "Synthetic prompt-only update" &&
    cleared.writes.length === 4 && cleared.writes.map(item => item.status).join(",") === "200,200,409,200" &&
    cleared.writes.filter(item => item.body.model_id === "").length === 1, "Direct was not saved exactly once after explicit choice");

  return { passed: true, syntheticOnly: true, scenarios: [
    "existing unavailable group stays stored, is labeled unavailable, and cannot be resubmitted",
    "prompt-only save preserves the stored unavailable ID and does not implicitly select direct",
    "empty, missing and disabled groups are absent; API, compatible uninstalled plugin and mixed groups remain selectable",
    "late group invalidation is rejected without replacing the saved ID; explicit direct remains available",
  ] };
}
