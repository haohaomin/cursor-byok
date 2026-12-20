async page => {
  const check = (ok, msg) => { if (!ok) throw new Error(msg); };
  const base = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url()).href;
  await page.goto(base);
  await page.getByText('Prompt fixture', {exact:true}).waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.presetNotePosts = [];
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path === '/__byok-api__/api/models' && init?.method === 'POST') {
        const { models } = JSON.parse(init.body);
        window.presetNotePosts.push(models.map(model => [model.model_id, model.tooltip_data]));
        return Promise.resolve(Response.json(models, {status:201}));
      }
      return original(input, init);
    };
  });
  const open = page.getByRole('button', {name:'添加模型',exact:true});
  const dialog = page.getByRole('dialog', {name:'添加模型',exact:true});
  const pick = name => dialog.getByRole('button', {name,exact:true}).click();
  const note = dialog.getByRole('textbox', {name:/^备注/});
  const cases = [
    ['follow new preset', [['pick','智谱 GLM'],['pick','DeepSeek']], 'deepseek-v4-pro', 'DeepSeek'],
    ['explicit field label', [['type','备注'],['pick','智谱 GLM']], 'glm-5.3', '备注'],
    ['manual note', [['pick','智谱 GLM'],['type','A private description'],['pick','DeepSeek']], 'deepseek-v4-pro', 'A private description'],
    ['manual note equal to old preset', [['pick','智谱 GLM'],['type','x'],['type','智谱 GLM'],['pick','DeepSeek']], 'deepseek-v4-pro', '智谱 GLM'],
    ['clear then use new default', [['type','x'],['type',''],['pick','Kimi (Moonshot)']], 'k3', 'Kimi (Moonshot)'],
  ];
  const failures = [];
  for (const [name, actions, expectedModel, expectedNote] of cases) {
    await open.click();
    for (const [kind, text] of actions) {
      if (kind === 'pick') await pick(text); else await note.fill(text);
    }
    const observed = await note.inputValue();
    await dialog.locator('input[type=password]').fill('local-fixture');
    await dialog.getByRole('button', {name:'保存',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const payload = await page.evaluate(() => window.presetNotePosts.at(-1));
    if (observed !== expectedNote || JSON.stringify(payload) !== JSON.stringify([[expectedModel,expectedNote]])) {
      failures.push({name,observed,payload});
    }
  }
  const { count, saves } = await page.evaluate(async () => {
    const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
    window.modelPromptFixture.models[0].tooltip_data = '智谱 GLM';
    await appStore.refresh();
    return {count:window.presetNotePosts.length,saves:window.modelPromptFixture.saves.length};
  });
  check(count === cases.length && saves === 0, 'Unexpected create/update requests');
  await page.getByRole('button', {name:'编辑',exact:true}).click();
  const edit = page.getByRole('dialog', {name:'编辑模型',exact:true});
  await edit.getByRole('button', {name:'DeepSeek',exact:true}).click();
  await edit.locator('input[type=password]').fill('local-fixture');
  await edit.getByRole('button', {name:'保存',exact:true}).click();
  await edit.waitFor({state:'hidden'});
  const updates = await page.evaluate(() => window.modelPromptFixture.saves.map(model => model.tooltip_data));
  if (JSON.stringify(updates) !== JSON.stringify(['智谱 GLM'])) failures.push({existingNotes:updates});
  if (failures.length) throw Error('Incorrect saved preset descriptions: ' + JSON.stringify(failures));
  return {passed:true, created:count, updated:updates.length, cases:[...cases.map(row=>row[0]),'persisted description']};
}
