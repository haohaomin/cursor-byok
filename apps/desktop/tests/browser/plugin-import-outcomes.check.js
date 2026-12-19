async page => {
  const failures = [];
  let submissions = 0;
  for (const [locale, more, bulkImport, summary, sync] of [
    ['zh-CN', '更多', '批量导入', (a,u) => '导入完成：新增 ' + a + '，更新 ' + u, e => '账号已保存，但同步模型失败：' + e],
    ['en-US', 'More', 'Bulk import', (a,u) => 'Import finished: ' + a + ' added, ' + u + ' updated', e => 'The account was saved, but model sync failed: ' + e],
  ]) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=' + locale + '#/plugins', page.url()).href);
    const menu = page.getByRole('button', {name: more, exact: true});
    await menu.waitFor();
    await page.evaluate(async () => {
      const f = window.managerFixture;
      const resource = f.plugin.resources[0];
      resource.import = {displayName: 'Synthetic import', description: null, accept: ['.json'], multiple: true};
      f.importRequests = [];
      const original = window.fetch;
      window.fetch = async (input, init) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
        if (init?.method === 'POST' && path.endsWith('/resources/account/import')) {
          f.importRequests.push(JSON.parse(init.body));
          return Response.json(f.importReply.body, {status: f.importReply.status});
        }
        return original(input, init);
      };
      const {appStore} = await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    const cases = [
      {name:'success', added:2, updated:1, warnings:[], modelSyncError:null},
      {name:'warnings', added:1, updated:2, warnings:['Fixture: skipped 3 blank rows', 'Fixture: unknown field ignored'], modelSyncError:null},
      {name:'sync error', added:0, updated:4, warnings:[], modelSyncError:'Fixture: sync paused A'},
      {name:'both', added:3, updated:0, warnings:['Fixture: skipped 7 blank rows', 'Fixture: extra field ignored'], modelSyncError:'Fixture: sync paused B'},
      {name:'rejected', error:'Fixture: rejected import before saving'},
    ];
    for (const [index, {name, error, ...outcome}] of cases.entries()) {
      await page.evaluate(reply => {window.managerFixture.importReply = reply;},
        error ? {status: 503, body: {message: error}} : {status: 200, body: outcome});
      await menu.click();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('menuitem', {name: bulkImport, exact: true}).click();
      await (await chooser).setFiles({name: 'synthetic-input-only.json', mimeType: 'application/json', buffer: Buffer.from('{"fixture":true}')});
      const count = summary(outcome.added, outcome.updated);
      const marker = error || outcome.modelSyncError || outcome.warnings[0] || count;
      const toast = page.getByRole('status').filter({hasText: marker});
      await toast.waitFor();
      const actual = await toast.innerText();
      const expected = error ? [error] : [count, ...outcome.warnings, ...(outcome.modelSyncError ? [sync(outcome.modelSyncError)] : [])];
      for (const part of expected) if (!actual.includes(part)) failures.push(locale + ' ' + name + ' missing: ' + part);
      if (actual.includes('synthetic-input-only.json') || actual.includes('{"fixture":true}')) throw new Error('unrequested import filename or contents displayed');
      if (error && actual.includes(summary(3,0))) throw new Error('rejected write showed the previous success');
      await page.waitForFunction(() => document.querySelector('input[type=file]')?.files.length === 0);
      const requests = await page.evaluate(() => window.managerFixture.importRequests);
      if (requests.length !== index + 1 || JSON.stringify(requests[index]) !== JSON.stringify([{name:'synthetic-input-only.json',content:'{"fixture":true}'}])) throw new Error('expected exactly one synthetic import per file choice');
      submissions++;
    }
  }
  if (failures.length) throw new Error(failures.join('; '));
  return {passed:true, locales:2, scenariosPerLocale:5, submissions};
}
