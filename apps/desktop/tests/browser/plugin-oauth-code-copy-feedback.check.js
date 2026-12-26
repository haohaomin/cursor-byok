async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins', page.url()).href);
  await page.getByRole('button', { name: '添加账号', exact: true }).waitFor();
  await page.evaluate(async () => {
    const fixture = window.managerFixture;
    fixture.plugin.resources[0].add = [{
      id: 'synthetic-device', type: 'oauth2.0', displayName: 'Synthetic sign-in', description: null,
    }];
    const fallback = window.fetch;
    const probe = window.oauthCodeCopyFixture = { mode: 'denied', attempts: [], written: [], begins: 0, opens: 0, polls: 0, rejectPending: null, denySession: false };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => {
        probe.attempts.push(text);
        if (probe.mode === 'denied') throw new DOMException('Synthetic clipboard permission denied', 'NotAllowedError');
        probe.written.push(text);
      } },
    });
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === '/__byok-api__/api/plugins/fixture.manager/resources/account/add/synthetic-device/begin' && init?.method === 'POST') {
        probe.begins++;
        return Promise.resolve(Response.json({
          sessionId: 'synthetic-copy-session-' + probe.begins, userCode: probe.begins === 1 ? 'FAKE-1234' : 'FAKE-5678',
          verificationUrl: 'http://127.0.0.1:9/synthetic', verificationUrlComplete: null,
          expiresAtMs: Date.now() + 120000, pollIntervalMs: 1000,
        }));
      }
      if (path === '/__byok-api__/api/desktop/open-external-url' && init?.method === 'POST') {
        probe.opens++;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (/^\/__byok-api__\/api\/plugins\/oauth\/synthetic-copy-session-\d+\/poll$/.test(path) && init?.method === 'POST') {
        probe.polls++;
        return Promise.resolve(Response.json(probe.denySession && path.endsWith('-1/poll')
          ? { status: 'denied', message: 'Synthetic first session denied' }
          : { status: 'pending', pollIntervalMs: 1000 }));
      }
      return fallback(input, init);
    };
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await page.getByRole('button', { name: '添加账号', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加 Account refresh fixture 账号', exact: true });
  await dialog.getByRole('button', { name: '开始登录', exact: true }).click();
  const code = dialog.getByRole('button', { name: 'FAKE-1234', exact: true });
  const copy = dialog.getByRole('button', { name: '复制', exact: true });
  const copied = dialog.getByRole('button', { name: '已复制', exact: true });
  const manual = dialog.getByRole('alert').filter({ hasText: '请手动复制下方文本。' });
  await code.waitFor();
  const state = () => page.evaluate(() => window.oauthCodeCopyFixture);
  await page.waitForFunction(() => window.oauthCodeCopyFixture.opens === 1);
  check((await state()).begins === 1 && (await state()).written.length === 0, 'Unexpected login or clipboard side effect');
  await code.click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const failed = await state();
  check(JSON.stringify(failed.attempts) === '["FAKE-1234"]' && failed.written.length === 0 &&
    !await copied.isVisible() && await manual.isVisible(),
    'Denied clipboard was reported as copied or did not use the Web clipboard: ' + JSON.stringify({ failed, copied: await copied.isVisible() }));
  const recovery = dialog.getByRole('textbox', { name: '设备验证码', exact: true });
  await recovery.focus();
  await recovery.press('ControlOrMeta+a');
  const selection = await recovery.evaluate(element => ({ readOnly: element.readOnly, value: element.value,
    start: element.selectionStart, end: element.selectionEnd, focused: element === document.activeElement,
    userSelect: getComputedStyle(element).userSelect }));
  check(selection.readOnly && selection.value === 'FAKE-1234' && selection.start === 0 && selection.end === selection.value.length,
    'Manual recovery did not let the user select the complete device code: ' + JSON.stringify(selection));

  await page.evaluate(() => { window.oauthCodeCopyFixture.mode = 'allowed'; });
  await copy.click();
  await copied.waitFor();
  check(JSON.stringify((await state()).written) === '["FAKE-1234"]' && !await manual.isVisible(), 'Successful retry not recognized');

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await code.click();
  await manual.waitFor();
  await page.waitForTimeout(2100);
  check(!await copied.isVisible() && await manual.isVisible(), 'A stale success timer replaced a newer copy failure');
  const result = await state();
  check(result.begins === 1 && result.opens === 1 && result.written.length === 1 &&
    JSON.stringify(result.attempts) === '["FAKE-1234","FAKE-1234"]', 'Copy retry started another authorization or wrote unexpected data');
  // An unresolved clipboard result from an expired authorization must not
  // overwrite feedback for the replacement session.
  await page.evaluate(() => {
    const probe = window.oauthCodeCopyFixture;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: text => {
        probe.attempts.push(text);
        if (text === 'FAKE-1234') return new Promise((_, reject) => { probe.rejectPending = reject; });
        probe.written.push(text);
        return Promise.resolve();
      },
    } });
  });
  await copy.click();
  await page.waitForFunction(() => typeof window.oauthCodeCopyFixture.rejectPending === 'function');
  await page.evaluate(() => { window.oauthCodeCopyFixture.denySession = true; });
  await dialog.getByText('Synthetic first session denied', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '开始登录', exact: true }).click();
  const replacement = dialog.getByRole('button', { name: 'FAKE-5678', exact: true });
  await replacement.waitFor();
  await page.waitForFunction(() => window.oauthCodeCopyFixture.opens === 2);
  check(!await copied.isVisible() && !await manual.isVisible() && await copy.isEnabled(), 'Replacement session inherited old copy state');
  await replacement.click();
  await copied.waitFor();
  await page.evaluate(() => window.oauthCodeCopyFixture.rejectPending(new DOMException('Old attempt rejected', 'NotAllowedError')));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await copied.isVisible() && !await manual.isVisible() &&
    JSON.stringify((await state()).written) === '["FAKE-1234","FAKE-5678"]',
    'Late clipboard failure from previous session overwrote confirmed replacement copy');

  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  return { passed: true, attempts: 4, writes: 2, syntheticBegins: 2, syntheticOpens: 2, crossSessionLateFailure: 'ignored', actualOAuth: 0 };
}
