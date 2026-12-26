async page => {
  // Reuse the isolated model-json-drafts.html fixture. Discovery is mocked
  // before interacting with the form and never reaches a provider.
  const fixtureUrl = new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor", page.url());
  await page.goto(fixtureUrl.href);
  const row = page.getByText("Synthetic JSON fixture model", { exact: true }).locator("xpath=..");
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型", exact: true });
  await dialog.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.discoveryHeaderPayloads = [];
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (path.endsWith("/api/models/discover") && init?.method === "POST") {
        window.discoveryHeaderPayloads.push(JSON.parse(String(init.body)));
        return Promise.resolve(Response.json({ models: ["fixture-discovered-model"] }));
      }
      return original(input, init);
    };
  });

  const headers = dialog.getByRole("switch", { name: "自定义 Headers", exact: true });
  const discover = dialog.getByRole("button", { name: "获取模型", exact: true });
  const lines = headers.locator("xpath=../..").locator(".monaco-editor .view-lines");
  const payloads = () => page.evaluate(() => window.discoveryHeaderPayloads);
  const replaceHeaders = async (json, marker) => {
    await lines.click(); await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace"); await page.keyboard.insertText(json);
    await page.waitForFunction(text => document.querySelector(".monaco-editor .view-lines")?.textContent.includes(text), marker);
  };
  const fetchAndCloseList = async () => {
    const prior = (await payloads()).length;
    await discover.press("Enter");
    try {
      await page.waitForFunction(n => window.discoveryHeaderPayloads.length === n + 1, prior, { timeout: 3000 });
    } catch (cause) {
      throw new Error("Discovery request missing after clicking Get models (before/after: " + prior + "/" + (await payloads()).length + ")", { cause });
    }
    const option = page.getByRole("option", { name: "fixture-discovered-model", exact: true });
    await option.waitFor({ timeout: 5000 });
    await dialog.getByRole("combobox", { expanded: true }).press("Escape");
  };

  await headers.press("Space");
  await replaceHeaders('{"X-Test":17}', "X-Test");
  await discover.press("Enter");
  await page.getByText("自定义 Headers 的值必须都是字符串", { exact: true }).last().waitFor();
  if ((await payloads()).length) throw new Error("Enabled invalid headers reached discovery");

  await headers.press("Space");
  await lines.waitFor({ state: "hidden" });
  await fetchAndCloseList();
  const [disabled] = await payloads();
  if (disabled.custom_headers_enabled || Object.keys(disabled.custom_headers).length)
    throw new Error("Disabled custom headers were sent");

  await headers.press("Space");
  await page.waitForFunction(() => document.querySelector(".monaco-editor .view-lines")?.textContent.includes("17"));
  await replaceHeaders('{"X-Test":"fixture-ok"}', "fixture-ok");
  await fetchAndCloseList();
  const requests = await payloads();
  if (requests.length !== 2 || !requests[1].custom_headers_enabled || requests[1].custom_headers["X-Test"] !== "fixture-ok")
    throw new Error("Enabled valid headers were not sent exactly once");
  if (await page.evaluate(() => window.modelJsonDraftFixture.writes)) throw new Error("Discovery must not save the draft");
  return { passed: true, enabledInvalidRequests: 0, disabledInvalidRequests: 1, enabledValidRequests: 1, savedModels: 0 };
}
