// Trusted Chromium CDP keydowns with legacy IME keyCode 229, using the real
// model editor and synthetic directory data. No provider or model writes.
async page => {
  const results = [];
  const cases = [
    ["zh-CN", "演示", ["演示-快速", "演示-完整"]],
    ["ja-JP", "入力", ["入力-alpha", "入力-beta"]],
  ];
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const [language, composition, options] of cases) {
    await page.goto(new URL("/__byok-api__/tests/browser/model-json-drafts.html?legacyIme=" + language + "#/harness/cursor", page.url()).href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(list => {
      const previous = window.fetch;
      const fixture = window.processingImeFixture = { queries: 0, writes: 0, events: [] };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/__byok-api__/api/models/discover") {
          fixture.queries++;
          return Promise.resolve(Response.json({ models: list }));
        }
        if (url.pathname.startsWith("/__byok-api__/api/models") && method !== "GET") {
          fixture.writes++;
          return Promise.resolve(Response.json({ message: "Synthetic fixture blocks writes" }, { status: 400 }));
        }
        return previous(input, init);
      };
    }, options);
    await page.getByRole("button", { name: "添加模型", exact: true }).last().click();
    const dialog = page.getByRole("dialog", { name: "添加模型", exact: true });
    await dialog.getByPlaceholder("https://api.openai.com", { exact: true }).fill("https://combobox-fixture.invalid");
    await dialog.getByPlaceholder("sk-xxxxxx", { exact: true }).fill("inert-synthetic-placeholder");
    await dialog.getByRole("button", { name: "获取模型", exact: true }).click();
    const input = dialog.getByPlaceholder("gpt-5", { exact: true });
    const option = name => page.getByRole("option", { name, exact: true });
    await option(options[0]).waitFor();
    await input.evaluate(element => {
      // Capture observes the real keyboard event even if a component stops its
      // propagation. Read defaultPrevented after the full event dispatch.
      document.addEventListener("keydown", event => {
        if (event.target !== element) return;
        const record = { key: event.key, code: event.keyCode, trusted: event.isTrusted, composing: event.isComposing, prevented: null };
        window.processingImeFixture.events.push(record);
        setTimeout(() => { record.prevented = event.defaultPrevented; }, 0);
      }, true);
    });
    const highlighted = () => page.locator('[role="option"][data-active="true"]').allTextContents();
    const state = () => page.evaluate(() => window.processingImeFixture);
    const cdp = await page.context().newCDPSession(page);
    const legacy = [];
    try {
      for (const key of ["ArrowDown", "ArrowUp", "Escape", "Enter"]) {
        // Return to the same two actual suggestions before each witness.
        await input.fill("unmatched-fixture");
        await input.fill(composition);
        await option(options[0]).waitFor();
        const before = await highlighted();
        if (JSON.stringify(before) !== JSON.stringify([options[0]])) throw new Error("Initial highlight is wrong");
        const details = { key, code: key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 };
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...details });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...details });
        await frames();
        await page.waitForFunction(() => window.processingImeFixture.events.at(-1)?.prevented !== null);
        const witness = (await state()).events.at(-1);
        if (!witness?.trusted || witness.code !== 229 || witness.composing || witness.key !== key)
          throw new Error("The browser did not deliver the expected trusted legacy processing key: " + JSON.stringify(witness));
        const after = {
          value: await input.inputValue(), expanded: await input.getAttribute("aria-expanded"),
          highlighted: await highlighted(), focused: await input.evaluate(el => el === document.activeElement),
          editorOpen: await dialog.isVisible(),
        };
        const passed = !witness.prevented && after.value === composition && after.expanded === "true" &&
          JSON.stringify(after.highlighted) === JSON.stringify(before) && after.focused && after.editorOpen;
        legacy.push({ key, passed, before, after, witness });
      }
      // Ordinary keys still navigate and select deliberately after IME.
      await input.fill("unmatched-fixture");
      await input.fill(composition);
      await option(options[0]).waitFor();
      await page.keyboard.press("ArrowDown");
      const ordinaryArrow = (await highlighted())[0] === options[1];
      await page.keyboard.press("Enter");
      const ordinarySelect = await input.inputValue() === options[1] && await input.getAttribute("aria-expanded") === "false";
      await input.fill(composition);
      await option(options[0]).waitFor();
      await page.keyboard.press("Escape");
      const ordinaryEscape = await input.inputValue() === composition && await input.getAttribute("aria-expanded") === "false" && await dialog.isVisible();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      const fixture = await state();
      results.push({ language, legacy, ordinaryArrow, ordinarySelect, ordinaryEscape, queries: fixture.queries, writes: fixture.writes });
    } finally { await cdp.detach(); }
  }
  return {
    passed: results.every(r => r.legacy.every(e => e.passed) && r.ordinaryArrow && r.ordinarySelect &&
      r.ordinaryEscape && r.queries === 1 && r.writes === 0),
    results, boundary: "trusted CDP processing keys, synthetic model directory only, no native OS IME/provider/save",
  };
}
