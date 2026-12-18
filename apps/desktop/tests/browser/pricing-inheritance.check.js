// Run against a local Vite dev server; the demo intercepts every management request.
async page => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  await page.goto(new URL("/__byok-api__/demo/index.html?locale=zh-CN#/settings", page.url()).href);
  const card = page.getByText("Token 定价", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const globalInput = card.getByRole("spinbutton", { name: "输入价格（$/1M）", exact: true });
  const modelInput = hash => card.getByText(hash, { exact: true })
    .locator("xpath=../..").getByRole("spinbutton", { name: "输入", exact: true });
  const snapshot = () => page.evaluate(async () => {
    const get = key => fetch("/__byok-api__/api/" + key).then(response => response.json());
    return Promise.all([get("settings/pricing"), get("settings/model-pricing"), get("models")]);
  });

  await edit.waitFor();
  const [global, saved, models] = await snapshot();
  const custom = saved[0];
  const inherited = models.find(model => !saved.some(entry => entry.model_hash === model.model_hash));
  check(custom && inherited, "fixture needs both an explicit and an inherited price");
  const next = global.input_per_million + 1;
  const explicit = next + 2;

  await edit.click();
  await globalInput.fill(String(next));
  check(await modelInput(inherited.model_hash).inputValue() === String(next), "inherited model did not follow the global draft");
  check(await modelInput(custom.model_hash).inputValue() === String(custom.input_per_million), "global edit changed a saved override");
  await save.click();
  await edit.waitFor();
  let [current, overrides] = await snapshot();
  check(current.input_per_million === next && JSON.stringify(overrides) === JSON.stringify(saved), "saving global pricing created or changed model overrides");

  await edit.click();
  await modelInput(inherited.model_hash).fill(String(explicit));
  await save.click();
  await edit.waitFor();
  [, overrides] = await snapshot();
  const created = overrides.find(entry => entry.model_hash === inherited.model_hash);
  check(overrides.length === saved.length + 1 && created?.input_per_million === explicit
    && created.output_per_million === global.output_per_million, "explicit model edit was not saved");

  await edit.click();
  await modelInput(inherited.model_hash).fill(String(next));
  await save.click();
  await edit.waitFor();
  [, overrides] = await snapshot();
  check(JSON.stringify(overrides) === JSON.stringify(saved), "matching the global price did not return the model to inheritance");
  return { passed: true, scenarios: 3 };
}
