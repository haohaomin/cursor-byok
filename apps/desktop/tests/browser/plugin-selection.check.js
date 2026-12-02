async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const results = [];
  for (const locale of ['zh-CN', 'en-US']) {
    const zh = locale === 'zh-CN';
    const manage = zh ? '账号管理' : 'Manage accounts';
    const current = name => zh ? `当前账号：Account ${name}` : `Current account: Account ${name}`;
    const select = name => zh ? `使用账号 Account ${name}` : `Use account Account ${name}`;
    const auto = zh ? '自动切换账号' : 'Switch accounts automatically';
    const cancel = zh ? '取消' : 'Cancel';
    const remove = zh ? '删除' : 'Delete';
    await page.goto(new URL(`/__byok-api__/tests/browser/plugin-manager.html?locale=${locale}#/plugins`, page.url()).href);
    await page.getByRole('button', {name:manage, exact:true}).click();
    await page.waitForFunction(() => window.managerFixture.events.includes('complete:c'));
    await page.getByRole('button', {name:current('a'), exact:true}).waitFor();
    check(await page.getByRole('switch', {name:auto,exact:true}).getAttribute('aria-checked') === 'false', 'auto must default off');

    await page.evaluate(() => window.managerFixture.hold.add('selection'));
    await page.getByRole('button', {name:select('b'), exact:true}).click();
    await page.waitForFunction(() => window.managerFixture.held.has('selection'));
    check(await page.getByRole('button', {name:current('a'), exact:true}).count() === 1, 'uncommitted choice shown as current');
    await page.evaluate(() => { window.managerFixture.hold.delete('selection'); window.managerFixture.held.get('selection')(); });
    await page.getByRole('button', {name:current('b'), exact:true}).waitFor();
    results.push(`${locale}: default and persisted choice; no optimistic false success`);

    await page.evaluate(() => window.managerFixture.fail.add('selection'));
    await page.getByRole('button', {name:select('c'), exact:true}).click();
    await page.getByRole('alert').filter({hasText:'selection failed'}).waitFor();
    check(await page.getByRole('button', {name:current('b'), exact:true}).count() === 1, 'failed selection lost old choice');
    await page.evaluate(() => window.managerFixture.fail.delete('selection'));
    await page.getByRole('switch', {name:auto,exact:true}).click();
    await page.waitForFunction(() => window.managerFixture.plugin.resources[0].selection.autoSwitch);
    await page.getByRole('switch', {name:auto,exact:true,checked:true}).waitFor();
    await page.evaluate(() => window.managerFixture.fail.add('auto-switch'));
    await page.getByRole('switch', {name:auto,exact:true}).click();
    await page.getByRole('alert').filter({hasText:'auto-switch failed'}).waitFor();
    check(await page.getByRole('switch', {name:auto,exact:true}).getAttribute('aria-checked') === 'true', 'failed switch write changed UI');
    await page.evaluate(() => window.managerFixture.fail.delete('auto-switch'));
    results.push(`${locale}: failed writes preserve account and switch`);

    await page.evaluate(async () => {
      window.managerFixture.holdSnapshot = true;
      const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
      void appStore.refreshPlugins();
    });
    await page.waitForFunction(() => window.managerFixture.snapshotHeld !== null);
    await page.getByRole('button', {name:select('c'), exact:true}).click();
    await page.waitForFunction(() => window.managerFixture.plugin.resources[0].selection.resourceId === 'c');
    await page.evaluate(() => window.managerFixture.snapshotHeld());
    await page.getByRole('button', {name:current('c'), exact:true}).waitFor();
    results.push(`${locale}: pre-save snapshot cannot hide saved choice`);

    const row = () => page.getByText('Account c', {exact:true}).locator('..').locator('..');
    await row().getByRole('button', {name:remove,exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button', {name:cancel,exact:true}).click();
    check(!(await page.evaluate(() => window.managerFixture.events)).includes('delete:c'), 'cancel sent deletion');
    await row().getByRole('button', {name:remove,exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button', {name:remove,exact:true}).click();
    await page.getByRole('button', {name:current('a'),exact:true}).waitFor();
    await page.getByText('Account c', {exact:true}).waitFor({state:'detached'});
    const deletes = await page.evaluate(() => window.managerFixture.events.filter(event => event.startsWith('delete:')));
    check(JSON.stringify(deletes) === JSON.stringify(['delete:c']), 'deletion must affect only confirmed account');
    await page.getByRole('dialog').getByRole('button', {name:cancel,exact:true}).click();
    await page.getByRole('button', {name:manage,exact:true}).click();
    await page.getByRole('button', {name:current('a'),exact:true}).waitFor();
    check(await page.getByRole('switch', {name:auto,exact:true}).getAttribute('aria-checked') === 'true', 'reopen lost switch preference');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'document overflow');
    await page.mouse.move(800, 545);
    await page.screenshot({path:`/private/tmp/pr497-choice-${locale}.png`});
    results.push(`${locale}: delete cancel/confirm and reopen at 820×558`);
  }
  return {passed:true, scenarios:results};
}
