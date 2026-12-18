async page => {
  await page.goto(new URL("/__byok-api__/tests/browser/connection-settings.html#/settings", page.url()).href);
  const tab = page.getByText("TAB 设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const button = (name) => tab.getByRole("button", { name, exact: true });
  const field = tab.getByRole("textbox", { name: "TAB 服务地址", exact: true });
  const prefix = "https://fixture-tab.invalid/";
  const expect = (condition, detail) => { if (!condition) throw new Error(detail); };
  const count = () => page.evaluate(() => window.connectionSettingsFixture.tab.length);
  const bodyAt = (index) => page.evaluate((at) => window.connectionSettingsFixture.tab[at].body, index);
  const waitFor = (n) => page.waitForFunction((count) => window.connectionSettingsFixture.tab.length >= count, n);
  const reply = (index, ok) => page.evaluate(({ index, ok }) => window.connectionSettingsFixture.tab[index].respond(ok), { index, ok });
  const key = () => page.evaluate(() => window.fixtureTrustedTabKeys.at(-1));
  const rendered = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await button("编辑").click();
  expect(await field.inputValue() === "https://previous-tab.invalid", "The fixture must start with its existing TAB address");
  await page.evaluate(() => {
    window.fixtureTrustedTabKeys = [];
    document.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.target?.getAttribute("aria-label") === "TAB 服务地址") {
        window.fixtureTrustedTabKeys.push({ trusted: event.isTrusted, composing: event.isComposing });
      }
    }, { capture: true });
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await field.fill(prefix + "g");
    await field.evaluate((el, offset) => el.setSelectionRange(offset, el.value.length), prefix.length);
    await cdp.send("Input.imeSetComposition", { text: "稿", selectionStart: 1, selectionEnd: 1 });
    await page.keyboard.press("Enter");
    await rendered();
    const composingKey = await key();
    expect(composingKey?.trusted && composingKey.composing, "The Enter event must be trusted and still composing");
    expect(await count() === 0, "Composing Enter reached the TAB save handler");
    expect(await field.inputValue() === prefix + "稿" && await field.evaluate((el) => document.activeElement === el),
      "The composition and input focus must survive Enter");
    await cdp.send("Input.imeSetComposition", { text: "稿件", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "稿件" });
    expect(await count() === 0 && await field.inputValue() === prefix + "稿件", "Completing composition must not save");
    await field.press("Enter");
    await waitFor(1);
    const ordinaryKey = await key();
    expect(ordinaryKey?.trusted && !ordinaryKey.composing, "The explicit Enter must be ordinary and trusted");
    expect(await count() === 1 && (await bodyAt(0)).address === prefix + "稿件", "Explicit Enter must save only the full text");
    await reply(0, true);
    await button("编辑").click();
    await field.fill(prefix + "discarded");
    await button("取消").click();
    expect(await count() === 1, "Cancel must not save");
    await button("编辑").click();
    expect(await field.inputValue() === prefix + "稿件", "Cancel must preserve the confirmed address");
    await field.fill("");
    await field.press("Enter");
    await page.getByText("TAB 服务地址不能为空", { exact: true }).waitFor();
    expect(await count() === 1 && await field.inputValue() === "", "Blank Enter must validate without a PUT");
    await field.fill(prefix + "fixture-rejected");
    await button("保存").click();
    await waitFor(2);
    await reply(1, false);
    await page.getByText("Fixture persistence unavailable", { exact: true }).waitFor();
    expect(await field.inputValue() === prefix + "fixture-rejected", "Rejected request must keep the draft");
    await field.fill(prefix + "fixture-retry");
    await button("保存").click();
    await waitFor(3);
    expect((await bodyAt(2)).address === prefix + "fixture-retry", "Mouse retry must submit the corrected draft exactly once");
    await reply(2, true);
    await tab.getByText(prefix + "fixture-retry", { exact: true }).waitFor();
    expect(await count() === 3 && await page.evaluate(() => window.connectionSettingsFixture.proxy.length) === 0,
      "There must be exactly one plain Enter, one rejected Save, one successful Save, and no proxy requests");
    return { passed: true, composingRequests: 0, plainEnterRequests: 1, canceledRequests: 0, blankRequests: 0,
      rejectedDraftRetained: true, correctedClickRequests: 1 };
  } finally {
    await cdp.detach();
  }
}
