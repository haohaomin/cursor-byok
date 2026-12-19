// Run against a local management page. All model and connectivity data is synthetic.
async page => {
  const url = new URL("/__byok-api__/#/harness/cursor", page.url());
  if (url.hostname !== "127.0.0.1") throw new Error("Use a local test console");
  const results = [];
  for (const locale of ["zh-CN", "en-US", "pt-BR", "ru-RU"]) {
    const context = await page.context().browser().newContext({
      locale, colorScheme: "light", viewport: { width: 820, height: 558 },
    });
    try {
      const editor = await context.newPage();
      editor.setDefaultTimeout(5000);
      const name = "Long model name ".repeat(12).trim();
      await editor.route("**/api/harness/cursor/status", route => route.fulfill({
        json: { platform: "macos", ca: "ready", configured_models: 1, enabled_models: 1,
          integration: "disabled", settings_applied: false, proxy_url: null, ca_install_command: null },
      }));
      await editor.route("**/api/models", route => route.fulfill({
        json: [{ display_name: name, model_id: "test-model", model_hash: "fixture", type: "openai",
          base_url: "https://test.invalid", tooltip_data: "demo", enabled: true, openai_endpoint: "/v1/chat/completions" }],
      }));
      let finish;
      const response = new Promise(resolve => { finish = resolve; });
      await editor.route("**/api/models/fixture/test/*", async route => {
        await response;
        await route.fulfill({ json: { tokens_per_second: 234.5, duration_ms: 100, output_tokens: 10 } });
      });
      await editor.goto(new URL("#/calls", url).href);
      await editor.locator("main").waitFor();
      const positions = await editor.evaluate(({ name, hash }) => new Promise((resolve, reject) => {
        const end = performance.now() + 5000;
        const tops = [];
        function sample() {
          const label = Array.from(document.querySelectorAll("main [data-index] *"))
            .find(node => node.childElementCount === 0 && node.textContent === name);
          if (label?.getClientRects().length) tops.push(label.getBoundingClientRect().top);
          if (tops.length === 4) resolve(tops);
          else if (performance.now() > end) reject(new Error("Model row did not appear"));
          else requestAnimationFrame(sample);
        }
        location.hash = hash;
        requestAnimationFrame(sample);
      }), { name, hash: url.hash });
      if (Math.max(...positions) - Math.min(...positions) > 1) {
        throw new Error(JSON.stringify({ locale, positions }));
      }
      const label = editor.getByText(name, { exact: true });
      await label.hover();
      const actions = label.locator("..").getByRole("button");
      const test = actions.first();
      const edit = actions.nth(1);
      const before = await edit.boundingBox();
      const pending = editor.waitForRequest("**/api/models/fixture/test/*");
      await test.click();
      await pending;
      const during = await edit.boundingBox();
      finish();
      await editor.getByText(/tokens\/s/).first().waitFor();
      const after = await edit.boundingBox();
      const text = await label.boundingBox();
      if (text.width === 0 || text.x + text.width > (await test.boundingBox()).x ||
          [during, after].some(box => Math.abs(box.x - before.x) > 1 || Math.abs(box.y - before.y) > 1)) {
        throw new Error(JSON.stringify({ locale, before, during, after, text }));
      }
      results.push(locale);
    } finally {
      await context.close();
    }
  }
  return results;
}
