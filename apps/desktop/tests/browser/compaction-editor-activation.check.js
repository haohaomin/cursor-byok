// Real cached compaction form, with only synthetic management reads and patches.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  await page.goto(new URL("/__byok-api__/tests/browser/compaction.html#/settings", page.url()).href);
  const card = page.getByText("自动压缩设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const field = label => card.getByRole("textbox", { name: label, exact: true });
  const timeout = field("自动压缩超时（秒）");
  const output = field("自动压缩摘要输出上限（token）");
  const nav = async (name, state) => {
    await page.getByRole("link", { name, exact: true }).click();
    await card.waitFor({ state });
  };
  const away = async () => {
    await nav("数据概览", "hidden");
    await page.waitForTimeout(350);
  };
  const back = () => nav("系统设置", "visible");
  const waitRead = count => page.waitForFunction(count => window.compactionActivation?.reads.length >= count, count);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await edit.click();
  await timeout.fill("600");
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.compactionActivation = { reads: [], parsed: 0, hold: false, release: null };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === "/__byok-api__/api/settings/compaction" && init?.method === "PATCH" && window.compactionActivation.holdWrite) {
        await new Promise(resolve => { window.compactionActivation.releaseWrite = resolve; });
      }
      const response = await fetch(input, init);
      if (path !== "/__byok-api__/api/settings/compaction" || (init?.method || "GET") !== "GET") return response;
      const snapshot = await response.json();
      const state = window.compactionActivation;
      state.reads.push(snapshot);
      if (state.hold) await new Promise(resolve => { state.release = resolve; });
      const delivered = Response.json(snapshot);
      const json = delivered.json.bind(delivered);
      delivered.json = async () => { const result = await json(); state.parsed++; return result; };
      return delivered;
    };
  });
  await away();
  // Simulate an independent management client changing only output limit.
  await page.evaluate(() => { window.compactionFixture.settings.auto_compaction_output_tokens = 32768; });
  await back();
  await waitRead(1);
  await page.waitForFunction(() => window.compactionActivation.parsed === 1);
  await settle();
  const beforeSave = { timeout: await timeout.inputValue(), output: await output.inputValue() };
  check(beforeSave.timeout === "600" && beforeSave.output === "16384",
    "A page read overwrote an open compaction editor: " + JSON.stringify(beforeSave));
  check(await page.evaluate(() => window.compactionFixture.patches.length) === 0, "Navigation wrote settings");
  await save.click();
  await card.getByText("600", { exact: true }).waitFor();
  check(await card.getByText("32768", { exact: true }).count() === 1, "An untouched field overwrote independently updated output limit");
  const patch = await page.evaluate(() => window.compactionFixture.patches.at(-1));
  check(JSON.stringify(patch) === '{"auto_compaction_timeout_secs":600}', "Patch changed fields untouched by the editor: " + JSON.stringify(patch));
  // A delayed refresh with a stale value may not undo the acknowledged save.
  await edit.click();
  await timeout.fill("900");
  await away();
  await page.evaluate(() => { window.compactionActivation.hold = true; });
  await back();
  await waitRead(2);
  await page.waitForFunction(() => typeof window.compactionActivation.release === "function");
  await save.click();
  await card.getByText("900", { exact: true }).waitFor();
  await page.evaluate(() => window.compactionActivation.release());
  await page.waitForFunction(() => window.compactionActivation.parsed === 2);
  await settle();
  check(await card.getByText("900", { exact: true }).count() === 1, "Late read reverted the confirmed timeout");
  await edit.click();
  check(await timeout.inputValue() === "900" && await output.inputValue() === "32768", "Editor initialized from stale data");
  // Reopen while a later patch is still pending, then fail and retry it.
  await timeout.fill("1200");
  await page.evaluate(() => {
    window.compactionActivation.holdWrite = true;
    window.compactionFixture.failSave = true;
  });
  await save.click();
  await page.waitForFunction(() => typeof window.compactionActivation.releaseWrite === "function");
  await away();
  await back();
  await settle();
  const readsWhileSaving = await page.evaluate(() => window.compactionActivation.reads.length);
  check(readsWhileSaving === 2, "Reactivation started a competing read while the patch was pending");
  check(await timeout.isDisabled() && await timeout.inputValue() === "1200", "Pending write dropped the locked draft");
  await page.evaluate(() => {
    window.compactionActivation.holdWrite = false;
    window.compactionActivation.releaseWrite();
  });
  await save.waitFor();
  check(await timeout.isEditable() && await timeout.inputValue() === "1200", "Rejected patch lost the draft");
  await save.click();
  await card.getByText("1200", { exact: true }).waitFor();
  const attempts = await page.evaluate(() => window.compactionFixture.patches);
  check(attempts.length === 4 && JSON.stringify(attempts[2]) === '{"auto_compaction_timeout_secs":1200}'
    && JSON.stringify(attempts[3]) === JSON.stringify(attempts[2]), "Expected original patch and unchanged retry");
  return { passed: true, beforeSave, patch, confirmed: "1200", readsWhileSaving, writes: attempts.length };
}
