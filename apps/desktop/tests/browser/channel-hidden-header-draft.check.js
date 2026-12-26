async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const snapshot = () => page.evaluate(() => ({channels: structuredClone(window.channelFixture.catalog.channels), events: [...window.channelFixture.events]}));
  const puts = ({ events }) => events.filter((event) => event.startsWith("PUT /channels/"));
  const title = "Fixture hidden Headers";
  const renamed = "Fixture Headers disabled";
  const originalHeaders = { "x-fixture-label": "previous" };
  const assertMap = (actual, expected) => check(JSON.stringify(actual) === JSON.stringify(expected), "Wrong saved Headers map");
  await page.goto(new URL("/__byok-api__/tests/browser/channels.html#/harness/cursor", page.url()).href);
  const create = page.getByRole("dialog", { name: "新建渠道", exact: true });
  const edit = page.getByRole("dialog", { name: "编辑渠道", exact: true });
  const field = (d, name) => d.getByRole("textbox", { name, exact: true });
  const toggle = (d) => d.getByRole("checkbox", { name: "自定义 Headers", exact: true });
  const lines = (d) => d.locator(".monaco-editor .view-lines");
  const save = (d) => d.getByRole("button", { name: "保存", exact: true });
  const cancel = (d) => d.getByRole("button", { name: "取消", exact: true });
  // The transient toast and the editor's retained error are distinct surfaces.
  const invalidJson = page.getByRole("status").filter({ hasText: /^自定义 Headers 必须是有效 JSON$/ });
  const invalidShape = page.getByRole("status").filter({ hasText: /^自定义 Headers 的值必须都是字符串$/ });
  const editorText = (marker) => page.waitForFunction((text) => document.querySelector(".monaco-editor .view-lines")?.textContent.includes(text), marker);
  async function text(dialog, replacement, marker) {
    await lines(dialog).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(replacement);
    await editorText(marker);
  }
  async function setActive(dialog, enabled) {
    if ((await toggle(dialog).isChecked()) !== enabled) await toggle(dialog).press("Space");
    check((await toggle(dialog).isChecked()) === enabled, "The Headers switch did not update");
    await lines(dialog).waitFor({ state: enabled ? "visible" : "hidden" });
  }
  async function open(name = renamed) {
    const card = page.getByRole("button", { name: new RegExp("^" + name + " ·") }).locator("../..");
    await card.getByRole("button", { name: "编辑渠道", exact: true }).click();
    await edit.waitFor();
  }
  await page.getByRole("button", { name: "新建渠道", exact: true }).click();
  await field(create, "渠道名称").fill(title);
  await field(create, "服务器地址").fill("https://fixture-channel.invalid");
  await field(create, "API Key").fill("synthetic-fixture-placeholder");
  await setActive(create, true);
  await text(create, JSON.stringify(originalHeaders), "previous");
  await save(create).click();
  await create.waitFor({ state: "hidden" });
  const saved = (await snapshot()).channels[0];
  check(saved?.custom_headers_enabled === true, "The test did not save an enabled synthetic map");
  assertMap(saved.custom_headers, originalHeaders);

  await open(title);
  await text(edit, "{ abandoned", "abandoned");
  await setActive(edit, false);
  await field(edit, "渠道名称").fill("Unconfirmed name");
  await cancel(edit).click();
  check(puts(await snapshot()).length === 0, "Cancel must not persist the inactive edit");
  await open(title);
  await editorText("previous");
  await text(edit, "{ unfinished", "unfinished");
  await setActive(edit, false);
  await setActive(edit, true);
  await editorText("unfinished");
  await save(edit).click();
  await invalidJson.waitFor();
  await edit.getByRole("alert").getByText("自定义 Headers 必须是有效 JSON", { exact: true }).waitFor();
  check(puts(await snapshot()).length === 0, "Re-enabled malformed JSON must not be submitted");
  await setActive(edit, false);
  await field(edit, "渠道名称").fill(renamed);
  await save(edit).click();
  try {
    await edit.waitFor({ state: "hidden", timeout: 4000 });
  } catch (cause) {
    throw new Error("Disabled malformed Headers still block the rest of the channel update", { cause });
  }
  let next = (await snapshot()).channels[0];
  check(next.name === renamed && next.custom_headers_enabled === false && next.id === saved.id, "Rename/disable must save without rekeying the channel");
  assertMap(next.custom_headers, originalHeaders);
  check(puts(await snapshot()).length === 1, "Disabled malformed JSON must cause exactly one ordinary update");

  await open();
  await setActive(edit, true);
  await editorText("previous");
  await text(edit, '{"x-fixture-label":25}', "25");
  await save(edit).click();
  await invalidShape.waitFor();
  await edit.getByRole("alert").getByText("自定义 Headers 的值必须都是字符串", { exact: true }).waitFor();
  check(puts(await snapshot()).length === 1, "Enabled invalid Header values must not be submitted");
  await setActive(edit, false);
  await save(edit).click();
  await edit.waitFor({ state: "hidden" });
  next = (await snapshot()).channels[0];
  check(next.custom_headers_enabled === false, "Bad shape fallback must not enable Headers");
  assertMap(next.custom_headers, originalHeaders);

  await open();
  await setActive(edit, true);
  await text(edit, '{"x-fixture-label":"new-valid"}', "new-valid");
  await setActive(edit, false);
  await save(edit).click();
  await edit.waitFor({ state: "hidden" });
  next = (await snapshot()).channels[0];
  check(next.custom_headers_enabled === false, "Valid hidden edit must not enable Headers");
  assertMap(next.custom_headers, { "x-fixture-label": "new-valid" });

  await open();
  await setActive(edit, true);
  await text(edit, "{}", "{}");
  await setActive(edit, false);
  await save(edit).click();
  await edit.waitFor({ state: "hidden" });
  const final = await snapshot();
  check(final.channels[0].custom_headers_enabled === false, "Clearing a hidden map must not enable Headers");
  assertMap(final.channels[0].custom_headers, {});
  check(puts(final).length === 4, "Unexpected number of synthetic channel updates");
  return { passed: true, canceledWrites: 0, activeBadJsonWrites: 0, activeBadShapeWrites: 0,
    disabledBadJsonPreservedMap: true, disabledBadShapePreservedMap: true, disabledValidMapChanged: true, explicitClear: true };
}
