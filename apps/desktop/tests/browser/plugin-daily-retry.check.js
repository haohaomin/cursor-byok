async page => {
  const failures = [];
  let states = 0;
  for (const [locale, manage, schedule, manual, hint] of [
    ['zh-CN', '账号管理', '每日自动执行 测试操作', '测试操作', '上次未完成，将自动重试'],
    ['en-US', 'Manage accounts', 'Run Test action daily', 'Test action', 'Last attempt did not complete; will retry automatically'],
  ]) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-automation.html?locale=' + locale + '#/plugins', page.url()).href);
    await page.getByRole('button', {name: manage, exact: true}).waitFor();
    await page.evaluate(async () => {
      const fixture = window.managerFixture;
      const resource = fixture.plugin.resources[0];
      const state = (enabled, lastRunSucceeded) => ({enabled, lastRunSucceeded,
        lastRunAtMs: 1700000000000, nextAttemptAtMs: 1700000900000, lastSuccessDate: null});
      for (const [id, enabled, lastRunSucceeded] of [
        ['a', false, false], ['b', true, false], ['c', null, false], ['4', true, true], ['5', true, null],
      ]) resource.resources.find(item => item.id === id).automations.visible = state(enabled, lastRunSucceeded);

      // The host changes only "enabled" on a PUT; keep the previous attempt just as it does.
      const original = window.fetch;
      window.fetch = async (input, init) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
        if (init?.method === 'PUT' && path.endsWith('/resources/account/b/enabled')) {
          resource.resources.find(item => item.id === 'b').enabled = JSON.parse(init.body).enabled;
          return new Response(null, {status: 204});
        }
        if (init?.method !== 'PUT' || !path.endsWith('/resources/account/b/actions/visible/automation')) return original(input, init);
        const item = resource.resources.find(item => item.id === 'b');
        const previous = item.automations.visible;
        const response = await original(input, init);
        if (!response.ok) return response;
        item.automations.visible = {...previous, enabled: (await response.json()).enabled};
        return Response.json(item.automations.visible);
      };
      const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    await page.getByRole('button', {name: manage, exact: true}).click();
    const dialog = page.getByRole('dialog', {name: new RegExp('CodeBuddy')});
    const row = id => dialog.locator('[class*="resourceRow"]').filter({has: page.getByText('Account ' + id, {exact: true})});
    const toggle = id => row(id).getByRole('switch', {name: schedule, exact: true});
    const observe = async (id, checked, showsHint, why) => {
      await row(id).getByRole('switch', {name: schedule, checked, exact: true}).waitFor();
      const actual = await row(id).getByText(hint, {exact: true}).count();
      states++;
      if (actual !== Number(showsHint)) failures.push(locale + ' ' + why + ': hints=' + actual);
    };
    await observe('a', false, false, 'explicitly disabled failure');
    await observe('b', true, true, 'enabled failure');
    await observe('c', false, false, 'inherited disabled failure');
    await observe('4', true, false, 'success');
    await observe('5', true, false, 'not attempted');
    await observe('6', false, false, 'no state');

    await page.evaluate(async () => {
      window.managerFixture.plugin.resources[0].actions.find(action => action.id === 'visible').automation.defaultEnabled = true;
      const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    await observe('c', true, true, 'inherited enabled failure');
    await observe('a', false, false, 'explicit off overrides enabled default');

    await page.evaluate(() => {window.managerFixture.failAutomation = true;});
    await toggle('b').click();
    await row('b').getByRole('alert').filter({hasText: 'Fixture automation save failed'}).waitFor();
    await observe('b', true, true, 'rejected disable');
    await toggle('b').click();
    await observe('b', false, false, 'confirmed disable preserves previous failed attempt');
    await toggle('b').click();
    await observe('b', true, true, 'confirmed re-enable');

    const accountLabel = locale === 'zh-CN' ? '启用 Account b' : 'Enable Account b';
    const accountToggle = row('b').getByRole('switch', {name: accountLabel, exact: true});
    await accountToggle.click();
    await row('b').getByRole('switch', {name: accountLabel, checked: false, exact: true}).waitFor();
    await observe('b', true, false, 'disabled resource retains the schedule but will not retry');
    await row('b').getByRole('button', {name: manual, exact: true, disabled: false}).waitFor();
    await accountToggle.click();
    await row('b').getByRole('switch', {name: accountLabel, checked: true, exact: true}).waitFor();
    await observe('b', true, true, 'enabled resource can retry again');

    for (const [status, zh, en, showsHint] of [
      ['invalid', '已失效', 'Invalid', false], ['cooling', '冷却中', 'Cooling down', true], ['ready', '可用', 'Ready', true],
    ]) {
      await page.evaluate(async status => {
        const item = window.managerFixture.plugin.resources[0].resources.find(item => item.id === 'b');
        item.state = status === 'cooling' ? {status, retryAtMs: 1800000000000} : {status};
        const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
        await appStore.refreshPlugins();
      }, status);
      await row('b').getByText(locale === 'zh-CN' ? zh : en, {exact: true}).waitFor();
      await observe('b', true, showsHint, 'resource ' + status);
    }

    if (await page.evaluate(() => window.managerFixture.actions.length) !== 0) throw new Error('a status change invoked a resource action');
    await row('a').getByRole('button', {name: manual, exact: true}).click();
    await page.waitForFunction(() => window.managerFixture.actions.some(call => call.id === 'a' && call.action === 'visible'));
    if (await page.evaluate(() => window.managerFixture.actions.length) !== 1) throw new Error('expected only the single explicit manual action');
  }
  if (failures.length) throw new Error(failures.join('; '));
  return {passed: true, states, locales: 2, explicitManualActions: 2};
}
