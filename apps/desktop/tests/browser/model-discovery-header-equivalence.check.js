async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  // Isolate the header change callback from editor-initialization timing.
  // The real JsonEditor falls back to its editable textarea on asset failure.
  // A held synthetic response plus an equivalent layout edit reproduces
  // the late formatter notification deterministically, without a live provider.
  const chunks = /\/(?:monaco-editor_editor_editor__api|editor\.api(?:-[\w-]+)?)\.js(?:\?.*)?$/;
  let blocked = 0;
  await page.route(chunks, async route => {
    blocked++;
    await route.fulfill({ status: 503, contentType: 'application/javascript', body: '// Controlled editor asset failure' });
  });
  await page.goto(new URL('/__byok-api__/tests/browser/model-system-prompt.html?locale=zh-CN#/harness/cursor', page.url()).href);
  await page.getByText('Prompt fixture', { exact: true }).waitFor();
  await page.evaluate(() => {
    const fallback = window.fetch;
    const fixture = window.discoveryHeaderEquivalenceFixture = { requests: [], writes: 0 };
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === '/__byok-api__/api/models' && init?.method === 'POST') fixture.writes++;
      if (path !== '/__byok-api__/api/models/discover' || init?.method !== 'POST') return fallback(input, init);
      return new Promise(resolve => {
        fixture.requests.push({ signal: init.signal, payload: JSON.parse(String(init.body)),
          release: models => resolve(Response.json({ models })) });
      });
    };
  });
  await page.getByRole('button', { name: '添加模型', exact: true }).last().press('Enter');
  const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
  await dialog.getByPlaceholder('https://api.openai.com', { exact: true }).fill('http://127.0.0.1:9');
  await dialog.getByPlaceholder('sk-xxxxxx').fill('synthetic-only');
  await dialog.getByRole('switch', { name: '自定义 Headers', exact: true }).press('Space');
  const headers = dialog.getByRole('textbox', { name: '自定义 Headers', exact: true });
  await headers.waitFor();
  check(blocked > 0 && await headers.evaluate(element => element.tagName === 'TEXTAREA'),
    'Expected the controlled editable fallback');
  const compact = '{"X-Test":"fixture-ok","X-Other":"value"}';
  const pretty = '{\n  "X-Other": "value",\n  "X-Test": "fixture-ok"\n}';
  const escaped = '{"X-Test":"fixture\\u002dok","X-Other":"value"}';
  const changed = '{"X-Test":"changed","X-Other":"value"}';
  const button = dialog.getByRole('button', { name: '获取模型', exact: true });
  const picker = dialog.getByRole('button', { name: /^筛选项：选择要添加的模型/ });
  const batch = count => dialog.getByRole('button', { name: '批量添加 ' + count + ' 个模型', exact: true });
  const summarize = () => page.evaluate(() => window.discoveryHeaderEquivalenceFixture.requests.map(r =>
    ({ aborted: r.signal.aborted, headers: r.payload.custom_headers })));
  const release = (index, models) => page.evaluate(({ index, models }) =>
    window.discoveryHeaderEquivalenceFixture.requests[index].release(models), { index, models });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const closeCombo = async () => {
    const combo = dialog.getByRole('combobox', { expanded: true });
    if (await combo.count()) await combo.press('Escape');
  };
  const start = async count => {
    const deferred = dialog.getByRole('button', { name: /打开模型列表: 已发现模型/ });
    if (await deferred.count()) {
      await deferred.press('Enter');
      await closeCombo();
    }
    await button.press('Enter');
    await page.waitForFunction(count => window.discoveryHeaderEquivalenceFixture.requests.length === count, count);
  };

  // Same string map after formatting and key order changes. The request is
  // still held, so the formatting callback cannot race past completion.
  await headers.fill(compact);
  await start(1);
  await headers.fill(pretty);
  const first = (await summarize())[0];
  await release(0, ['catalog-a', 'catalog-b', 'catalog-c']);
  await frames();
  check(first.headers['X-Test'] === 'fixture-ok' && !first.aborted,
    'Equivalent layout aborted a valid in-flight discovery: ' + JSON.stringify(first));
  await batch(3).waitFor();
  await closeCombo();

  // Manual batch choice must survive an equivalent callback and a refresh.
  await picker.press('Enter');
  const list = page.getByRole('listbox', { name: '选择要添加的模型', exact: true });
  await list.getByRole('option', { name: 'catalog-b', exact: true }).click();
  await list.getByRole('option', { name: 'catalog-c', exact: true }).click();
  await page.keyboard.press('Escape');
  await batch(1).waitFor();
  await headers.fill(escaped);
  await batch(1).waitFor();
  await start(2);
  await headers.fill(compact);
  const second = (await summarize())[1];
  check(!second.aborted, 'Equivalent escaped value aborted the second request');
  await release(1, ['catalog-c', 'catalog-b', 'catalog-a', 'catalog-new']);
  await batch(1).waitFor();
  await closeCombo();
  await picker.press('Enter');
  check(await list.getByRole('option', { name: 'catalog-a', exact: true }).getAttribute('aria-selected') === 'true' &&
    await list.getByRole('option', { name: 'catalog-new', exact: true }).getAttribute('aria-selected') === 'false',
    'Equivalent formatting reset the manual batch choice');
  await page.keyboard.press('Escape');

  // Real value changes and invalid edits must still cancel and ignore a late
  // response, even when its synthetic transport disregards AbortSignal.
  await start(3);
  await headers.fill(changed);
  const third = (await summarize())[2];
  await release(2, ['late-old-value-a', 'late-old-value-b']);
  await frames();
  check(third.aborted && await picker.count() === 0 && await page.getByRole('option', { name: 'late-old-value-a', exact: true }).count() === 0,
    'A genuine header value edit did not clear the previous request/options');
  await start(4);
  check((await summarize())[3].headers['X-Test'] === 'changed', 'New discovery did not use the changed header');
  await release(3, ['fresh-a', 'fresh-b']);
  await batch(2).waitFor(); // A real source change resets automatic selection.
  await closeCombo();

  await start(5);
  await headers.fill('{"X-Test":7}');
  const wrongType = (await summarize())[4];
  await release(4, ['late-wrong-type-a', 'late-wrong-type-b']);
  await frames();
  check(wrongType.aborted && await picker.count() === 0, 'Non-string header edit did not invalidate discovery');

  await headers.fill(changed);
  await start(6);
  await headers.fill('{"X-Test":');
  const malformed = (await summarize())[5];
  await release(5, ['late-malformed-a', 'late-malformed-b']);
  await frames();
  check(malformed.aborted && await picker.count() === 0, 'Malformed JSON did not invalidate discovery');

  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  check(await page.evaluate(() => window.discoveryHeaderEquivalenceFixture.writes) === 0, 'Unexpected configuration write');
  return { passed: true, controlledFallback: true, requests: await summarize(), configurationWrites: 0,
    cases: ['equivalent layout retains in-flight results', 'manual batch choice retained', 'real value invalidates', 'new source resets choice', 'non-string and malformed invalidate'] };
}
