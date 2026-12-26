async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const base = new URL(page.url()); base.hash = '/mcp'; base.search = '?locale=zh-CN';
  await page.setViewportSize({ width: 820, height: 558 }); await page.goto(base.href); await page.reload();
  await page.getByText('还没有 MCP 后端', { exact: true }).waitFor({ timeout: 60000 });
  await page.evaluate(() => {
    const fixture = window.mcpFixture;
    fixture.settings = { revision: 'initial', enabled: true, backends: [
      { id: 'existing', name: 'alpha', url: 'https://original.example/mcp', enabled: true, has_token: true },
      { id: 'untouched', name: 'other', url: 'https://other.example/mcp', enabled: true, has_token: false },
    ] };
    const fetch = window.fetch;
    window.mcpReadGate = null;
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      const gate = window.mcpReadGate;
      if (gate && url.pathname.endsWith('/api/mcp') && (!init?.method || init.method === 'GET')) {
        gate.started = true;
        const response = await fetch(input, init);
        await new Promise(resolve => { gate.release = resolve; });
        window.mcpReadGate = null;
        return response;
      }
      return fetch(input, init);
    };
  });
  const refresh = page.getByRole('button', { name: '刷新', exact: true });
  const editor = page.getByRole('dialog', { name: '编辑 MCP 后端', exact: true });
  const name = editor.getByRole('textbox', { name: '后端名称', exact: true });
  const save = editor.getByRole('button', { name: '保存', exact: true });
  const cancel = editor.getByRole('button', { name: '取消', exact: true });
  const open = (name) => page.getByRole('button', { name: '编辑 MCP 后端: '+name, exact: true });
  const holdRefresh = async (revision, targetName, targetUrl) => {
    await page.evaluate(({revision, targetName, targetUrl}) => {
      const fixture = window.mcpFixture;
      fixture.settings.revision = revision;
      fixture.settings.backends[0].name = targetName;
      fixture.settings.backends[0].url = targetUrl;
      window.mcpReadGate = { started: false };
    }, {revision, targetName, targetUrl});
    await refresh.click();
    await page.waitForFunction(() => window.mcpReadGate?.started && window.mcpReadGate.release);
  };
  const releaseRefresh = async () => {
    await page.evaluate(() => window.mcpReadGate.release());
    await page.waitForFunction(() => window.mcpReadGate === null);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  await refresh.click(); await open('alpha').waitFor();
  // GET began before opening the editor. The new revision is published while
  // its independent form draft is still based on the older target.
  await holdRefresh('server-new', 'external', 'https://new.example/mcp');
  await open('alpha').click(); await name.fill('my-draft');
  await releaseRefresh(); await open('external').waitFor();
  await save.click();
  await page.waitForFunction(() => window.mcpFixture.writes.length > 0 || document.querySelector('[role="dialog"] [role="alert"]'));
  const after = await page.evaluate(() => ({ writes: window.mcpFixture.writes, settings: window.mcpFixture.settings }));
  check(after.writes.length === 0, 'stale draft sent with a refreshed revision: '+JSON.stringify(after.writes));
  check(after.settings.backends[0].name === 'external' && after.settings.backends[0].url === 'https://new.example/mcp' && after.settings.backends[0].has_token, 'external changes were overwritten');
  await editor.getByRole('alert').filter({ hasText: 'MCP 配置已变更，请刷新后再试。' }).waitFor();
  check(await name.inputValue() === 'my-draft', 'stale conflict discarded editable draft');
  await save.click();
  check(await page.evaluate(() => window.mcpFixture.writes.length) === 0, 'repeat stale save issued write');
  await cancel.click(); await refresh.click(); await open('external').click();
  await name.fill('reviewed'); await save.click(); await editor.waitFor({ state:'hidden' });
  check(await page.evaluate(() => window.mcpFixture.writes.length === 1 && window.mcpFixture.settings.backends[0].name === 'reviewed' && window.mcpFixture.settings.backends[0].url === 'https://new.example/mcp' && window.mcpFixture.settings.backends[1].name === 'other' && window.mcpFixture.settings.backends[0].has_token && !Object.hasOwn(window.mcpFixture.writes[0].backends[0], 'token')), 'reviewed retry failed to preserve refreshed state');
  // A revision change can represent a credential change even with identical
  // visible fields (the view never includes saved tokens).
  await holdRefresh('opaque-change', 'reviewed', 'https://new.example/mcp');
  await open('reviewed').click(); await name.fill('opaque-draft');
  await releaseRefresh();
  await page.waitForFunction(() => !window.mcpReadGate);
  await save.click();
  await page.waitForFunction(() => window.mcpFixture.writes.length > 1 || document.querySelector('[role="dialog"] [role="alert"]'));
  check(await page.evaluate(() => window.mcpFixture.writes.length) === 1, 'visually unchanged refreshed revision was not guarded');
  check(await name.inputValue() === 'opaque-draft', 'opaque conflict lost draft');
  await cancel.click();
  // Same-revision refresh should not prevent editing.
  await holdRefresh('opaque-change', 'reviewed', 'https://new.example/mcp');
  await open('reviewed').click(); await name.fill('same-revision');
  await releaseRefresh(); await save.click(); await editor.waitFor({ state:'hidden' });
  check(await page.evaluate(() => window.mcpFixture.writes.length === 2 && window.mcpFixture.writes[1].revision === 'opaque-change' && window.mcpFixture.settings.backends[0].name === 'same-revision'), 'same-revision refresh blocked a valid edit');
  return {passed:true,scenarios:['late refresh stale editor blocked','repeat conflict retains draft','cancel/reopen and save refreshed target','opaque revision changes blocked','same revision refresh allowed'],scope:'real React UI with synthetic CAS responses; no MCP backend contacted'};
}
