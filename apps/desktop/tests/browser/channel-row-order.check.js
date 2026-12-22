// Run against the isolated channels fixture. Count reads, not wall time or browser heap size.
async page => {
  const base = new URL('/__byok-api__/tests/browser/channels.html', page.url());
  await page.goto(`${base.href}#/harness/cursor`);
  await page.getByRole('button', { name: '新建渠道', exact: true }).waitFor();
  const count = 512;
  const observed = await page.evaluate(async count => {
    const { api } = await import('/__byok-api__/src/shared/api.ts');
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    const fixture = window.channelFixture;
    const seed = fixture.models[0];
    const id = index => `sample-${index}`;
    fixture.models = Array.from({ length: count }, (_, i) => ({ ...seed, model_hash: id(i), display_name: `Sample ${i}` }));
    // Keep an interleaved row in a separate channel while the large unassigned group moves.
    fixture.catalog.channels = [{ id: 'sample-channel', name: 'Separate channel', model_hashes: [id(1)] }];
    let reads = 0;
    const original = api.models;
    api.models = async () => (await original()).map(model => ({ ...model, get model_hash() { reads++; return model.model_hash; } }));
    try {
      await appStore.refresh();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return reads;
    } finally { api.models = original; }
  }, count);
  // Generous headroom for multiple React renders and other consumers of the same model list.
  // Rebuilding a full group-order array for each row consumes ~count² references per render.
  if (observed <= 0 || observed > count * 100) throw new Error(`Unexpected model identity read count: ${observed} for ${count} models`);
  const move = page.getByRole('button', { name: '下移模型 Sample 0', exact: true });
  await move.focus();
  await move.press('Enter');
  await page.waitForFunction(() => window.channelFixture.events.includes('PUT /models/order'));
  const order = await page.evaluate(() => window.channelFixture.models.map(m => m.model_hash));
  if (order.length !== count || order[0] !== 'sample-2' || order[1] !== 'sample-1' || order[2] !== 'sample-0' || order.slice(3).some((h, i) => h !== `sample-${i + 3}`)) throw new Error('Moving one row changed another channel or lost the rest of the order');
  await page.getByRole('button', { name: '拖动模型 Sample 0 排序', exact: true }).dragTo(page.getByRole('button', { name: '拖动模型 Sample 2 排序', exact: true }));
  await page.waitForFunction(() => window.channelFixture.events.filter(e => e === 'PUT /models/order').length === 2);
  const restored = await page.evaluate(() => window.channelFixture.models.map(m => m.model_hash));
  if (restored.length !== count || restored.some((h, i) => h !== `sample-${i}`)) throw new Error('Drag did not restore the original interleaved ordering');
  return { count, identityReads: observed, reorder: 'keyboard and drag preserve interleaved group' };
}
