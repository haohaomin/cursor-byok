// Actual Plugins manager: logical open survives a cached route departure.
// A false result is meaningful only after all setup/positive controls pass.
async (page, originOverride) => {
  const origin = typeof originOverride === "string" ? originOverride : new URL(page.url()).origin;
  const check = (result, message, detail) => {
    if (!result) throw new Error(`${message}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  };
  const focusInfo = () => page.evaluate(() => {
    const node = document.activeElement;
    return node && {tag: node.tagName, role: node.getAttribute('role'), text: (node.textContent || '').trim().slice(0, 120), label: node.getAttribute('aria-label'), hidden: !node.getClientRects().length};
  });
  const painted = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.goto(`${origin}/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/calls`);
  await page.waitForFunction(() => !!window.managerFixture);
  await page.getByRole('link', {name:'插件配置', exact:true}).waitFor();
  await page.evaluate(() => {
    // The test is read-only. Disable the fixture's automatic account refresh.
    for (const group of window.managerFixture.plugin.resources) group.canRefresh = false;
    // Real resource search is only rendered above its 10-account threshold.
    for (let i = 4; i <= 12; i++) window.managerFixture.add(String(i));
    const fetchFixture = window.fetch;
    window.retainedModalProbeWrites = [];
    window.fetch = async (input, init) => {
      const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (!['GET', 'HEAD'].includes(method)) {
        const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
        window.retainedModalProbeWrites.push(`${method} ${path}`);
        return new Response(null, {status:403});
      }
      return fetchFixture(input, init);
    };
  });
  await page.getByRole('link', {name:'插件配置', exact:true}).click();
  await page.waitForURL(/#\/plugins$/);
  await page.evaluate(async () => {
    const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  const opener = page.getByRole('button', {name:'账号管理', exact:true});
  await opener.waitFor({state:'visible'});
  check(await opener.count() === 1, 'fixture must contain exactly one manager opener');
  const original = await opener.elementHandle();
  check(!!original, 'missing original opener');
  const dialog = page.getByRole('dialog', {name:/账号管理/});
  const search = dialog.getByRole('textbox', {name:'搜索资源', exact:true});
  const focusIsOriginal = () => original.evaluate(el => document.activeElement === el);
  const open = async () => {
    await opener.focus();
    check(await focusIsOriginal(), 'opening focus is not the original manager button');
    await page.keyboard.press('Enter');
    await search.waitFor({state:'visible'});
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(el => el.getClientRects().length);
      return !!visible?.contains(document.activeElement);
    });
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await painted();
    return {focused:await focusIsOriginal(), target:await focusInfo()};
  };
  // Same route positive control isolates any unrelated selector/keyboard issue.
  await open();
  const ordinary = await close();
  check(ordinary.focused, 'same-route Escape must restore the original opener', ordinary);
  // Real browser history and retained manager search text establish identity.
  await open();
  await search.fill('Account b');
  await dialog.getByText('Account b', {exact:true}).waitFor({state:'visible'});
  await page.keyboard.press('Tab');
  await page.goBack();
  await page.waitForURL(/#\/calls$/);
  await dialog.waitFor({state:'hidden'});
  await page.keyboard.press('Tab');
  await painted();
  const awayFocus = await focusInfo();
  check(!await focusIsOriginal(), 'focus must actually leave the opener on the other route', awayFocus);
  await page.goForward();
  await page.waitForURL(/#\/plugins$/);
  await search.waitFor({state:'visible'});
  check(await search.inputValue() === 'Account b', 'manager draft was not retained after route reentry');
  await page.waitForFunction(() => {
    const visible = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(el => el.getClientRects().length);
    return !!visible?.contains(document.activeElement);
  });
  const resumeInside = await focusInfo();
  const originalConnected = await original.evaluate(el => el.isConnected && el.getClientRects().length > 0);
  const sameOriginal = await opener.evaluate((el, cached) => el === cached, original);
  check(originalConnected && sameOriginal, 'opener identity changed; cannot attribute missing focus to retained Modal', {originalConnected,sameOriginal});
  const afterRoute = await close();
  // The add and manager actions use the same Modal instance with new selected
  // mode. A different opener proves a genuine close resets the logical session.
  const add = page.getByRole('button', {name:'添加账号', exact:true});
  const addOriginal = await add.elementHandle();
  check(!!addOriginal && await addOriginal.evaluate((el, prior) => el !== prior, original), 'fresh control must be a different opener');
  await add.focus();
  check(await addOriginal.evaluate(el => el === document.activeElement), 'fresh add opener did not receive focus');
  await page.keyboard.press('Enter');
  const freshDialog = page.getByRole('dialog', {name:'添加 Account refresh fixture 账号', exact:true});
  await freshDialog.waitFor({state:'visible'});
  await page.waitForFunction(() => {
    const visible = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(el => el.getClientRects().length);
    return !!visible?.contains(document.activeElement);
  });
  await page.keyboard.press('Escape');
  await freshDialog.waitFor({state:'hidden'});
  await painted();
  const fresh = {focused:await addOriginal.evaluate(el => document.activeElement === el), target:await focusInfo()};
  check(fresh.focused, 'fresh add session must restore its distinct opener', fresh);
  const calls = await page.evaluate(() => ({writes:window.retainedModalProbeWrites.slice(), fixtureEvents:window.managerFixture.events.slice()}));
  check(calls.writes.length === 0 && calls.fixtureEvents.every(event => event === 'snapshot'), 'read-only fixture saw an account action', calls);
  return {passed:afterRoute.focused, ordinary, awayFocus, resumeInside, originalConnected, sameOriginal, afterRoute, fresh, fixtureEvents:calls.fixtureEvents, writes:calls.writes};
}
