async page => {
  const failures = [];
  let textClicks = 0, intentionalWrites = 0;
  for (const [locale, manage, title, auto, rowToggle, detail, quota] of [
    ['zh-CN', '账号管理', '测试账号', '自动切换账号', '启用 Account a', '本机说明', '周额度 剩余 11%'],
    ['en-US', 'Manage accounts', 'Test accounts', 'Switch accounts automatically', 'Enable Account a', 'Fixture description', 'Weekly quota: 11% left'],
  ]) for (const selectable of [true, false]) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=' + locale + '&selection=' + selectable + '#/plugins', page.url()).href);
    const open = page.getByRole('button', {name: manage, exact: true});
    await open.waitFor();
    await page.evaluate(async selectable => {
      const f = window.managerFixture, group = f.plugin.resources[0];
      group.canRefresh = false;
      if (!selectable) group.selection = null;
      group.resources[1].description = {'zh-CN': '本机说明', 'en-US': 'Fixture description'};
      f.writes = [];
      const original = window.fetch;
      window.fetch = async (input, init) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
        if (init?.method === 'PUT' && path.includes('/resources/account/')) {
          const enabled = JSON.parse(init.body).enabled;
          const resource = path.match(/\/resources\/account\/([^/]+)\/enabled$/);
          if (!resource && !path.endsWith('/resources/account/auto-switch')) throw new Error('unexpected resource write: ' + path);
          f.writes.push([resource ? resource[1] : 'auto-switch', enabled]);
          if (resource) {
            group.resources.find(item => item.id === resource[1]).enabled = enabled;
            return new Response(null, {status: 204});
          }
        }
        return original(input, init);
      };
      const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    }, selectable);
    await open.click();
    const dialog = page.getByRole('dialog');
    const toggle = dialog.getByRole('switch', {name: selectable ? auto : rowToggle, exact: true});
    const writes = () => page.evaluate(() => window.managerFixture.writes.slice());
    const texts = [dialog.getByText(title, {exact: true}), dialog.getByText('Account c', {exact: true}),
      dialog.getByText(detail, {exact: true}), dialog.getByText(quota, {exact: true}).nth(1)];
    for (const el of texts) {
      await el.click();
      // Allow the manager's request/readback turn to finish before clicking again.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      textClicks++;
    }
    const after = await writes();
    if (after.length) failures.push(locale + ' selectable=' + selectable + ': text caused ' + JSON.stringify(after));
    if (await dialog.getByRole('group', {name: title, exact: true}).count() !== 1) failures.push(locale + ': missing named resource group');

    const before = (await toggle.getAttribute('aria-checked')) === 'true';
    await toggle.click();
    await dialog.getByRole('switch', {name: selectable ? auto : rowToggle, exact: true, checked: !before}).waitFor();
    await toggle.focus();
    await page.keyboard.press('Space');
    await dialog.getByRole('switch', {name: selectable ? auto : rowToggle, exact: true, checked: before}).waitFor();
    const id = selectable ? 'auto-switch' : 'a';
    const explicit = (await writes()).slice(after.length);
    if (JSON.stringify(explicit) !== JSON.stringify([[id,!before],[id,before]])) failures.push('incorrect direct pointer/keyboard writes: ' + JSON.stringify(explicit));
    intentionalWrites += explicit.length;
    if (selectable) {
      await dialog.getByText(auto, {exact: true}).click();
      await dialog.getByRole('switch', {name: auto, exact: true, checked: !before}).waitFor();
      const captionWrites = (await writes()).slice(after.length + explicit.length);
      if (JSON.stringify(captionWrites) !== JSON.stringify([[id,!before]])) failures.push('incorrect switch-caption writes');
      intentionalWrites += captionWrites.length;
    }
  }
  if (failures.length) throw new Error(failures.join('; '));
  return {passed: true, textClicks, intentionalWrites, locales: 2, selectionModes: 2};
}
