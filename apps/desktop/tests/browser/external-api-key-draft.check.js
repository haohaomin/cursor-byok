// Real settings-card behavior with a closed, synthetic External API only.
// Every submitted key is a test marker; no real key or service is involved.
async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  await page.goto(new URL("/__byok-api__/tests/browser/connection-settings.html?externalApiDraft=fixture#/", page.url()).href);
  await page.getByRole("link", { name: "系统设置", exact: true }).waitFor();
  await page.evaluate(() => {
    const fallback = window.fetch;
    const f = window.externalApiDraft = { saved: { enabled: false, api_key: "fixture-original-key" }, reads: [], writes: [], holdRead: false, holdWrite: false, releaseRead: null, releaseWrite: null, parsed: 0 };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path !== "/__byok-api__/api/settings/external-api") return fallback(input, init);
      const method = init?.method || "GET";
      if (method === "GET") {
        const snapshot = { ...f.saved };
        f.reads.push(snapshot);
        if (f.holdRead) await new Promise(resolve => f.releaseRead = resolve);
        const delivered = Response.json(snapshot);
        const json = delivered.json.bind(delivered);
        delivered.json = async () => { const data = await json(); f.parsed++; return data; };
        return delivered;
      }
      if (method !== "PUT") throw Error("Unexpected fixture route");
      const body = JSON.parse(String(init.body));
      if (body.enabled !== false || !/^fixture-[a-z-]+$/.test(body.api_key)) throw Error("The synthetic API must remain closed");
      f.writes.push(body);
      if (f.holdWrite) {
        const ok = await new Promise(resolve => f.releaseWrite = resolve);
        if (!ok) return Response.json({ message: "Fixture External API write failed" }, { status: 503 });
      }
      f.saved = body;
      return Response.json(f.saved);
    };
  });
  const card = page.getByText("外部 API", { exact: true }).locator("xpath=ancestor::section[1]");
  const key = card.locator("input[type=password]");
  const save = card.getByRole("button", { name: "保存", exact: true });
  const enabled = card.getByRole("switch", { name: "开启外部 API", exact: true });
  const back = async () => {
    await page.getByRole("link", { name: "系统设置", exact: true }).click();
    await card.waitFor();
  };
  const away = async () => {
    await page.getByRole("link", { name: "数据概览", exact: true }).click();
    await card.waitFor({ state: "hidden" });
    await page.waitForTimeout(350);
  };
  const parsed = n => page.waitForFunction(n => window.externalApiDraft.parsed === n, n);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await back();
  await parsed(1);
  await key.fill("fixture-edited-key");
  await away();
  await back();
  await parsed(2);
  await settle();
  check(await key.inputValue() === "fixture-edited-key", "A return-visit read discarded the unsaved External API key");
  check(await save.isEnabled() && await enabled.getAttribute("aria-checked") === "false", "Draft must remain saveable and service closed");
  check(await page.evaluate(() => window.externalApiDraft.writes.length) === 0, "Navigation should not write");
  // Revisit with a delayed old snapshot, then complete an explicit save.
  await away();
  await page.evaluate(() => { window.externalApiDraft.holdRead = true; });
  await back();
  await page.waitForFunction(() => typeof window.externalApiDraft.releaseRead === "function");
  await save.click();
  await page.waitForFunction(() => window.externalApiDraft.writes.length === 1);
  await save.waitFor();
  await page.evaluate(() => window.externalApiDraft.releaseRead());
  await parsed(3);
  await settle();
  check(await key.inputValue() === "fixture-edited-key" && await save.isDisabled(), "A delayed snapshot reverted acknowledged key");
  // A pending (failed) save must also retain the user's retryable draft.
  await key.fill("fixture-retry-key");
  await page.evaluate(() => { window.externalApiDraft.holdWrite = true; });
  await save.click();
  await page.waitForFunction(() => typeof window.externalApiDraft.releaseWrite === "function");
  await away();
  await back();
  await settle();
  check(await page.evaluate(() => window.externalApiDraft.reads.length) === 3, "A return GET competed with pending save");
  check(await key.isDisabled() && await key.inputValue() === "fixture-retry-key", "Pending save lost its locked key");
  await page.evaluate(() => { window.externalApiDraft.holdWrite = false; window.externalApiDraft.releaseWrite(false); });
  await save.waitFor();
  check(await save.isEnabled() && await key.inputValue() === "fixture-retry-key", "Failure erased the key draft");
  await save.click();
  await save.waitFor();
  await page.waitForFunction(() => window.externalApiDraft.writes.length === 3);
  const result = await page.evaluate(() => window.externalApiDraft.writes.map(x => x.api_key));
  check(result.join() === "fixture-edited-key,fixture-retry-key,fixture-retry-key", "Unexpected synthetic write sequence");
  check(await save.isDisabled() && await enabled.getAttribute("aria-checked") === "false", "Final receipt must be clean and API closed");
  return { passed: true, writes: result.length, reads: 3, closed: true };
}
