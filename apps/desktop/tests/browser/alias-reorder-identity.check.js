async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/aliases.html?locale=zh-CN#/model-groups', page.url()).href);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.getByRole('button', { name: '新建模型组', exact: true }).waitFor();
  await page.evaluate(async () => {
    const fixture = window.aliasFixture;
    const all = ['A', 'B', 'C'].map((letter, index) => ({
      id: 'alias:drag-' + letter, display_name: 'Synthetic group ' + letter, description: '',
      enabled: true, sticky: true, return_mode: 'new_sessions', sort_order: index,
      created_at_ms: 1, updated_at_ms: 1, targets: [{ id: 'target-' + letter,
        source: { type: 'api', model_hash: 'mock-gpt' }, enabled: true }],
    }));
    const requests = [];
    const fallback = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === '/__byok-api__/api/aliases/order' && init?.method === 'PUT') {
        requests.push(JSON.parse(String(init.body)).ids);
      }
      return fallback(input, init);
    };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    window.aliasDragFixture = {
      requests,
      refresh: async letters => {
        fixture.aliases = letters.map((letter, index) => ({ ...all.find(alias =>
          alias.id === 'alias:drag-' + letter), sort_order: index }));
        await appStore.refreshAliases();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },
    };
    await window.aliasDragFixture.refresh(['A', 'B', 'C']);
  });
  const group = letter => page.locator('main [draggable="true"]').filter({ hasText: 'Synthetic group ' + letter });
  const requests = () => page.evaluate(() => window.aliasDragFixture.requests);
  const refresh = letters => page.evaluate(letters => window.aliasDragFixture.refresh(letters), letters);
  const order = () => page.locator('main [draggable="true"] strong').allTextContents();
  const names = letters => letters.map(letter => 'Synthetic group ' + letter);
  const ids = letters => letters.map(letter => 'alias:drag-' + letter);
  const verifyOrder = async letters => check(JSON.stringify(await order()) === JSON.stringify(names(letters)),
    'Unexpected visible order: ' + JSON.stringify(await order()));
  await group('A').waitFor();
  await verifyOrder(['A', 'B', 'C']);

  // A normal drag also exercises actual mouse press/drag/release.
  await group('A').dragTo(group('C'));
  await page.waitForFunction(() => window.aliasDragFixture.requests.length === 1);
  check(JSON.stringify((await requests())[0]) === JSON.stringify(ids(['B', 'C', 'A'])), 'Normal drag changed the wrong group');
  await verifyOrder(['B', 'C', 'A']);

  // Dispatch the native DOM drag events with one DataTransfer to deterministically
  // interleave an authoritative catalog response, as may happen when a read
  // from another view or a finished connection test completes during drag.
  const heldDrag = async (source, refreshed, destination) => {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await group(source).dispatchEvent('dragstart', { dataTransfer: transfer });
    await refresh(refreshed);
    await verifyOrder(refreshed);
    await group(destination).dispatchEvent('dragover', { dataTransfer: transfer });
    await group(destination).dispatchEvent('drop', { dataTransfer: transfer });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await transfer.dispose();
  };
  await refresh(['A', 'B', 'C']);
  await heldDrag('B', ['C', 'A', 'B'], 'C');
  await page.waitForFunction(() => window.aliasDragFixture.requests.length === 2);
  const afterRefresh = (await requests())[1];
  check(JSON.stringify(afterRefresh) === JSON.stringify(ids(['B', 'C', 'A'])),
    'The refreshed array index replaced the dragged identity: ' + JSON.stringify(afterRefresh));
  await verifyOrder(['B', 'C', 'A']);

  await refresh(['A', 'B', 'C']);
  await heldDrag('B', ['C', 'A'], 'C');
  check((await requests()).length === 2, 'A now-deleted source reordered surviving groups');
  await verifyOrder(['C', 'A']);
  return { passed: true, writes: 2, scenarios: ['normal pointer drag', 'refresh changes source index', 'source removed during drag'] };
}
