async page => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  const open = async () => {
    await page.getByRole('button', { name: '账号管理', exact: true }).click();
  };
  const events = () => page.evaluate(() => window.managerFixture.events.slice());
  const completed = id => page.waitForFunction(id => window.managerFixture.events.includes(`complete:${id}`), id);
  const close = () => page.getByRole('dialog').getByRole('button', {name: '取消', exact: true}).click();
  const reset = async () => {
    await page.bringToFront();
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html#/plugins', page.url()).href);
    await page.reload();
  };
  const results = [];

  await reset(); await open(); await completed('c');
  await page.getByText('周额度 剩余 67%', {exact: true}).nth(2).waitFor();
  const first = await events();
  check(JSON.stringify(first.filter(e => e.startsWith('refresh:'))) === JSON.stringify(['refresh:a','refresh:b','refresh:c']), 'open did not refresh all accounts exactly once');
  await page.waitForFunction(count => window.managerFixture.events.filter(e => e === 'snapshot').length > count,
    first.filter(e => e === 'snapshot').length, {timeout:15000});
  const polled = await events();
  check(polled.filter(e => e === 'snapshot').length > first.filter(e => e === 'snapshot').length, 'visible manager did not poll local data');
  check(polled.filter(e => e.startsWith('refresh:')).length === 3, 'polling repeated remote quota requests');
  await page.evaluate(async () => { window.managerFixture.add('d'); const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts'); await appStore.refreshPlugins(); });
  await completed('d');
  check((await events()).filter(e => e.startsWith('refresh:')).length === 4, 'new resource repeated earlier refreshes');
  await close();
  const closed = await events();
  await page.waitForTimeout(5500);
  check(JSON.stringify(await events()) === JSON.stringify(closed), 'closed manager started requests');
  results.push('open, local polling, new account, close');

  await reset();
  await page.evaluate(() => window.managerFixture.hold.add('a'));
  await open();
  await page.waitForFunction(() => window.managerFixture.held.has('a'));
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.evaluate(() => window.managerFixture.held.get('a')());
  await completed('a');
  const hidden = await events();
  await page.waitForTimeout(5500);
  check(JSON.stringify(await events()) === JSON.stringify(hidden), 'hidden document started requests');
  check(hidden.filter(e => e.startsWith('refresh:')).length === 1, 'hidden document started another account');
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await completed('c');
  check((await events()).filter(e => e === 'refresh:a').length === 1, 'resume refreshed completed account again');
  results.push('synthetic document visibility pauses queue and polling, visible resumes');

  await reset();
  await page.evaluate(() => window.managerFixture.hold.add('a'));
  await open(); await page.waitForFunction(() => window.managerFixture.held.has('a'));
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.getByRole('link', {name: '系统设置', exact: true}).waitFor();
  await page.waitForTimeout(300);
  await page.evaluate(() => window.managerFixture.held.get('a')());
  await completed('a');
  const inactive = await events();
  await page.waitForTimeout(5500);
  check(JSON.stringify(await events()) === JSON.stringify(inactive), 'cached inactive route started requests');
  check(inactive.filter(e => e.startsWith('refresh:')).length === 1, 'inactive route refreshed another account');
  await page.evaluate(() => { location.hash = '#/plugins'; });
  await completed('c');
  results.push('cached route pauses and resumes without remount requirement');

  await reset();
  await page.evaluate(() => window.managerFixture.hold.add('a'));
  await open(); await page.waitForFunction(() => window.managerFixture.held.has('a'));
  await close(); await open();
  check((await events()).filter(e => e === 'refresh:a').length === 1, 'reopen duplicated in-flight refresh');
  await page.evaluate(() => window.managerFixture.held.get('a')());
  await completed('c');
  check((await events()).filter(e => e.startsWith('refresh:')).length === 3, 'old manager continued its queue after closing');
  results.push('close/reopen joins in-flight refresh and discards old queue');

  await reset();
  await page.evaluate(() => window.managerFixture.fail.add('b'));
  await open(); await completed('c');
  await page.getByRole('alert').filter({hasText:'Account b'}).waitFor();
  await page.evaluate(() => window.managerFixture.fail.delete('b'));
  const row = page.getByText('Account b', {exact:true}).locator('..').locator('..');
  await row.getByRole('button', {name:'刷新',exact:true}).click();
  await row.getByText('周额度 剩余 67%',{exact:true}).waitFor();
  check(await page.getByRole('alert').count() === 0, 'manual recovery retained obsolete failure');
  check((await events()).filter(e => e === 'refresh:b').length === 2, 'manual refresh did not retry failed account');
  results.push('one failure does not block other accounts; manual retry recovers');

  await reset();
  await page.evaluate(() => { window.managerFixture.hold.add('a'); window.managerFixture.hold.add('b'); });
  await open(); await page.waitForFunction(() => window.managerFixture.held.has('a'));
  await page.getByText('Account b', {exact:true}).locator('..').locator('..').getByRole('button', {name:'刷新',exact:true}).click();
  await page.waitForFunction(() => window.managerFixture.held.has('b'));
  await page.evaluate(() => window.managerFixture.held.get('a')());
  await completed('a');
  await page.waitForTimeout(100);
  check(!(await events()).includes('refresh:c'), 'automatic queue did not pause for manual action');
  await page.evaluate(() => window.managerFixture.held.get('b')());
  await completed('c');
  check((await events()).filter(e => e === 'refresh:b').length === 1, 'automatic queue repeated manually refreshed account');
  results.push('manual work pauses queue and counts as this window\'s refresh');

  await reset();
  await page.evaluate(() => { window.managerFixture.hold.add('a'); window.managerFixture.holdSnapshot = true; });
  await open();
  await page.waitForFunction(() => window.managerFixture.held.has('a') && window.managerFixture.snapshotHeld !== null);
  await page.evaluate(() => window.managerFixture.held.get('a')());
  await completed('a');
  await page.evaluate(() => window.managerFixture.snapshotHeld());
  await completed('c');
  await page.getByText('周额度 剩余 67%', {exact:true}).nth(2).waitFor();
  results.push('a read started before refresh is followed by a fresh snapshot');

  await reset();
  await page.evaluate(() => { window.managerFixture.plugin.resources[0].canRefresh = false; });
  await open(); await page.waitForTimeout(200);
  check(!(await events()).some(e => e.startsWith('refresh:')), 'unsupported resources were refreshed');
  results.push('resources without refresh support are skipped');

  await reset();
  await page.evaluate(() => window.managerFixture.fail.add('b'));
  await open(); await completed('c');
  await page.getByRole('alert').filter({hasText:'Account b'}).waitFor();
  await page.evaluate(async () => {
    const resources = window.managerFixture.plugin.resources[0];
    resources.resources = resources.resources.filter(item => item.id !== 'b');
    const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await page.getByText('Account b', {exact:true}).waitFor({state:'detached'});
  check(await page.getByRole('alert').count() === 0, 'removed account retained its failure');
  results.push('removed accounts no longer show obsolete refresh failures');
  return {passed: true, scenarios: results};
}
