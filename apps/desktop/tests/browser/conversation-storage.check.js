async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const base = new URL('/__byok-api__/tests/browser/connection-settings.html#/harness/cursor', page.url());
  await page.setViewportSize({ width: 820, height: 558 });
  await page.goto(base.href);
  const settings = page.getByRole('link', { name: '系统设置', exact: true });
  await settings.waitFor();
  // Intercept every destructive request. The fixture never delegates a DELETE.
  await page.evaluate(() => {
    const prior = window.fetch;
    const probe = window.cleanupProbe = { reads: 0, deletes: [], other: [], release: null };
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === '/__byok-api__/api/settings/storage/conversations') {
        if ((init?.method ?? 'GET') === 'GET') {
          const ticket = 'preview-' + ++probe.reads;
          if (probe.reads === 1) await new Promise(resolve => { probe.release = resolve; });
          return Response.json({ conversation_count: 3, checkpoint_count: 12, content_bytes: 3145728, last_checkpoint: 21, ticket });
        }
        if (init.method === 'DELETE') {
          probe.deletes.push(JSON.parse(init.body));
          if (probe.deletes.length === 1) return Response.json({}, { status: 409 });
          await new Promise(resolve => { probe.release = resolve; });
          return new Response(null, { status: 204 });
        }
      }
      if (init?.method === 'DELETE') {
        probe.other.push(path);
        return Response.json({}, { status: 400 });
      }
      return prior(input, init);
    };
  });
  const button = page.getByRole('button', { name: '预览会话清理' });
  const dialog = page.getByRole('alertdialog', { name: '永久清理全部本地会话？' });
  const confirm = dialog.getByRole('button', { name: '清理全部本地会话', exact: true });
  const accept = dialog.getByText('我了解此操作无法撤销');
  const cancel = dialog.getByRole('button', { name: '取消' });
  await settings.click();
  await button.click();
  await page.waitForFunction(() => !!window.cleanupProbe.release);
  await page.goBack();
  await page.waitForURL(u => u.hash === '#/harness/cursor');
  await page.evaluate(() => { window.cleanupProbe.release(); window.cleanupProbe.release = null; });
  await settings.click();
  await button.waitFor();
  check(!await dialog.isVisible(), 'Late preview reopened after navigation');
  await button.click();
  await dialog.waitFor();
  check((await dialog.innerText()).includes('3 个会话 · 12 个检查点 · 约 3.0 MiB'), 'Preview size or counts missing');
  check(await confirm.isDisabled(), 'Fresh confirmation requires consent');
  await accept.click();
  await cancel.click();
  await button.click();
  await dialog.waitFor();
  check(await confirm.isDisabled(), 'Cancel retained consent');
  await accept.click();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('会话正在使用或数据已变化。请结束任务后重新预览。').waitFor();
  await button.click();
  await dialog.waitFor();
  check(await confirm.isDisabled(), 'Conflict retained consent');
  await accept.click();
  await confirm.click();
  await page.waitForFunction(() => !!window.cleanupProbe.release);
  check(await cancel.isDisabled() && await button.isDisabled(), 'In-flight deletion unlocked');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.cleanupProbe.release());
  await dialog.waitFor({ state: 'hidden' });
  const result = await page.evaluate(() => {
    const { reads, deletes, other } = window.cleanupProbe;
    return { reads, deletes, other };
  });
  check(result.reads === 4 && result.deletes.map(d => d.ticket).join() === 'preview-3,preview-4' &&
    result.deletes.every(d => d.last_checkpoint === 21 && d.conversation_count === 3) && !result.other.length, JSON.stringify(result));
  return result;
}
