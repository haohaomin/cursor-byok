async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/model-system-prompt.html?locale=zh-CN#/harness/cursor', page.url()).href);
  await page.getByText('Prompt fixture', { exact: true }).waitFor();
  await page.evaluate(async () => {
    const fallback = window.fetch;
    const fixture = window.modelRowCancellationFixture = { posts: [], deletes: [] };
    const plugin = {
      id: 'fixture-row-plugin', name: 'Synthetic row plugin', version: '1', author: null,
      icon: '', resources: [],
      providers: [{ id: 'fixture-row-provider', pluginId: 'fixture-row-plugin', displayName: 'Synthetic provider',
        description: null, providerType: 'openai', resourceType: null, hasModels: true, configured: true,
        models: [{ id: 'fixture:row:model', pluginId: 'fixture-row-plugin', pluginName: 'Synthetic row plugin',
          providerId: 'fixture-row-provider', modelId: 'fixture-row-model', displayName: 'Synthetic plugin row',
          description: null, icon: '', providerType: 'openai', maxOutputTokens: null, images: false, enabled: true }],
      }],
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? 'GET';
      if (url.pathname === '/__byok-api__/api/plugins' && method === 'GET') return Promise.resolve(Response.json([plugin]));
      const match = url.pathname.match(/^\/__byok-api__\/api\/models\/([^/]+)\/test\/([^/]+)$/);
      if (!match || !['POST', 'DELETE'].includes(method)) return fallback(input, init);
      const row = { model: decodeURIComponent(match[1]), id: decodeURIComponent(match[2]), aborted: false, reply: null };
      (method === 'POST' ? fixture.posts : fixture.deletes).push(row);
      return new Promise((resolve, reject) => {
        const signal = init?.signal;
        const abort = () => { row.aborted = true; reject(new DOMException('Synthetic local transport ended', 'AbortError')); };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        row.reply = (status, code) => {
          signal?.removeEventListener('abort', abort);
          if (status === 204) return resolve(new Response(null, { status }));
          const body = status === 200 ? { duration_ms: 50, first_valid_response_ms: 2,
            output_tokens: 1, tokens_per_second: 20, tokens_estimated: false, output: 'synthetic' }
            : { message: 'Synthetic status ' + status, code };
          resolve(Response.json(body, { status }));
        };
      });
    };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refresh();
  });
  const state = () => page.evaluate(() => {
    const { posts, deletes } = window.modelRowCancellationFixture;
    const shape = ({ model, id, aborted }) => ({ model, id, aborted });
    return { posts: posts.map(shape), deletes: deletes.map(shape) };
  });
  const waitCount = (key, count) => page.waitForFunction(({ key, count }) => window.modelRowCancellationFixture[key].length === count, { key, count });
  const reply = (key, index, status, code) => page.evaluate(({ key, index, status, code }) =>
    window.modelRowCancellationFixture[key][index].reply(status, code), { key, index, status, code });
  const row = name => page.getByText(name, { exact: true }).locator('..');
  const api = row('Prompt fixture');
  const plugin = row('Synthetic plugin row');
  await plugin.getByRole('button', { name: '测试', exact: true }).waitFor();
  const test = async (target, posts) => {
    await target.getByRole('button', { name: '测试', exact: true }).click();
    await waitCount('posts', posts);
  };
  const cancel = async (target, deletes) => {
    await target.getByRole('button', { name: '取消测试', exact: true }).click();
    await waitCount('deletes', deletes);
  };
  const terminal = target => target.getByText('测试已取消', { exact: true });
  const pending = target => target.getByText('正在请求取消…', { exact: true });
  const unconfirmed = target => target.getByText('取消未确认，可重试', { exact: true });
  const ack = target => target.getByText('已请求取消，尚未确认结束', { exact: true });

  await test(api, 1);
  await cancel(api, 1);
  const before = await state();
  const wasPending = await pending(api).isVisible();
  const wasTerminal = await terminal(api).isVisible();
  await reply('deletes', 0, 503, 'unavailable');
  await page.getByText('取消测试失败：Synthetic status 503', { exact: true }).waitFor();
  check(wasPending && !wasTerminal && !before.posts[0].aborted &&
    await unconfirmed(api).isVisible() && !await terminal(api).isVisible(),
    'Row claimed cancellation without a terminal response: ' + JSON.stringify({ before, wasPending, wasTerminal, after: await state() }));
  check(await api.getByRole('button', { name: '取消测试', exact: true }).isEnabled(), 'Unconfirmed cancellation lost same-ID retry');
  await cancel(api, 2);
  await pending(api).waitFor();
  check(await api.getByRole('button', { name: '取消测试', exact: true }).isDisabled(), 'Pending cancellation permits duplicate requests');
  const retried = await state();
  check(retried.deletes.every(attempt => attempt.id === retried.posts[0].id) && !retried.posts[0].aborted,
    'Retry changed the test ID or stopped its observation');
  await reply('deletes', 1, 204);
  await ack(api).waitFor();
  check(!await terminal(api).isVisible() && await api.getByRole('button', { name: '取消测试', exact: true }).isDisabled(),
    'Acknowledgement is not a terminal outcome');
  await reply('posts', 0, 409, 'aborted');
  await terminal(api).waitFor();

  await test(api, 2);
  await cancel(api, 3);
  await reply('posts', 1, 200);
  await api.getByText('20.0 tokens/s', { exact: true }).waitFor();
  await reply('deletes', 2, 503, 'unavailable');
  check(!await terminal(api).isVisible() && !await unconfirmed(api).isVisible(), 'Late cancel failure replaced actual success');

  await test(plugin, 3);
  await cancel(plugin, 4);
  await pending(plugin).waitFor();
  await reply('deletes', 3, 204);
  await ack(plugin).waitFor();
  await reply('posts', 2, 409, 'aborted');
  await terminal(plugin).waitFor();

  const result = await state();
  check(result.posts.length === 3 && result.deletes.length === 4 &&
    result.posts[2].model === 'fixture:row:model' &&
    result.deletes[3].model === result.posts[2].model && result.deletes[3].id === result.posts[2].id,
    'Wrong model identity or duplicate test/cancel: ' + JSON.stringify(result));
  check(await page.evaluate(() => window.modelPromptFixture.saves.length) === 0, 'Unexpected model save');
  return { passed: true, posts: 3, deletes: 4, scenarios: ['failed cancellation same ID retry', 'ack vs terminal', 'late failure after successful test', 'plugin row'] };
}
