// The MCP fixture intercepts configuration writes; no real backend exists.
async page => {
  const root = new URL("/__byok-api__/tests/browser/mcp.html#/mcp", page.url());
  const samples = [];
  const target = "Fixture backend A", renamed = "Fixture changed backend A", other = "Fixture backend B";
  const dialog = page.getByRole("alertdialog", { name: "删除 MCP 后端？", exact: true });
  const confirm = dialog.getByRole("button", { name: "确认", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  const deletion = name => page.getByText(name, { exact: true }).locator("..").locator("button").filter({ hasText: /^删除$/ });
  const state = () => page.evaluate(() => ({
    settings: window.mcpFixture.settings.backends.map(b => b.name),
    writes: window.mcpFixture.writes.map(w => ({ revision: w.revision, names: w.backends.map(b => b.name) })),
    unexpected: window.mcpDeleteRevisionProbe.unexpected,
  }));
  for (const mode of ["changed", "removed"]) {
    await page.goto(root.href);
    await page.getByRole("heading", { name: "MCP 网关", exact: true }).waitFor();
    await page.evaluate(({ target, other, renamed, mode }) => {
      const prior = window.fetch.bind(window);
      const fixture = window.mcpFixture;
      const a = { id: "fixture-a", name: target, url: "https://fixture.invalid/a", enabled: false, has_token: false };
      const b = { id: "fixture-b", name: other, url: "https://fixture.invalid/b", enabled: false, has_token: false };
      fixture.settings = { revision: "before-confirm", enabled: false, backends: [a, b] };
      fixture.writes = [];
      const probe = window.mcpDeleteRevisionProbe = { pending: false, release: null, unexpected: [] };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/__byok-api__/api/mcp" && method === "GET" && probe.pending) {
          probe.pending = false;
          return new Promise(resolve => { probe.release = () => {
            fixture.settings = { revision: "after-refresh", enabled: false,
              backends: mode === "changed" ? [{ ...a, name: renamed, url: "https://fixture.invalid/changed" }, b] : [b] };
            probe.release = null;
            resolve(Response.json(fixture.settings));
          }; });
        }
        if (method !== "GET" && !(url.pathname === "/__byok-api__/api/mcp" && method === "PUT")) {
          probe.unexpected.push([method, url.pathname]); throw new Error("Fixture blocks other writes and commands");
        }
        return prior(input, init);
      };
    }, { target, other, renamed, mode });
    await refresh.click();
    await page.getByText(target, { exact: true }).waitFor();
    await page.evaluate(() => { window.mcpDeleteRevisionProbe.pending = true; });
    await refresh.click();
    await page.waitForFunction(() => typeof window.mcpDeleteRevisionProbe.release === "function");
    await deletion(target).click();
    await dialog.getByText(target, { exact: true }).waitFor();
    await page.evaluate(() => window.mcpDeleteRevisionProbe.release());
    if (mode === "changed") await page.getByText(renamed, { exact: true }).waitFor();
    else await page.getByRole("button", { name: "编辑 MCP 后端: " + target, exact: true }).waitFor({ state: "detached" });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The dialog still names the pre-refresh target; confirmation must not use
    // the newer settings revision to perform a deletion the user has not reviewed.
    await confirm.click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(200);
    const stale = await state();
    const blocked = await dialog.isVisible() && await dialog.getByRole("alert").count() > 0 && stale.writes.length === 0;
    let freshWorks = false;
    if (blocked) {
      await cancel.click();
      if (mode === "changed") {
        await deletion(renamed).click();
        await dialog.getByText(renamed, { exact: true }).waitFor();
        await confirm.click();
        await dialog.waitFor({ state: "hidden" });
        const fresh = await state();
        freshWorks = fresh.writes.length === 1 && fresh.writes[0].revision === "after-refresh"
          && fresh.settings.join() === other;
      } else {
        const after = await state();
        freshWorks = after.writes.length === 0 && after.settings.join() === other;
      }
    }
    samples.push({ mode, stale, blocked, freshWorks });
  }
  if (samples.some(s => !s.blocked || !s.freshWorks || s.stale.unexpected.length)) {
    throw new Error("MCP deletion used the revision of an unreviewed target: " + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
