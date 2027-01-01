async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url()).href);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.getByText('Prompt fixture', { exact: true }).waitFor();
  await page.evaluate(() => {
    const fallback = window.fetch;
    window.presetBatchFixture = { ids: [], posts: [] };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (init?.method === 'POST' && url.pathname === '/__byok-api__/api/models/discover') {
        return Promise.resolve(Response.json({ models: window.presetBatchFixture.ids }));
      }
      if (init?.method === 'POST' && url.pathname === '/__byok-api__/api/models') {
        const { models } = JSON.parse(String(init.body));
        window.presetBatchFixture.posts.push(models.map(m => [m.model_id, m.display_name, m.context_window_tokens,
          m.type === 'openai' ? m.max_completion_tokens : m.anthropic_max_tokens]));
        return Promise.resolve(Response.json(models.map((model, index) => ({
          ...model, model_hash: 'synthetic-batch-' + index, created_at_ms: 1, updated_at_ms: 1,
        })), { status: 201 }));
      }
      return fallback(input, init);
    };
  });

  const add = page.getByRole('button', { name: '添加模型', exact: true }).last();
  const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
  const cases = [
    { label: 'OpenAI preset', preset: '智谱 GLM', ids: ['glm-5.3', 'glm-5.2', 'unlisted-fixture'], expected: [
      ['glm-5.3', 'GLM 5.3', 1000000, 65536],
      ['glm-5.2', 'GLM 5.2', 200000, 32768],
      ['unlisted-fixture', 'unlisted-fixture', null, null],
    ] },
    { label: 'manual overrides', preset: '智谱 GLM', name: 'Manual label', context: '310000',
      ids: ['glm-5.3', 'glm-4.7'], expected: [
        ['glm-5.3', 'Manual label', 310000, 65536],
        ['glm-4.7', 'Manual label', 310000, 32768],
      ] },
    { label: 'Anthropic preset', preset: 'DeepSeek', anthropic: true, ids: ['deepseek-v4-pro', 'deepseek-v4-flash'], expected: [
      ['deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 65536],
      ['deepseek-v4-flash', 'DeepSeek V4 Flash', 1000000, null],
    ] },
    { label: 'manual output cap', preset: 'DeepSeek', output: '24000', ids: ['deepseek-v4-pro', 'deepseek-v4-flash'], expected: [
      ['deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 24000],
      ['deepseek-v4-flash', 'DeepSeek V4 Flash', 1000000, 24000],
    ] },
    { label: 'ordinary discovery', ids: ['generic-a', 'generic-b'], expected: [
      ['generic-a', 'generic-a', null, null], ['generic-b', 'generic-b', null, null],
    ] },
  ];
  const observed = [];
  for (const entry of cases) {
    await add.press('Enter');
    // Let the dialog place its initial focus before a synchronous fixture
    // response can disable the discovery button on the same frame.
    await dialog.locator(':focus').waitFor();
    if (entry.anthropic) {
      await dialog.getByRole('button', { name: '模型类型', exact: true }).press('Enter');
      await page.getByRole('option', { name: 'Anthropic', exact: true }).click();
    }
    if (entry.preset) await dialog.getByRole('button', { name: entry.preset, exact: true }).press('Enter');
    else await dialog.getByPlaceholder('https://api.openai.com', { exact: true }).fill('http://127.0.0.1:9');
    await dialog.getByPlaceholder('sk-xxxxxx').fill('synthetic-only');
    if (entry.name) await dialog.getByRole('textbox', { name: /^显示名称/ }).fill(entry.name);
    if (entry.context) await dialog.getByRole('spinbutton', { name: /^上下文窗口 Token/ }).fill(entry.context);
    if (entry.output) await dialog.getByRole('spinbutton', { name: /^最大输出 Token/ }).fill(entry.output);
    await page.evaluate(ids => { window.presetBatchFixture.ids = ids; }, entry.ids);
    await dialog.getByRole('button', { name: '获取模型', exact: true }).press('Enter');
    const combo = dialog.getByRole('combobox', { expanded: true });
    await combo.waitFor();
    await combo.press('Escape');
    await dialog.getByRole('button', { name: '批量添加 ' + entry.ids.length + ' 个模型', exact: true }).press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    const actual = await page.evaluate(() => window.presetBatchFixture.posts.at(-1));
    observed.push({ label: entry.label, actual, expected: entry.expected });
  }
  check(await page.evaluate(() => window.presetBatchFixture.posts.length) === cases.length, 'Unexpected model create requests');
  check(observed.every(item => JSON.stringify(item.actual) === JSON.stringify(item.expected)),
    'Incorrect per-model preset metadata: ' + JSON.stringify(observed.filter(item =>
      JSON.stringify(item.actual) !== JSON.stringify(item.expected))));
  return { passed: true, scenarios: cases.map(item => item.label), requests: cases.length };
}
