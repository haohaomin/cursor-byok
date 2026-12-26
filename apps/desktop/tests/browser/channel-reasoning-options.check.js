async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/channels.html?locale=zh-CN#/harness/cursor', page.url()).href);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.getByText('Standalone', { exact: true }).waitFor();
  await page.evaluate(async () => {
    const fixture = window.channelFixture;
    const original = fixture.models[0];
    const { base_url, use_full_url, api_key, custom_headers_enabled, custom_headers } = original;
    for (const type of ['openai', 'anthropic']) {
      const model_hashes = [type + '-one', type + '-two'];
      const name = 'Fixture ' + type;
      const openai_endpoint = type === 'openai' ? '/v1/responses' : '';
      fixture.catalog.channels.push({
        id: type, type, name, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled,
        custom_headers, model_hashes, sort_order: fixture.catalog.channels.length + 1, created_at_ms: 1, updated_at_ms: 1,
      });
      fixture.models.push(...model_hashes.map((hash, index) => ({
        ...original, type, openai_endpoint, model_hash: hash, model_id: hash, display_name: hash,
        group_name: name, reasoning_effort: type === 'openai' ? 'medium' : null,
        anthropic_thinking_effort: type === 'anthropic' ? 'medium' : null, sort_order: fixture.models.length + index,
      })));
    }
    const fallback = window.fetch;
    const requests = window.reasoningRequests = [];
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const matched = url.pathname.match(/^\/__byok-api__\/api\/channels\/(openai|anthropic)\/reasoning$/);
      if (!matched || init?.method !== 'PUT') return fallback(input, init);
      const type = matched[1];
      const body = JSON.parse(String(init.body));
      requests.push({ type, body });
      const allowed = type === 'openai' ? [null, 'none', 'low', 'medium', 'high', 'xhigh', 'max']
        : [null, 'low', 'medium', 'high', 'xhigh', 'max'];
      if (!allowed.includes(body.effort)) return Response.json({ message: 'Unsupported fixture effort' }, { status: 400 });
      const channel = fixture.catalog.channels.find(c => c.id === type);
      for (const model of fixture.models.filter(m => channel.model_hashes.includes(m.model_hash))) {
        if (type === 'openai') model.reasoning_effort = body.effort;
        else model.anthropic_thinking_effort = body.effort ?? 'xhigh';
      }
      return Response.json(channel);
    };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refresh();
  });
  const original = await page.evaluate(() => JSON.stringify(window.channelFixture.models[0]));
  const dialog = page.getByRole('dialog', { name: '批量设置推理强度', exact: true });
  const options = page.getByRole('option');
  const choose = async (type, label, value) => {
    const header = page.getByRole('button', { name: 'Fixture ' + type + ' · 2', exact: true }).locator('../..');
    await header.getByRole('button', { name: '推理强度', exact: true }).click();
    await dialog.getByRole('button', { name: '推理强度', exact: true }).click();
    const names = await options.allTextContents();
    check(names.includes('max') && (names.includes('不传入') === (type === 'openai')),
      'Incomplete or invalid protocol-specific bulk effort menu: ' + type + ' ' + JSON.stringify(names));
    check(names.includes('不设置') && names.includes('low') && names.includes('medium') &&
      names.includes('high') && names.includes('xhigh'), 'Existing choices disappeared');
    await page.getByRole('option', { name: label, exact: true }).click();
    await dialog.getByRole('button', { name: '应用到全部成员', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const result = await page.evaluate(type => {
      const fixture = window.channelFixture;
      const hashes = fixture.catalog.channels.find(c => c.id === type).model_hashes;
      return {
        request: window.reasoningRequests.at(-1),
        memberEfforts: fixture.models.filter(m => hashes.includes(m.model_hash)).map(m =>
          type === 'openai' ? m.reasoning_effort : m.anthropic_thinking_effort),
      };
    }, type);
    check(result.request.type === type && Object.keys(result.request.body).length === 1 && result.request.body.effort === value,
      'Unexpected request ' + JSON.stringify(result.request));
    const expected = type === 'anthropic' && value === null ? 'xhigh' : value;
    check(result.memberEfforts.length === 2 && result.memberEfforts.every(v => v === expected),
      'Incorrect member efforts ' + JSON.stringify(result));
  };
  await choose('openai', 'max', 'max');
  await choose('openai', '不传入', 'none');
  await choose('openai', '不设置', null);
  await choose('anthropic', 'max', 'max');
  await choose('anthropic', '不设置', null);
  check(await page.evaluate(() => JSON.stringify(window.channelFixture.models[0])) === original,
    'Unrelated standalone model changed');
  check(await page.evaluate(() => window.reasoningRequests.length) === 5, 'Unexpected extra request');
  return { passed: true, requests: 5, checked: ['OpenAI max', 'OpenAI explicit none', 'OpenAI default',
    'Anthropic max', 'Anthropic default (no unsupported none)', 'standalone unchanged'] };
}
