// Exercise the actual model editor: the model-list actions and the secret
// reveal button must not contribute to the names of their input fields.
async (_unused, { origin, createPage } = {}) => {
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const equal = (actual, expected, message) => assert(actual === expected, message + ": " + JSON.stringify(actual) + " != " + JSON.stringify(expected));
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use an intercepted fixture origin");
  const scenarios = [];
  const locales = [
    ["en-US", "Model name", "Open model list", "Fetch models", "Show sensitive content", "Hide sensitive content"],
    ["zh-CN", "模型名称", "打开模型列表", "获取模型", "显示敏感内容", "隐藏敏感内容"],
    ["pt-BR", "Nome do modelo", "Abrir lista de modelos", "Obter modelos", "Mostrar conteúdo sensível", "Ocultar conteúdo sensível"],
    ["ru-RU", "Имя модели", "Открыть список моделей", "Загрузить модели", "Показать конфиденциальное содержимое", "Скрыть конфиденциальное содержимое"],
  ];
  const fixturePath = "/__byok-api__/tests/browser/combobox-option-identity.html";
  for (const [locale, modelName, browse, fetch, show, hide] of locales) {
    const page = await createPage();
    try {
      await page.addInitScript(({ locale }) => localStorage.setItem("cursor-byok.locale", locale), { locale });
      await page.setViewportSize({ width: 820, height: 558 });
      await page.goto(new URL(fixturePath, origin).href);
      const input = page.getByPlaceholder("gpt-5", { exact: true });
      const secret = page.getByPlaceholder("sk-xxxxxx", { exact: true });
      await input.waitFor();
      const session = await page.context().newCDPSession(page);
      async function read(selector) {
        const { root: { nodeId } } = await session.send("DOM.getDocument");
        const { nodeId: id } = await session.send("DOM.querySelector", { nodeId, selector });
        assert(id, "Missing field " + selector);
        const { nodes } = await session.send("Accessibility.getPartialAXTree", { nodeId: id, fetchRelatives: false });
        return { name: nodes[0].name?.value, description: nodes[0].description?.value, role: nodes[0].role?.value };
      }
      const modelSelector = 'input[placeholder="gpt-5"]';
      const secretSelector = 'input[placeholder="sk-xxxxxx"]';
      const before = await read(modelSelector);
      const keyBefore = await read(secretSelector);
      equal(before.name, modelName, locale + " name excludes browse and fetch action names");
      equal(keyBefore.name, "API Key", locale + " password name excludes reveal action name");
      assert(before.description && keyBefore.description && before.description !== keyBefore.description, "Separate helpful descriptions remain linked");
      const ids = await page.evaluate(() =>
        ['input[placeholder="gpt-5"]', 'input[placeholder="sk-xxxxxx"]'].map(selector => document.querySelector(selector)).map(input =>
          ({ id: input.getAttribute("aria-labelledby"), count: [...document.querySelectorAll("[id]")].filter(el => el.id === input.getAttribute("aria-labelledby")).length,
            label: document.getElementById(input.getAttribute("aria-labelledby"))?.textContent })));
      assert(ids[0].id && ids[1].id && ids[0].id !== ids[1].id && ids.every(item => item.count === 1), "Unique visible label references");
      equal(ids[0].label, modelName, "Model label opens correct field");
      equal(ids[1].label, "API Key", "Secret label opens correct field");
      assert(await input.locator("xpath=ancestor::label[1]").getByRole("button", { name: browse, exact: true }).isVisible(), "Browse button is still named");
      assert(await page.getByRole("button", { name: fetch, exact: true }).isVisible(), "Fetch button is still named");
      await secret.locator("xpath=ancestor::label[1]").getByText("API Key", { exact: true }).click();
      assert(await secret.evaluate(el => document.activeElement === el), "Clicking visible caption still focuses the secret field");
      const reveal = page.getByRole("button", { name: show, exact: true });
      await reveal.click();
      await page.getByRole("button", { name: hide, exact: true }).waitFor();
      equal(await secret.getAttribute("type"), "text", "Reveal action toggles the type");
      equal((await read(secretSelector)).name, "API Key", "Reveal does not rename the field");
      equal((await read(secretSelector)).description, keyBefore.description, "Reveal preserves the description");
      await page.getByRole("button", { name: hide, exact: true }).click();
      equal(await secret.getAttribute("type"), "password", "Hide restores concealed type");
      equal((await read(secretSelector)).name, "API Key", "Hide does not rename the field");
      await input.locator("xpath=ancestor::label[1]").getByText(modelName, { exact: true }).click();
      assert(await input.evaluate(el => el === document.activeElement), "Clicking model caption still focuses model field");
      await input.fill("beta-preset");
      await page.getByRole("option", { name: "beta-preset", exact: true }).waitFor();
      equal((await read(modelSelector)).name, modelName, "Expanded or edited model input keeps its name");
      await page.keyboard.press("Enter");
      equal(await input.inputValue(), "beta-preset", "Original keyboard selection remains usable");
      equal((await read(modelSelector)).description, before.description, "Model description survives editing and closing");
      const originalNames = await page.evaluate(() => [...document.querySelectorAll("label")].filter(el => el.control)
        .filter(el => el.control.tagName === "BUTTON" || el.control.type === "checkbox" || el.control.type === "number" || (el.control.type === "text" && !el.querySelector("button")))
        .map(el => ({ named: el.control.getAttribute("aria-labelledby"), control: el.control.type })));
      assert(originalNames.length >= 8 && originalNames.every(item => item.named === null), "Other fields' existing naming remains untouched");
      const state = await page.evaluate(() => window.__comboIdentityFixture.read());
      assert(state.emptyAddress && state.emptyKey && state.discoveryAttempts === 0, "No real address, key or discovery action");
      scenarios.push({ locale, model: before.name, password: keyBefore.name, unrelatedControls: originalNames.length });
      await session.detach();
    } finally {
      await page.close();
    }
  }
  return { passed: true, scenarios };
}
