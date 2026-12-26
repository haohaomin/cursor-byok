async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const entry = new URL('/__byok-api__/tests/browser/model-json-drafts.html#/model-groups', page.url());
  const key = 'fictional-combo-route-key';
  const modes = ['active', 'open-short', 'open-hidden', 'discovery-short', 'discovery-hidden'];
  const cases = [];
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const audit = () => page.evaluate(() => {
    const p = window.comboRouteFixture;
    return { discoveries: p.discoveries, forbidden: p.forbidden, releaseAborted: p.releaseAborted ?? null, firstAborted: p.firstSignal?.aborted ?? null };
  });
  for (const mode of modes) {
    entry.searchParams.set('comboRouteCase', mode);
    await page.goto(entry.href);
    await page.setViewportSize({ width: 980, height: 720 });
    await page.getByRole('link', { name: /^Cursor/ }).waitFor();
    await page.evaluate(({ mode, key }) => {
      const previous = window.fetch;
      const p = window.comboRouteFixture = { discoveries: 0, forbidden: [], release: null };
      p.snapshot = () => {
        const visible = node => !!node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden' && !node.closest('[hidden]');
        const catalog = [...document.querySelectorAll('[role=option]')].filter(node => node.textContent.trim() === 'route-keep');
        const dialog = document.querySelector('[role=dialog][aria-modal=true]');
        return {
          route: location.hash,
          dialogVisible: visible(dialog),
          catalogRaw: catalog.length > 0,
          catalogVisible: catalog.some(visible),
          catalogHit: catalog.some(node => {
            if (!visible(node)) return false;
            const r = node.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!hit && node.contains(hit);
          }),
          focusInDialog: !!dialog?.contains(document.activeElement),
        };
      };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? 'GET';
        const deny = reason => {
          p.forbidden.push(reason);
          return Promise.resolve(Response.json({ message: 'Synthetic fixture blocked operation' }, { status: 400 }));
        };
        if (method === 'POST' && url.pathname === '/__byok-api__/api/models/discover') {
          const body = JSON.parse(String(init.body));
          if (body.api_key !== key || body.base_url !== 'https://fixture.invalid/catalog') return deny('unknown synthetic discovery');
          p.discoveries++;
          const reply = () => Response.json({ models: ['route-keep', 'route-drop', 'route-other'] });
          if (mode.startsWith('discovery') && p.discoveries === 1) {
            p.firstSignal = init?.signal;
            return new Promise(resolve => { p.release = () => {
              p.release = null;
              p.releaseAborted = p.firstSignal?.aborted ?? false;
              resolve(reply());
            }; });
          }
          return Promise.resolve(reply());
        }
        if (method === 'GET' && url.pathname === '/__byok-api__/api/settings/commit') {
          return Promise.resolve(Response.json({ model_id: '', prompt: '', prompt_locale: 'zh-CN', default_prompt: 'Synthetic default' }));
        }
        if (method !== 'GET') return deny(method + ' ' + url.pathname);
        return previous(input, init);
      };
    }, { mode, key });
    await page.getByRole('link', { name: /^Cursor/ }).click({ noWaitAfter: true });
    await page.waitForURL(url => url.hash === '#/harness/cursor');
    await page.getByRole('button', { name: '添加模型', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '添加模型', exact: true });
    const name = editor.getByRole('textbox', { name: '显示名称', exact: true });
    const secret = editor.getByPlaceholder('sk-xxxxxx', { exact: true });
    const combo = editor.getByRole('combobox');
    const option = page.getByRole('option', { name: 'route-keep', exact: true });
    const discover = editor.getByRole('button', { name: '获取模型', exact: true });
    const expected = 'Synthetic Combo route ' + mode;
    await name.fill(expected);
    await secret.fill(key);
    await editor.getByPlaceholder('https://api.openai.com', { exact: true }).fill('https://fixture.invalid/catalog');
    await discover.press('Enter');
    if (mode.startsWith('discovery')) {
      await page.waitForFunction(() => typeof window.comboRouteFixture.release === 'function');
    } else {
      await option.waitFor();
      check(await combo.getAttribute('aria-expanded') === 'true', 'Active discovery must automatically open the real model catalog');
    }
    let visit = null;
    let returnedOpen = null;
    let deferredAvailable = null;
    let abortedResultDiscarded = null;
    if (mode !== 'active') {
      // Perform a genuine same-document Back/Forward without Playwright
      // protocol delays consuming the keep-alive short-visit grace period.
      // Capture the first rendered unrelated route and then its settled state.
      visit = await page.evaluate(async mode => {
        const p = window.comboRouteFixture;
        const waitHash = hash => new Promise((resolve, reject) => {
          const ready = () => {
            if (location.hash !== hash) return;
            clearTimeout(timer);
            removeEventListener('hashchange', ready);
            resolve(performance.now());
          };
          const timer = setTimeout(() => {
            removeEventListener('hashchange', ready);
            reject(Error('History did not reach ' + hash));
          }, 10000);
          addEventListener('hashchange', ready);
        });
        const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const away = waitHash('#/model-groups');
        history.back();
        const tBack = await away;
        const activeRoute = () => [...document.querySelectorAll('a[aria-current=page]')].some(node => node.getAttribute('href')?.includes('/model-groups'));
        for (let i = 0; i < 8 && !activeRoute(); i++) await nextFrame();
        if (!activeRoute()) throw Error('Actual unrelated page did not render');
        const first = p.snapshot();
        if (mode.endsWith('hidden')) {
          await new Promise(resolve => setTimeout(resolve, 650));
          await nextFrame();
        }
        const settled = p.snapshot();
        let late = null;
        if (mode.startsWith('discovery')) {
          let raw = false, visible = false;
          const capture = () => { const s = p.snapshot(); raw ||= s.catalogRaw; visible ||= s.catalogVisible; };
          const observer = new MutationObserver(capture);
          observer.observe(document.body, { childList: true, subtree: true, attributes: true });
          capture();
          p.release();
          await nextFrame(); await nextFrame();
          capture(); observer.disconnect();
          late = { raw, visible };
        }
        const back = waitHash('#/harness/cursor');
        history.forward();
        const tReturn = await back;
        return { first, settled, late, elapsedMs: tReturn - tBack };
      }, mode);
      await page.waitForURL(url => url.hash === '#/harness/cursor');
      await editor.waitFor();
      await frame();
      check(await name.inputValue() === expected && await secret.inputValue() === key, 'Returning lost the controlled synthetic draft');
      if (mode.startsWith('discovery')) {
        const transport = await audit();
        if (mode.endsWith('hidden')) {
          abortedResultDiscarded = transport.releaseAborted === true && transport.firstAborted === true && transport.discoveries === 1
            && await discover.isEnabled() && !await editor.getByRole('button', { name: /^批量添加 \d+ 个模型$/ }).count();
          returnedOpen = await option.isVisible();
          await discover.press('Enter');
          await option.waitFor();
        } else {
          check(transport.releaseAborted === false && transport.firstAborted === false, 'Short visit did not deliver the discovery before Activity hid: ' + JSON.stringify({ visit, transport }));
          await editor.getByRole('button', { name: '批量添加 3 个模型', exact: true }).waitFor();
          await frame();
          returnedOpen = await option.isVisible();
          const deferred = editor.getByRole('button', { name: '打开模型列表: 已发现模型', exact: true });
          deferredAvailable = await deferred.isVisible();
          if (deferredAvailable) await deferred.press('Enter');
          else if (!returnedOpen) await editor.getByRole('button', { name: '打开模型列表', exact: true }).click();
          await option.waitFor();
        }
      } else {
        returnedOpen = await option.isVisible();
        if (!returnedOpen) await editor.getByRole('button', { name: '打开模型列表', exact: true }).click();
        await option.waitFor();
      }
    }
    // Actual keyboard selection remains usable after an active or explicitly
    // reopened menu. Never send a model save or batch-add request.
    await combo.press('Escape');
    await option.waitFor({ state: 'hidden' });
    await editor.getByRole('button', { name: '打开模型列表', exact: true }).click();
    await option.waitFor();
    await combo.press('Enter');
    const selected = await combo.inputValue();
    check(selected === 'route-keep', 'Keyboard selection chose the wrong synthetic option: ' + selected);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    const final = await audit();
    const expectedDiscoveries = mode === 'discovery-hidden' ? 2 : 1;
    check(!final.forbidden.length && final.discoveries === expectedDiscoveries, 'Unexpected synthetic requests: ' + JSON.stringify(final));
    const result = { mode, visit, returnedOpen, deferredAvailable, abortedResultDiscarded, selected, final };
    cases.push(result);
    console.log('COMBO ROUTE', JSON.stringify(result));
  }
  const failures = cases.filter(c => c.visit && (
    c.visit.first.dialogVisible || c.visit.first.catalogRaw || c.visit.first.catalogVisible || c.visit.first.focusInDialog
    || c.visit.settled.dialogVisible || c.visit.settled.catalogRaw || c.visit.settled.catalogVisible || c.visit.settled.focusInDialog
    || c.visit.late?.raw || c.visit.late?.visible || c.returnedOpen
    || (c.mode === 'discovery-short' && !c.deferredAvailable)
    || (c.mode === 'discovery-hidden' && !c.abortedResultDiscarded)
  ));
  check(!failures.length, 'Inactive model directory was not retired correctly: ' + JSON.stringify(failures));
  return { passed: true, cases, realProviderCalls: 0 };
}
