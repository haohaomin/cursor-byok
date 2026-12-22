async page => {
  const base = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url()).href;
  await page.goto(base);
  await page.getByText('Prompt fixture', {exact:true}).waitFor();
  await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    const seed = window.modelPromptFixture.models[0];
    const original = window.fetch;
    const fixture = window.cursorEmptyCatalog = { plugins: [], writes: 0, previews: 0 };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method !== 'GET' && url.pathname.startsWith('/__byok-api__/api/')) fixture.writes++;
      if (url.pathname === '/__byok-api__/api/plugins' && method === 'GET') return Promise.resolve(Response.json(fixture.plugins));
      if (url.pathname === '/__byok-api__/api/models/import-v0049' && method === 'GET') fixture.previews++;
      return original(input, init);
    };
    fixture.set = async (configured, enabled, withApiModel) => {
      fixture.plugins = configured === null ? [] : [{
        id:'fixture', name:'Fixture plugin', version:'1.0', author:null, icon:'', resources:[],
        providers:[{ id:'provider', pluginId:'fixture', displayName:'Fixture provider', description:null,
          providerType:'openai', resourceType:null, hasModels:true, configured,
          models:enabled.map((flag, index) => ({
            id:'fixture:model:' + index, pluginId:'fixture', pluginName:'Fixture plugin', providerId:'provider',
            modelId:'demo-' + index, displayName:'Plugin option ' + index, description:null, icon:'',
            providerType:'openai', maxOutputTokens:null, images:false, enabled:flag,
          })),
        }],
      }];
      window.modelPromptFixture.models = withApiModel ? [seed] : [];
      await appStore.refresh();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
  });
  const body = page.getByRole('main');
  const heading = body.getByText('还没有可供 Cursor 使用的模型', {exact:true});
  const add = body.locator('button').filter({hasText:/^添加模型$/});
  const legacy = body.getByRole('button', {name:'导入旧版配置', exact:true});
  const cases = [
    ['no plugins', null, [], false, true, false],
    ['configured but empty', true, [], false, true, false],
    ['all disabled', true, [false,false], false, true, false],
    ['unconfigured provider', false, [true], false, true, false],
    ['one enabled plugin model', true, [false,true], false, false, true],
    ['ordinary API model', true, [], true, false, false],
  ];
  const failures = [];
  for (const [name, configured, enabled, apiModel, empty, pluginRow] of cases) {
    await page.evaluate(args => window.cursorEmptyCatalog.set(...args), [configured,enabled,apiModel]);
    const actual = await Promise.all([heading, add, legacy, body.getByText('Plugin option 1', {exact:true}),
      body.getByText('Prompt fixture', {exact:true})].map(locator => locator.isVisible()));
    if (JSON.stringify(actual) !== JSON.stringify([empty,empty,empty,pluginRow,apiModel])) failures.push({name,actual});
    if (await body.getByText('Plugin option 0', {exact:true}).isVisible()) failures.push({name, leakedDisabled:true});
  }
  if (failures.length) throw new Error('catalog states: ' + JSON.stringify(failures));
  await page.evaluate(() => window.cursorEmptyCatalog.set(true, [], false));
  await add.click();
  const editor = page.getByRole('dialog', {name:'添加模型',exact:true});
  await editor.getByRole('button', {name:'取消',exact:true}).click();
  await legacy.click();
  const preview = page.getByRole('alertdialog', {name:'确认导入旧版模型配置',exact:true});
  await preview.getByRole('button', {name:'取消',exact:true}).click();
  const counts = await page.evaluate(() => [window.cursorEmptyCatalog.previews, window.cursorEmptyCatalog.writes]);
  if (counts[0] !== 1 || counts[1] !== 0) throw new Error('preview GET / mutations: ' + counts);
  return {passed:true, catalogStates:cases.length, openAndCancel:['add','legacy import'], previewReads:counts[0], writes:counts[1]};
}
