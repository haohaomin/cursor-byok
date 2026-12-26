async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins', page.url()).href);
  await page.getByRole('button', { name: '账号管理', exact: true }).waitFor();
  await page.evaluate(async () => {
    const fixture = window.managerFixture;
    const plugin = fixture.plugin;
    plugin.resources = []; // All actions below concern synthetic models, not accounts.
    const provider = {
      id: 'partial-provider', pluginId: plugin.id, displayName: 'Synthetic partial provider',
      description: null, providerType: 'fixture', resourceType: null, hasModels: true, configured: true,
      models: ['A', 'B', 'C'].map(letter => ({
        id: 'fixture-model-' + letter, pluginId: plugin.id, pluginName: plugin.name,
        providerId: 'partial-provider', modelId: 'model-' + letter, displayName: 'Fixture ' + letter,
        description: null, icon: '', providerType: 'fixture', maxOutputTokens: null, images: false, enabled: false,
      })),
    };
    plugin.providers = [provider];
    const fallback = window.fetch;
    const probe = window.partialPluginSaveFixture = { writes: [], failB: true, snapshotsAfterFailure: 0, failed: false };
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === '/__byok-api__/api/plugins' && probe.failed) probe.snapshotsAfterFailure++;
      if (path !== '/__byok-api__/api/plugins/fixture.manager/providers/partial-provider/models/enabled' || init?.method !== 'PUT') return fallback(input, init);
      const body = JSON.parse(String(init.body));
      probe.writes.push(body);
      if (body.modelId === 'model-B' && probe.failB) {
        probe.failB = false;
        probe.failed = true;
        return Promise.resolve(Response.json({ message: 'Synthetic model B write failed ' + 'X'.repeat(1000) }, { status: 503 }));
      }
      const model = provider.models.find(m => m.modelId === body.modelId);
      if (!model) throw Error('Unexpected model write');
      model.enabled = body.enabled;
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await page.getByRole('button', { name: '模型管理', exact: true }).click();
  const manager = page.getByRole('dialog', { name: 'Account refresh fixture 模型管理', exact: true });
  await manager.getByRole('button', { name: '模型管理', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Synthetic partial provider 模型管理', exact: true });
  const confirm = dialog.getByRole('button', { name: '确定', exact: true });
  const models = () => page.evaluate(() => window.managerFixture.plugin.providers[0].models.map(m => m.enabled));
  const state = () => page.evaluate(() => {
    const fixture = window.partialPluginSaveFixture;
    return { writes: fixture.writes, snapshotsAfterFailure: fixture.snapshotsAfterFailure };
  });
  const visibleChoices = () => dialog.getByRole('switch').evaluateAll(controls =>
    controls.map(control => control.getAttribute('aria-checked')));
  await dialog.getByRole('button', { name: '全选', exact: true }).click();
  check(JSON.stringify(await visibleChoices()) === '["true","true","true"]', 'Expected all three synthetic draft choices');
  await confirm.click();
  await page.waitForFunction(() => window.partialPluginSaveFixture.failed);
  await confirm.waitFor();
  await page.getByText(/^Synthetic model B write failed/).first().waitFor();
  const partial = await state();
  const requestIds = value => value.writes.map(w => w.modelId);
  check(JSON.stringify(await models()) === '[true,false,false]' &&
    JSON.stringify(requestIds(partial)) === '["model-A","model-B"]', 'Unexpected server-side partial write');
  check(await dialog.getByRole('alert').filter({ hasText: 'Synthetic model B write failed' }).isVisible() &&
    partial.snapshotsAfterFailure > 0,
    'Partial failure was not visible inside the active dialog or not reconciled: ' + JSON.stringify(partial));
  check(JSON.stringify(await visibleChoices()) === '["true","true","true"]', 'Failed write lost the remaining draft choices');
  await page.setViewportSize({ width: 820, height: 558 });
  const failure = dialog.getByRole('alert').filter({ hasText: 'Synthetic model B write failed' });
  const dimensions = await failure.evaluate(element => ({
    scrollHeight: element.scrollHeight, height: element.clientHeight,
    scrollWidth: element.scrollWidth, width: element.clientWidth,
  }));
  const footer = await confirm.boundingBox();
  check(dimensions.height <= 100 && dimensions.scrollHeight > dimensions.height &&
    dimensions.scrollWidth <= dimensions.width + 1 && footer.y >= 0 && footer.y + footer.height <= 558,
    'Oversized error obstructed the model-management controls: ' + JSON.stringify({ dimensions, footer }));
  await confirm.click();
  await page.waitForFunction(() => window.managerFixture.plugin.providers[0].models.every(model => model.enabled));
  await confirm.waitFor();
  const after = await state();
  check(JSON.stringify(requestIds(after)) === '["model-A","model-B","model-B","model-C"]',
    'Retry unnecessarily rewrote an already confirmed model: ' + JSON.stringify(after));
  check(!await dialog.getByRole('alert').filter({ hasText: 'Synthetic model B write failed' }).isVisible(), 'Stale error survived successful retry');
  check(JSON.stringify(await visibleChoices()) === '["true","true","true"]', 'Saved catalog did not match the draft');
  return { passed: true, writes: requestIds(after), afterFailureSnapshots: partial.snapshotsAfterFailure, allEnabled: true };
}
