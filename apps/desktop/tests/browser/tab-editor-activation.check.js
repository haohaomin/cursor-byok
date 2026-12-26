// Exercise the real cached Settings page with synthetic connection management.
// All captured saves are fixture-only; no real TAB service is accessed.
async page => {
  const check = (condition, reason) => { if (!condition) throw Error(reason); };
  await page.goto(new URL('/__byok-api__/tests/browser/connection-settings.html#/settings', page.url()).href);
  const tab = page.getByText("TAB 设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = tab.getByRole("button", { name: "编辑", exact: true });
  const input = tab.getByRole("textbox", { name: "TAB 服务地址" });
  const save = tab.getByRole("button", { name: "保存", exact: true });
  const cancel = tab.getByRole("button", { name: "取消", exact: true });
  const away = async () => {
    await page.getByRole("link", { name: "数据概览", exact: true }).click();
    await tab.waitFor({ state: "hidden" });
    await page.waitForTimeout(350);
  };
  const back = async () => {
    await page.getByRole("link", { name: "系统设置", exact: true }).click();
    await tab.waitFor();
  };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const savedAddress = "https://previous-tab.invalid";
  const unsavedAddress = "https://unsaved-tab.invalid";
  const newAddress = "https://confirmed-tab.invalid";
  await edit.click();
  await input.fill(unsavedAddress);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.tabActivation = { reads: [], parsed: 0, release: null, hold: true };
    window.fetch = async (input, init) => {
      const pathname = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const response = await fetch(input, init);
      if (pathname !== "/__byok-api__/api/settings/tab" || (init?.method || "GET") !== "GET") return response;
      const snapshot = await response.json();
      const state = window.tabActivation;
      state.reads.push(snapshot.address);
      if (state.hold) await new Promise(resolve => { state.release = resolve; });
      const delivered = Response.json(snapshot);
      const parse = delivered.json.bind(delivered);
      delivered.json = async () => { const payload = await parse(); state.parsed++; return payload; };
      return delivered;
    };
  });
  const waitRead = count => page.waitForFunction(count => window.tabActivation.reads.length >= count && typeof window.tabActivation.release === "function", count);
  const deliverRead = async count => {
    await page.evaluate(() => { const release = window.tabActivation.release; window.tabActivation.release = null; release(); });
    await page.waitForFunction(count => window.tabActivation.parsed >= count, count);
    await settle();
  };
  const writes = () => page.evaluate(() => window.connectionSettingsFixture.tab.length);
  await away();
  await back();
  await waitRead(1);
  await deliverRead(1);
  const afterReturn = await input.inputValue();
  check(afterReturn === unsavedAddress, "Return visit overwrote the open TAB draft: " + afterReturn);
  check(await writes() === 0, "Navigation must not save");
  await cancel.click();
  await tab.getByText(savedAddress, { exact: true }).waitFor();
  // While editing again, hold a fresh read captured on return. Complete the
  // save first and then deliver the older snapshot to the refreshed page.
  await edit.click();
  await input.fill(newAddress);
  await away();
  await back();
  await waitRead(2);
  await save.click();
  await page.waitForFunction(() => window.connectionSettingsFixture.tab.length === 1);
  const sent = await page.evaluate(() => window.connectionSettingsFixture.tab[0].body.address);
  check(sent === newAddress, "Unexpected synthetic save body: " + sent);
  await page.evaluate(() => window.connectionSettingsFixture.tab[0].respond(true));
  await tab.getByText(newAddress, { exact: true }).waitFor();
  await deliverRead(2);
  const confirmed = await tab.getByText(newAddress, { exact: true }).count() === 1;
  check(confirmed, "A pre-save read erased the confirmed TAB setting");
  await edit.click();
  check(await input.inputValue() === newAddress, "The next editor used the stale settings snapshot");
  check(await writes() === 1, "A return visit caused an additional write");
  // Also exercise reactivating during an already-issued save. The pending
  // write owns the form; no return-visit read should compete with it.
  const retryAddress = "https://retry-tab.invalid";
  await input.fill(retryAddress);
  await save.click();
  await page.waitForFunction(() => window.connectionSettingsFixture.tab.length === 2);
  await away();
  await back();
  await settle();
  const pendingReads = await page.evaluate(() => window.tabActivation.reads.length);
  check(pendingReads === 2, "A return visit started a read while saving");
  check(await input.isDisabled() && await input.inputValue() === retryAddress, "Pending save lost its locked draft");
  await page.evaluate(() => window.connectionSettingsFixture.tab[1].respond(false));
  await save.waitFor();
  check(await input.isEditable() && await input.inputValue() === retryAddress, "Failed save lost its draft after reactivation");
  await save.click();
  await page.waitForFunction(() => window.connectionSettingsFixture.tab.length === 3);
  const retryBody = await page.evaluate(() => window.connectionSettingsFixture.tab[2].body.address);
  check(retryBody === retryAddress, "Retry did not submit the same edited value");
  await page.evaluate(() => window.connectionSettingsFixture.tab[2].respond(true));
  await tab.getByText(retryAddress, { exact: true }).waitFor();
  return { passed: true, afterReturn, confirmed, pendingReads, retryBody, writes: await writes(),
    observedReads: await page.evaluate(() => window.tabActivation.reads) };
}
