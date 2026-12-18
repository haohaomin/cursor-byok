async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const card = page.getByText("Token 定价", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const input = card.getByRole("spinbutton", { name: "输入价格（$/1M）", exact: true });
  const row = card.getByText("mock-gpt", { exact: true }).locator("xpath=../..");
  const output = row.getByRole("spinbutton", { name: "输出", exact: true });
  const snapshot = () => page.evaluate(() => {
    const { state, reads, writes } = window.atomicPricingFixture;
    return { state, reads, writes };
  });
  const waitForWrite = (count) => page.waitForFunction(count =>
    window.atomicPricingFixture.pending.length >= count, count);
  const respond = (index, success) => page.evaluate(({ index, success }) =>
    window.atomicPricingFixture.pending[index].respond(success), { index, success });

  await edit.click();
  const original = await snapshot();
  const newGlobalInput = original.state.global.input_per_million + 3;
  const newModelOutput = original.state.models[0].output_per_million + 5;
  await input.fill(String(newGlobalInput));
  await output.fill(String(newModelOutput));
  await save.click();
  await waitForWrite(1);
  const disabledWhileSaving = await input.isDisabled() && await output.isDisabled();
  await respond(0, false);
  await page.getByText("Fixture pricing write failed", { exact: true }).waitFor({ state: "visible" });
  await save.waitFor({ state: "visible" });
  const failed = await snapshot();
  const paths = failed.writes.map(write => write.path);
  check(paths.length === 1 && paths[0] === "/settings/token-pricing"
    && JSON.stringify(failed.state) === JSON.stringify(original.state),
  `Failed save issued ${JSON.stringify(paths)}; global ${original.state.global.input_per_million}→${failed.state.global.input_per_million}, model ${original.state.models[0].output_per_million}→${failed.state.models[0].output_per_million}`);
  check(disabledWhileSaving, "The pricing draft was editable while the request was pending");
  check(await input.isEditable() && await input.inputValue() === String(newGlobalInput)
    && await output.isEditable() && await output.inputValue() === String(newModelOutput), "Failure did not preserve both editable drafts");
  check(failed.reads.length > 0 && failed.reads.every(path => path === "/settings/token-pricing"),
    "Initial state used separate pricing reads instead of one snapshot");

  await save.click();
  await waitForWrite(2);
  const retry = await snapshot();
  check(retry.writes.length === 2 && retry.writes[1].path === "/settings/token-pricing"
    && JSON.stringify(retry.writes[0].body) === JSON.stringify(retry.writes[1].body),
    "Retry did not send exactly one identical pricing snapshot");
  await respond(1, true);
  await edit.waitFor({ state: "visible" });
  const saved = await snapshot();
  check(saved.state.global.input_per_million === newGlobalInput && saved.state.models[0].output_per_million === newModelOutput,
    "Successful response did not persist both global and model prices");
  await edit.click();
  check(await input.inputValue() === String(newGlobalInput) && await output.inputValue() === String(newModelOutput),
    "The next editor did not read the saved pair from the same store snapshot");
  return { passed: true, scenarios: ["one snapshot read", "one request with atomic failure", "locked drafts while pending", "failure preserves both drafts", "identical one-request retry", "both saved values reload into the editor"] };
}
