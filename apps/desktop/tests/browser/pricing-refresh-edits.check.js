// Use the existing synthetic atomic-pricing fixture, with one independent
// fixture client and the real toolbar Refresh. No billing or provider calls.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  await page.goto(new URL("/__byok-api__/tests/browser/pricing-atomic.html#/settings", page.url()).href);
  const card = page.getByText("Token 定价", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  const field = label => card.getByRole("spinbutton", { name: label, exact: true });
  const row = id => card.getByText(id, { exact: true }).locator("xpath=../..");
  const input = field("输入价格（$/1M）");
  const cacheRead = field("缓存读取价格（$/1M）");
  const modelOut = row("mock-gpt").getByRole("spinbutton", { name: "输出", exact: true });
  const modelIn = row("mock-gpt").getByRole("spinbutton", { name: "输入", exact: true });
  const otherInput = row("mock-claude-sonnet").getByRole("spinbutton", { name: "输入", exact: true });
  await edit.click();
  await input.fill("8");
  await modelOut.fill("11");
  await page.evaluate(() => {
    const f = window.atomicPricingFixture;
    f.state = {
      global: { ...f.state.global, cache_read_per_million: 0.75 },
      models: [
        { ...f.state.models[0], input_per_million: 2.25 },
        { model_hash: "mock-claude-sonnet", input_per_million: 13, output_per_million: 22, cache_read_per_million: 0.1, cache_write_per_million: 5 },
      ],
    };
    window.pricingRefreshBefore = f.reads.length;
  });
  await refresh.click();
  await page.waitForFunction(() => window.atomicPricingFixture.reads.length > window.pricingRefreshBefore);
  await refresh.locator("xpath=self::button[not(@disabled)]").waitFor();
  const before = {
    input: await input.inputValue(), cacheRead: await cacheRead.inputValue(),
    modelOut: await modelOut.inputValue(), modelIn: await modelIn.inputValue(), otherInput: await otherInput.inputValue(),
  };
  check(before.input === "8" && before.modelOut === "11", "Refresh lost an edited price");
  await save.click();
  await page.waitForFunction(() => window.atomicPricingFixture.pending.length === 1);
  const [{ path, body }] = await page.evaluate(() => window.atomicPricingFixture.writes);
  const gpt = body.models.find(model => model.model_hash === "mock-gpt");
  const other = body.models.find(model => model.model_hash === "mock-claude-sonnet");
  check(path === "/settings/token-pricing" && body.global.input_per_million === 8 && body.global.cache_read_per_million === 0.75 &&
    gpt?.input_per_million === 2.25 && gpt?.output_per_million === 11 && other?.input_per_million === 13,
    "The atomic save would erase confirmed independent pricing edits: " + JSON.stringify(body));
  check(before.cacheRead === "0.75" && before.modelIn === "2.25" && before.otherInput === "13", "Untouched fields still displayed stale prices");
  await page.evaluate(() => window.atomicPricingFixture.pending[0].respond(true));
  await edit.waitFor();
  await edit.click();
  check(await input.inputValue() === "8" && await cacheRead.inputValue() === "0.75" &&
    await modelIn.inputValue() === "2.25" && await modelOut.inputValue() === "11" && await otherInput.inputValue() === "13",
    "The editor did not reload the merged receipt");
  return { passed: true, writes: 1, before, keptNewOverride: true };
}
