async page => {
  const same = (actual, expected, label) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error(label + ': ' + JSON.stringify(actual) + ' != ' + JSON.stringify(expected));
  };
  const open = async () => {
    await page.getByRole('button', {name:'编辑', exact:true}).click();
    return page.getByRole('dialog', {name:'编辑模型'});
  };
  const pick = async (form, id) => {
    await form.getByRole('combobox').fill(id);
    await page.getByRole('option', {name:id, exact:true}).click();
  };
  const save = async form => {
    await form.getByPlaceholder('sk-xxxxxx').fill('local-fixture');
    await form.getByRole('button', {name:'保存', exact:true}).click();
    await form.waitFor({state:'hidden'});
    return await page.evaluate(() => {
      const x=window.modelPromptFixture.saves.at(-1);
      return [x.model_id, x.display_name, x.context_window_tokens, x.type === 'openai' ? x.max_completion_tokens : x.anthropic_max_tokens];
    });
  };
  const start = async (preset = '智谱 GLM') => {
    await page.reload();
    const form = await open();
    await form.getByRole('button', {name:preset, exact:true}).click();
    return form;
  };
  let form = await start();
  await pick(form, 'glm-5.2');
  same(await save(form), ['glm-5.2','GLM 5.2',200000,32768], 'selected sibling should own automatically generated metadata');
  form = await open(); // Already-persisted fields do not become owned by a new edit session.
  await pick(form, 'glm-5.3');
  same(await save(form), ['glm-5.3','GLM 5.2',200000,32768], 'reopened fields were rewritten without applying the preset');
  form = await start();
  await form.getByRole('textbox', {name:/^显示名称/}).fill('团队显示名');
  await form.getByRole('spinbutton', {name:/^上下文窗口 Token/}).fill('310000');
  await pick(form, 'glm-4.7');
  same(await save(form), ['glm-4.7','团队显示名',310000,32768], 'keep explicit label/context, update still-automatic output');
  form = await start();
  const explicit = form.getByRole('spinbutton', {name:/^最大输出 Token/});
  await explicit.fill('64000'); await explicit.fill('65536');
  await pick(form, 'glm-5.2');
  same(await save(form), ['glm-5.2','GLM 5.2',200000,65536], 'manually re-entered original number should stay custom');
  form = await start();
  await form.locator('input[placeholder^="https://"]').fill('https://example.invalid/local-fixture');
  await form.getByRole('combobox').fill('glm-5.2');
  same(await save(form), ['glm-5.2','GLM 5.3',1000000,65536], 'a custom endpoint should not inherit new defaults from the former provider');
  form = await start('DeepSeek');
  await pick(form, 'deepseek-v4-flash');
  same(await save(form), ['deepseek-v4-flash','DeepSeek V4 Flash',1000000,null], 'sibling without published output hint should not inherit prior model limit');
  form = await start('DeepSeek');
  await form.getByRole('spinbutton', {name:/^最大输出 Token/}).fill('24000');
  await pick(form, 'deepseek-v4-flash');
  same(await save(form), ['deepseek-v4-flash','DeepSeek V4 Flash',1000000,24000], 'manual output cap is retained');
  form = await start();
  const protocol = form.getByRole('button', {name:'模型类型', exact:true});
  await protocol.click();
  await page.getByRole('option', {name:'Anthropic',exact:true}).click();
  await form.getByRole('button',{name:'智谱 GLM',exact:true}).click();
  await pick(form,'glm-4.7');
  same(await save(form),['glm-4.7','GLM 4.7',200000,32768],'Anthropic output bound follows its own field');
  return {passed:true,scenarios:['GLM metadata', 'reopen preserves existing values', 'per-field override', 're-entered number', 'changed endpoint', 'unspecified output', 'manual output', 'Anthropic output']};
}
