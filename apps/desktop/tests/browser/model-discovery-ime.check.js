async (page, expectedOld = false) => {
  const results = [];
  const cases = [["zh-CN", "演示", ["演示-快速", "演示-完整"]], ["ja-JP", "入力", ["入力-alpha", "入力-beta"]]];
  const idle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const [language, composition, options] of cases) {
    const url = new URL("/__byok-api__/tests/browser/model-json-drafts.html?comboboxIme=" + language + "#/harness/cursor", page.url());
    await page.goto(url.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(list => {
      const previous = window.fetch;
      const f = window.syntheticComboboxIme = { queries: 0, writes: 0, events: [], values: [] };
      window.fetch = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/__byok-api__/api/models/discover") {
          f.queries++;
          return Promise.resolve(Response.json({ models: list }));
        }
        if (url.pathname.startsWith("/__byok-api__/api/models") && method !== "GET") {
          f.writes++;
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
    await option(options[0]).waitFor(); await option(options[1]).waitFor();
    await input.evaluate(el => {
      const f = window.syntheticComboboxIme;
      if (el !== document.activeElement) throw new Error("Discovery did not focus the real model input");
      el.setSelectionRange(0, el.value.length);
      new MutationObserver(() => f.values.push(el.value)).observe(el,{attributes:true,attributeFilter:["value"]});
      document.addEventListener("keydown", e => {
        if (e.target !== el || e.key !== "Enter") return;
        const key = { composing: e.isComposing, trusted: e.isTrusted, prevented: false };
        f.events.push(key);
        queueMicrotask(() => { key.prevented = e.defaultPrevented; });
      });
    });
    const state = () => page.evaluate(() => window.syntheticComboboxIme);
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.imeSetComposition", { text: composition, selectionStart: composition.length, selectionEnd: composition.length });
      await idle();
      if (await input.inputValue() !== composition) throw new Error(language + ": actual composing text is wrong");
      const before = (await state()).values.length;
      await page.keyboard.press("Enter");
      await idle();
      const f = await state(), key = f.events.at(-1);
      if (!key?.trusted || !key.composing) throw new Error(language + ": genuine composing Enter was not observed");
      const during = { value: await input.inputValue(), popup: await input.getAttribute("aria-expanded"),
        firstVisible: await option(options[0]).isVisible(), secondVisible: await option(options[1]).isVisible() };
      if (expectedOld) {
        const selectedByMistake = during.value === options[0] || f.values.slice(before).includes(options[0]);
        if (!selectedByMistake || !key.prevented || during.popup !== "false" || f.writes !== 0)
          throw new Error(language + ": old browser did not reproduce inappropriate selection: " + JSON.stringify({during,key,writes:f.writes}));
        results.push({language, trustedComposing: true, oldWrongValue: options[0], closed: true});
        continue;
      }
      if (during.value !== composition || during.popup !== "true" || !during.firstVisible || !during.secondVisible || key.prevented ||
          f.values.slice(before).some(x => options.includes(x)) || f.writes !== 0 || f.queries !== 1 ||
          !(await input.evaluate(el => el === document.activeElement))) {
        throw new Error(language + ": composing Enter changed the real draft, list, or focus: " + JSON.stringify({during,key,writes:f.writes}));
      }
      await cdp.send("Input.imeSetComposition", { text: composition, selectionStart: composition.length, selectionEnd: composition.length });
      await cdp.send("Input.insertText", { text: composition });
      await idle();
      if (await input.inputValue() !== composition || await input.getAttribute("aria-expanded") !== "true") {
        throw new Error(language + ": finishing composition changed the menu or input");
      }
      const changes = (await state()).values.length;
      await page.keyboard.press("Enter");
      await idle();
      const later = await state(), ordinary = later.events.at(-1);
      const selections = later.values.slice(changes).filter(v => v === options[0]).length;
      if (!ordinary?.trusted || ordinary.composing || !ordinary.prevented || await input.inputValue() !== options[0] ||
          await input.getAttribute("aria-expanded") !== "false" || selections !== 1 ||
          later.events.length !== 2 || later.writes !== 0 || later.queries !== 1) {
        throw new Error(language + ": ordinary Enter did not choose exactly once: " + JSON.stringify({ordinary,selections}));
      }
      await input.fill(composition);
      await option(options[1]).waitFor();
      await page.keyboard.press("ArrowDown");
      if (await option(options[1]).getAttribute("data-active") !== "true") throw new Error(language + ": arrows no longer visit the next result");
      await page.keyboard.press("Escape");
      if (await input.inputValue() !== composition || await input.getAttribute("aria-expanded") !== "false") {
        throw new Error(language + ": Escape should close the list without selecting");
      }
      results.push({language,trustedComposing:true,draftRetained:true,bothOptionsRetained:true,ordinarySelections:selections,keyboardEscape:true});
    } finally { await cdp.detach(); }
  }
  return { passed:true, expectedOld, cases:results, actualProviders:0, actualModelSaves:0, nativeIme:false };
}
