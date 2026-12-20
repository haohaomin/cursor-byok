// The channels fixture uses real settings UI with local synthetic API responses.
async page => {
  const base = new URL('/__byok-api__/tests/browser/channels.html', page.url());
  await page.goto(`${base.href}#/harness/cursor`);
  await page.getByRole('button', { name: '新建渠道', exact: true }).waitFor();
  await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    window.channelFixture.catalog.channels = ['Alpha', 'Beta'].map((name, sort_order) => ({
      id: name.toLowerCase(), name, sort_order, model_hashes: [], type: 'openai',
      base_url: 'https://example.test', api_key: 'synthetic', use_full_url: false,
      openai_endpoint: '/v1/responses', custom_headers_enabled: false, custom_headers: {},
    }));
    const underlying = window.fetch;
    const probe = window.channelMeasurementProbe = { requests: [], hold: true, finish: null, failNext: false };
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      const match = url.pathname.match(/^\/__byok-api__\/api\/channels\/(alpha|beta)\/discover$/);
      if (!match || init?.method !== 'POST') return underlying(input, init);
      const id = match[1];
      probe.requests.push(id);
      if (probe.hold) {
        probe.hold = false;
        return new Promise(resolve => { probe.finish = response => { probe.finish = null; resolve(Response.json(response)); }; });
      }
      if (probe.failNext) {
        probe.failNext = false;
        return Response.json({ message: 'Synthetic catalog failure' }, { status: 502 });
      }
      return Response.json({ models: [], elapsed_ms: 47 });
    };
    await appStore.refresh();
  });
  const header = name => page.getByRole('button', { name: `${name} · 0`, exact: true }).locator('../..');
  const requests = () => page.evaluate(() => window.channelMeasurementProbe.requests.join(','));
  await header('Alpha').getByRole('button', { name: '目录测速', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.channelMeasurementProbe.finish));
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '全部目录测速', exact: true }).click();
  await page.getByRole('button', { name: '更多', exact: true }).click();
  const batchPending = page.getByRole('menuitem', { name: '测速中…', exact: true });
  const observed = await requests();
  if (observed !== 'alpha') throw new Error(`Duplicate or out-of-order directory requests while Alpha was pending: ${observed}`);
  if (!await batchPending.isDisabled()) throw new Error('The batch completed before its shared first measurement');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.channelMeasurementProbe.finish({ models: ['from-first-request'], elapsed_ms: 31 }));
  await header('Alpha').getByText('目录 1 个模型 · 31 ms', { exact: true }).waitFor();
  await header('Beta').getByText('目录 0 个模型 · 47 ms', { exact: true }).waitFor();
  if (await requests() !== 'alpha,beta') throw new Error('Batch skipped or duplicated a measurement');
  await header('Alpha').getByRole('button', { name: '目录测速', exact: true }).click();
  await header('Alpha').getByText('目录 0 个模型 · 47 ms', { exact: true }).waitFor();
  if (await requests() !== 'alpha,beta,alpha') throw new Error('A completed measurement blocked a fresh request');
  await page.evaluate(() => { window.channelMeasurementProbe.hold = true; });
  await header('Alpha').getByRole('button', { name: '目录测速', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.channelMeasurementProbe.finish));
  await header('Alpha').getByRole('button', { name: '编辑渠道', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '编辑渠道', exact: true });
  await edit.getByRole('textbox', { name: '服务器地址', exact: true }).fill('https://other.example.test');
  await edit.getByRole('button', { name: '保存', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  await page.evaluate(() => { window.channelMeasurementProbe.failNext = true; });
  await header('Alpha').getByRole('button', { name: '目录测速', exact: true }).click();
  await header('Alpha').getByRole('alert').filter({ hasText: 'Synthetic catalog failure' }).waitFor();
  await header('Alpha').getByRole('button', { name: '目录测速', exact: true }).click();
  await header('Alpha').getByText('目录 0 个模型 · 47 ms', { exact: true }).waitFor();
  await page.evaluate(() => window.channelMeasurementProbe.finish({ models: ['outdated'], elapsed_ms: 101 }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await header('Alpha').getByText('目录 0 个模型 · 47 ms', { exact: true }).count() !== 1) throw new Error('A stale configuration result replaced the newer retry');
  if (await requests() !== 'alpha,beta,alpha,alpha,alpha,alpha') throw new Error('A different configuration or failed request prevented a fresh measurement');
  return { passed: true, requests: await requests() };
}
