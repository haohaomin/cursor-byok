// Synthetic HTTP failure in the actual model group editor.
async page => {
  const base = new URL('/__byok-api__/tests/browser/aliases.html#/model-groups', page.url());
  await page.goto(base.href);
  await page.getByRole('button', { name: '新建模型组', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑模型组', exact: true });
  await dialog.getByRole('textbox', { name: '模型组名称', exact: true }).fill('Pending selection witness');
  const clear = dialog.getByRole('button', { name: '清除选择模型筛选', exact: true });
  const select = async () => {
    await dialog.getByRole('button', { name: '筛选项：选择模型，未选择模型', exact: true }).click();
    await page.getByRole('option', { name: 'GPT-5.2', exact: true }).click();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: '筛选项：选择模型，已选 1 项', exact: true }).waitFor();
  };
  await select();
  await clear.press('Enter');
  await dialog.getByRole('button', { name: '筛选项：选择模型，未选择模型', exact: true }).waitFor();
  await select();
  await page.evaluate(() => {
    const underlying = window.fetch;
    const pending = window.pendingAliasWitness = { requests: [], fail: null };
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      if (url.pathname === '/__byok-api__/api/aliases' && init?.method === 'POST') {
        pending.requests.push(JSON.parse(String(init.body)).targets.length);
        if (pending.requests.length === 1) {
          return new Promise(resolve => { pending.fail = () => resolve(Response.json({ error: 'Synthetic save failed' }, { status: 500 })); });
        }
      }
      return underlying(input, init);
    };
  });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await page.waitForFunction(() => Boolean(window.pendingAliasWitness.fail));
  const bounds = await clear.boundingBox();
  if (!bounds) throw new Error('Clear control disappeared while saving');
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.evaluate(() => window.pendingAliasWitness.fail());
  await dialog.getByRole('alert').filter({ hasText: 'Synthetic save failed' }).waitFor();
  const retained = await dialog.getByRole('button', { name: '筛选项：选择模型，已选 1 项', exact: true }).count();
  if (retained !== 1) throw new Error('Clicking clear during save erased the target from the failed draft');
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  const result = await page.evaluate(() => ({ requests: window.pendingAliasWitness.requests, target: window.aliasFixture.aliases[0].targets[0].source.model_hash }));
  if (String(result.requests) !== '1,1' || result.target !== 'mock-gpt') throw new Error('Retry changed the originally selected target');
  return { passed: true, payloadTargetCounts: result.requests };
}
