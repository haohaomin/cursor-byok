// Inspect the actual Monaco models in two ordinary model dialogs. Never save.
async (page, { origin, base, mode, editorAsset }, assert) => {
  const raw = '{"large":9007199254740993,"escaped":"\\u0061","repeat":1,"repeat":2,"scale":1e3,"2":true,"1":false,"negativeZero":-0}';
  const safe = '{"arr":[true,null],"label":"space  inside and \\"quote\\""}';
  const invalid = '{"hold":9007199254740993,';
  const notJsonPayload = '{"dataNumber":9007199254740993}';
  const notJson = "data: " + notJsonPayload;
  const pretty = (text) => JSON.stringify(JSON.parse(text), null, 2);
  assert.notEqual(pretty(raw), raw);
  const expectedUnsafe = mode === "baseline" ? pretty(raw) : raw;
  const model = async (replacement = null) => await page.evaluate(async ({ editorAsset, replacement }) => {
    const namespace = await import(editorAsset);
    const editors = [...new Set(Object.values(namespace).flatMap((value) =>
      value && typeof value === "object" && typeof value.editor?.getEditors === "function" ? [value.editor] : []))];
    if (editors.length !== 1) throw new Error("Expected the production Monaco module");
    const visible = editors[0].getEditors().filter((e) => e.getDomNode()?.isConnected);
    if (visible.length !== 1) throw new Error("Expected one connected editor: " + visible.length);
    const realEditor = visible[0], textModel = realEditor.getModel();
    if (!textModel) throw new Error("Expected a real editor model");
    if (replacement !== null) textModel.setValue(replacement);
    return { text: textModel.getValue(), focus: realEditor.hasTextFocus() };
  }, { editorAsset, replacement });
  const frames = async () => await page.evaluate(() => new Promise((ready) =>
    requestAnimationFrame(() => requestAnimationFrame(ready))));
  const assertText = async (expected, phase) => {
    const last = await model();
    assert.equal(last.text.replace(/\r\n/g, "\n"), expected, phase);
    return last;
  };

  await page.goto(origin + base + "/#/harness/cursor", { waitUntil: "domcontentloaded" });
  const results = [];
  for (const [name, label] of [["Synthetic R59 OpenAI", "OpenAI 额外参数"],
    ["Synthetic R59 Anthropic", "Anthropic 额外参数"]]) {
    const row = page.getByText(name, { exact: true }).locator("xpath=..");
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
    const note = dialog.getByRole("textbox", { name: "备注", exact: true });
    const toggle = dialog.getByRole("switch", { name: label, exact: true });
    const format = dialog.getByRole("button", { name: "格式化", exact: true });
    const lines = dialog.locator(".monaco-editor .view-lines");
    await lines.waitFor();
    await note.focus();
    assert.equal((await model(raw)).focus, false, "Mount control must not focus/blur the editor");
    await frames();
    await assertText(raw, "The actual in-memory model must initially receive the exact input");

    await toggle.click();
    await lines.waitFor({ state: "hidden" });
    await toggle.click();
    await lines.waitFor();
    await frames();
    await assertText(expectedUnsafe, "Disable/re-enable remount of the same unsaved extra JSON");
    await note.focus();
    assert.equal((await model(raw)).focus, false, "The explicit toolbar format must be isolated from editor blur");
    await frames();
    await format.click();
    await frames();
    await assertText(expectedUnsafe, "Explicit Format on noncanonical tokens");

    await lines.click({ position: { x: 35, y: 13 } });
    assert.equal((await model()).focus, true, "Focus the actual Monaco editor");
    assert.equal((await model(raw)).focus, true, "Replacing the synthetic draft keeps the real editor focused");
    await assertText(raw, "Exact synthetic draft before the real blur");
    await note.focus();
    await frames();
    await page.waitForTimeout(100);
    assert.equal((await model()).focus, false, "The editor actually blurred");
    await assertText(expectedUnsafe, "Auto-format on blur must not rewrite the tokens");

    await model(safe);
    await frames();
    await format.click();
    await frames();
    await assertText(pretty(safe), "Canonical JSON still gains ordinary indentation");
    await model(invalid);
    await frames();
    await format.click();
    await frames();
    await assertText(invalid, "Unfinished JSON remains an unfinished draft");
    await model(notJson);
    await frames();
    await format.click();
    await frames();
    await assertText(mode === "baseline" ? "data: " + pretty(notJsonPayload) : notJson,
      "An extra-parameter draft that is not whole JSON must not enter the legacy data-line fallback");
    await note.focus();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    results.push({ field: label, mount: true, manual: true, blur: true, canonicalLayout: true,
      malformedDraft: true, nonJsonDataLine: true, rawTokensChangedByOldFormatter: mode === "baseline" });
  }
  return { passed: true, results, modelSaved: false };
}
