async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/aliases.html?locale=zh-CN#/model-groups', page.url()).href);
  await page.getByRole('button', { name: '新建模型组', exact: true }).waitFor();
  await page.evaluate(async () => {
    const fixture = window.aliasFixture;
    fixture.aliases = [{
      id: 'alias:cancel-feedback', display_name: 'Synthetic cancel group', description: '', enabled: true,
      sticky: true, return_mode: 'new_sessions', sort_order: 0, created_at_ms: 1, updated_at_ms: 1,
      targets: [{ id: 'source-fixture', source: { type: 'api', model_hash: 'mock-gpt' }, enabled: true }],
    }];
    const fallback = window.fetch;
    const probe = window.aliasCancelFeedbackFixture = { posts: [], deletes: [] };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    probe.changeTarget = async () => {
      fixture.aliases[0] = { ...fixture.aliases[0], targets: [{
        id: 'source-fixture', source: { type: 'api', model_hash: 'mock-claude-sonnet' }, enabled: true,
      }] };
      await appStore.refreshAliases();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const match = decodeURIComponent(url.pathname).match(/^\/__byok-api__\/api\/models\/alias:cancel-feedback\/test\/([^/]+)$/);
      const method = init?.method ?? 'GET';
      if (!match || !['POST', 'DELETE'].includes(method)) return fallback(input, init);
      const slot = { id: match[1], aborted: false, reply: null };
      (method === 'POST' ? probe.posts : probe.deletes).push(slot);
      return new Promise((resolve, reject) => {
        const abort = () => { slot.aborted = true; reject(new DOMException('Synthetic abort', 'AbortError')); };
        init?.signal?.addEventListener('abort', abort, { once: true });
        slot.reply = (status, code) => {
          init?.signal?.removeEventListener('abort', abort);
          if (status === 204) return resolve(new Response(null, { status }));
          return resolve(Response.json(status === 200
            ? { duration_ms: 20, first_valid_response_ms: 1, output_tokens: 3, tokens_per_second: 30,
              tokens_estimated: false, output: 'synthetic' }
            : { message: 'Synthetic status ' + status, code }, { status }));
        };
      });
    };
    await appStore.refreshAliases();
  });
  const group = page.locator('main [draggable="true"]').filter({ hasText: 'Synthetic cancel group' });
  const button = name => group.getByRole('button', { name, exact: true });
  const status = name => group.getByText(name, { exact: true });
  const pending = status('正在请求取消…');
  const unconfirmed = status('取消未确认，可重试');
  const acknowledged = status('已请求取消，尚未确认结束');
  const cancelled = status('测试已取消');
  const running = status('测试中…');
  const state = () => page.evaluate(() => {
    const { posts, deletes } = window.aliasCancelFeedbackFixture;
    const shape = ({ id, aborted }) => ({ id, aborted });
    return { posts: posts.map(shape), deletes: deletes.map(shape) };
  });
  const waitCount = (kind, count) => page.waitForFunction(({ kind, count }) => window.aliasCancelFeedbackFixture[kind].length === count, { kind, count });
  const respond = (kind, index, code, type) => page.evaluate(({ kind, index, code, type }) =>
    window.aliasCancelFeedbackFixture[kind][index].reply(code, type), { kind, index, code, type });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const cancel = async n => { await button('取消测试').click(); await waitCount('deletes', n); };
  const test = async n => { await button('测试').click(); await waitCount('posts', n); };

  await test(1);
  await running.waitFor();
  await cancel(1);
  const pendingVisible = await pending.isVisible();
  const pendingDisabled = await button('取消测试').isDisabled();
  await respond('deletes', 0, 503, 'unavailable');
  await frames();
  check(pendingVisible && pendingDisabled && await unconfirmed.isVisible() &&
    await button('取消测试').isEnabled() && !(await state()).posts[0].aborted,
    'Cancellation rejection remained an indistinguishable running state: ' +
      JSON.stringify({ pendingVisible, pendingDisabled, unconfirmed: await unconfirmed.isVisible(), running: await running.isVisible(), state: await state() }));
  await cancel(2);
  await pending.waitFor();
  check(await button('取消测试').isDisabled(), 'Pending retry can be duplicated');
  const same = await state();
  check(same.deletes.every(x => x.id === same.posts[0].id), 'Cancellation retry changed ID');
  await respond('deletes', 1, 204);
  await acknowledged.waitFor();
  check(await button('取消测试').isDisabled() && !await cancelled.isVisible(), 'Acknowledgement is not completion');
  await respond('posts', 0, 200);
  await group.getByText('30.0 tokens/s', { exact: true }).waitFor();
  check(!await acknowledged.isVisible() && !await cancelled.isVisible(), 'Cancellation state replaced genuine success');

  await test(2);
  await cancel(3);
  await pending.waitFor();
  await page.evaluate(() => window.aliasCancelFeedbackFixture.changeTarget());
  check(!await pending.isVisible() && !await running.isVisible(), 'Old configuration progress leaked into new targets');
  check(await button('取消测试').isDisabled(), 'Old pending request permits duplicate cancellation');
  await respond('deletes', 2, 503, 'unavailable');
  await button('取消测试').waitFor();
  await frames();
  check(!await unconfirmed.isVisible() && await button('取消测试').isEnabled(), 'Old failed cancellation leaked or lost retry');
  await cancel(4);
  await respond('deletes', 3, 204);
  await respond('posts', 1, 409, 'aborted');
  await button('测试').waitFor();
  check(!await cancelled.isVisible() && !await acknowledged.isVisible(), 'Old cancelled test result leaked into changed configuration');

  const final = await state();
  check(final.posts.length === 2 && final.deletes.length === 4 &&
    final.deletes.slice(2).every(x => x.id === final.posts[1].id) && final.posts.every(x => !x.aborted),
    'Unexpected ID or local abort: ' + JSON.stringify(final));
  return { passed: true, posts: 2, deletes: 4, cases: ['pending disabled', '503 retry feedback', 'ack distinct', 'real success wins', 'changed-scope old receipt hidden'] };
}
