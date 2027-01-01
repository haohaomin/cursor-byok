async page => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const app = () => page.evaluate(() => window.modelJsonDraftFixture);
  const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  const openAI = dialog.getByRole("switch", { name: "OpenAI 额外参数", exact: true });
  const customHeaders = dialog.getByRole("switch", { name: "自定义 Headers", exact: true });
  const lines = dialog.locator(".monaco-editor .view-lines");
  const openModel = async (label = "Synthetic JSON fixture model") => {
    const row = page.getByText(label, { exact: true }).locator("xpath=..");
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await dialog.waitFor();
  };
  const rename = text => dialog.getByRole("textbox", { name: "显示名称", exact: true }).fill(text);
  const editorText = text => page.waitForFunction(value =>
    document.querySelector(".monaco-editor .view-lines")?.textContent.includes(value), text);
  const replaceJson = async (value, marker) => {
    await lines.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(value);
    await editorText(marker);
  };
  const saveAndRead = async (why) => {
    const writes = (await app()).writes;
    await save.click();
    try {
      await dialog.waitFor({ state: "hidden", timeout: 3000 });
    } catch (cause) {
      throw new Error(why, { cause });
    }
    const result = await app();
    check(result.writes === writes + 1, "Expected exactly one model update");
    return result.model;
  };
  const newlyOpen = async () => {
    await page.reload();
    await openModel();
  };
  const invalidExtra = /OpenAI 额外参数.*必须是有效 JSON/;
  await openModel();
  await openAI.click();
  await replaceJson("{ broken", "broken");
  await save.click();
  await page.getByText(invalidExtra).last().waitFor();
  check(await dialog.isVisible() && (await app()).writes === 0, "Enabled malformed JSON was accepted");

  await openAI.click();
  await lines.waitFor({ state: "hidden" });
  await openAI.click();
  await editorText("broken");
  await save.click();
  await page.getByText(invalidExtra).last().waitFor();
  check(await dialog.isVisible() && (await app()).writes === 0, "Re-enabling the same invalid draft bypassed validation");

  await openAI.click();
  await lines.waitFor({ state: "hidden" });
  await rename("Synthetic renamed model");
  const afterDisabledSave = await saveAndRead("A hidden malformed OpenAI draft still blocks an unrelated name change");
  check(afterDisabledSave.display_name === "Synthetic renamed model" && !afterDisabledSave.openai_extra_params_enabled
    && afterDisabledSave.openai_extra_params.fixture_number === 7, "Disabling a malformed draft dropped last valid OpenAI settings");
  await openModel("Synthetic renamed model");
  await openAI.click();
  await editorText("fixture_number");
  const restored = await saveAndRead("Re-enabling last valid persisted settings failed");
  check(restored.openai_extra_params_enabled && restored.openai_extra_params.fixture_number === 7,
    "Previous valid JSON was not available to re-enable");

  await newlyOpen();
  await openAI.click();
  await replaceJson("{ broken", "broken");
  await dialog.getByRole("button", { name: "模型类型", exact: true }).click();
  await page.getByRole("option", { name: "Anthropic", exact: true }).click();
  await openAI.waitFor({ state: "hidden" });
  const otherProvider = await saveAndRead("Hidden JSON from the other provider still blocks the newly selected provider");
  check(otherProvider.type === "anthropic" && otherProvider.openai_extra_params.fixture_number === 7
    && otherProvider.anthropic_extra_params.fixture_untouched === true, "Switching provider lost valid dormant JSON");

  await newlyOpen();
  await customHeaders.click();
  await replaceJson('{"X-Invalid-Type": 1}', "X-Invalid-Type");
  await save.click();
  await page.getByText("自定义 Headers 的值必须都是字符串", { exact: true }).last().waitFor();
  check(await dialog.isVisible() && (await app()).writes === 0, "Enabled headers accepted a non-string value");
  await customHeaders.click();
  await lines.waitFor({ state: "hidden" });
  const oldHeader = await saveAndRead("Disabled headers with an invalid value still block ordinary saves");
  check(!oldHeader.custom_headers_enabled && oldHeader.custom_headers["X-Fixture"] === "saved",
    "Valid saved headers were lost when an invalid edit was disabled");

  await newlyOpen();
  await openAI.click();
  await replaceJson('{"fixture_valid": 8}', "fixture_valid");
  await openAI.click();
  await lines.waitFor({ state: "hidden" });
  const editedDormant = await saveAndRead("A valid dormant edit was rejected");
  check(!editedDormant.openai_extra_params_enabled && editedDormant.openai_extra_params.fixture_valid === 8,
    "A valid edited dormant draft was silently discarded");

  return { passed: true, scenarios: [
    "enabled malformed JSON is rejected", "reenabling an unsaved malformed draft restores strict validation",
    "a hidden malformed draft cannot block a normal save", "last valid JSON remains available to reenable",
    "switching providers retains valid dormant settings", "disabled invalid headers retain valid saved values",
    "valid disabled edits are still preserved",
  ] };
}
