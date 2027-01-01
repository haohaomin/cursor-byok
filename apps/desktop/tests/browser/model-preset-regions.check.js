async page => {
  // The fixture records model writes in memory. No provider traffic or real keys.
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const url = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url());
  check(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use the local fixture only');
  await page.goto(url.href);
  await page.setViewportSize({ width: 720, height: 540 });
  await page.getByText('Prompt fixture', { exact: true }).waitFor();
  const form = page.getByRole('dialog', { name: '编辑模型', exact: true });
  const button = name => form.getByRole('button', { name, exact: true });
  const key = form.getByPlaceholder('sk-xxxxxx');
  const pick = async name => {
    await button(name).click();
    check(await key.inputValue() === '', 'Carried a different provider key to ' + name);
    await key.fill('local-fixture');
  };
  const protocol = async name => {
    await button('模型类型').click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const edit = () => page.getByRole('button', {name:'编辑', exact:true}).click();
  const results = [];
  const save = async (type, base, full, endpoint, id, context, output, headers = {}) => {
    await button('保存').click();
    await form.waitFor({ state: 'hidden' });
    const actual = await page.evaluate(() => {
      const m = window.modelPromptFixture.saves.at(-1);
      if (m.api_key !== 'local-fixture') throw Error('Unexpected API Key');
      return [m.type, m.base_url, m.use_full_url, m.openai_endpoint, m.model_id, m.context_window_tokens,
        m.type === 'openai' ? m.max_completion_tokens : m.anthropic_max_tokens, m.custom_headers_enabled, m.custom_headers];
    });
    const expected = [type, base, full, endpoint, id, context, output, Object.keys(headers).length > 0, headers];
    check(JSON.stringify(actual) === JSON.stringify(expected), 'Incorrect saved preset ' + id + ': ' + JSON.stringify(actual));
    results.push(id);
  };
  const select = async id => {
    await form.getByRole('combobox').fill(id);
    await page.getByRole('option', { name:id, exact:true }).click();
  };
  const chat = '/v1/chat/completions';
  await edit();
  await button('智谱 GLM').click();
  await protocol('OpenAI');
  await key.fill('coding-plan-only');
  await pick('BigModel API');
  await save('openai', 'https://open.bigmodel.cn/api/paas/v4/chat/completions', true, chat, 'glm-4.7-flash', 200000, 32768);
  await edit();
  await pick('Z.AI API');
  await save('openai', 'https://api.z.ai/api/paas/v4/chat/completions', true, chat, 'glm-4.7-flash', 200000, 32768);
  await edit();
  await pick('MiniMax CN');
  await form.getByRole('textbox', { name: /^服务器地址/ }).fill('https://api.minimax.cn/v1/');
  await protocol('Anthropic');
  check(await key.inputValue() === 'local-fixture', 'Lost the same-site MiniMax key');
  check(await button('BigModel API').count() === 0 && await button('Cline API').count() === 0, 'Exposed OpenAI-only preset');
  await select('MiniMax-M3.1-Flash');
  const display = form.getByRole('textbox', { name: /^显示名称/ });
  check(await display.inputValue() === 'MiniMax M3.1 Flash (CN)', 'After changing protocol, selected M3.1 Flash but display name is ' + await display.inputValue());
  await save('anthropic', 'https://api.minimax.cn/anthropic', false, '', 'MiniMax-M3.1-Flash', 1000000, 65536);
  await edit();
  await pick('MiniMax Global');
  await select('MiniMax-M3');
  await save('anthropic', 'https://api.minimax.io/anthropic', false, '', 'MiniMax-M3', 1000000, 65536);
  await edit();
  await protocol('OpenAI');
  check(await key.inputValue() === 'local-fixture', 'Lost the same-site global MiniMax key');
  await button('MiniMax Global').click();
  await save('openai', 'https://api.minimax.io', false, '/v1/responses', 'MiniMax-M4', 1000000, 65536);
  await edit();
  await pick('MiniMax CN');
  await save('openai', 'https://api.minimax.cn', false, '/v1/responses', 'MiniMax-M4', 1000000, 65536);
  await edit();
  await pick('Google Gemini（OpenAI 兼容）');
  await select('gemini-3.1-flash-lite');
  await save('openai', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', true, chat, 'gemini-3.1-flash-lite', 1048576, 65536);
  await edit();
  await pick('Cline API');
  await save('openai', 'https://api.cline.bot/api', false, chat, 'minimax/minimax-m2.5', null, null, {'X-Response-Format':'openai'});
  await edit();
  await pick('DeepSeek');
  await pick('SenseNova');
  check(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Horizontal overflow in the model editor');
  await save('openai', 'https://token.sensenova.cn', false, chat, 'sensenova-6.8-flash-lite', null, null);
  check(await page.evaluate(() => window.modelPromptFixture.saves.length) === results.length, 'Unexpected model update');
  // Start from a saved Anthropic limit and a blank OpenAI limit. Switching
  // protocols can fill the blank, but must leave the user's other fields alone.
  await page.reload();
  await edit();
  const output = form.getByRole('spinbutton', { name: /^最大输出 Token/ });
  const savedLimit = await output.inputValue();
  await protocol('OpenAI');
  await pick('MiniMax CN');
  await protocol('Anthropic');
  await select('MiniMax-M3');
  check(Boolean(savedLimit) && await output.inputValue() === savedLimit, 'Replaced a saved Anthropic limit');
  await display.fill('Custom MiniMax');
  await output.fill('24576');
  await protocol('OpenAI');
  check(await output.inputValue() === '65536', 'Wrong output limit for OpenAI');
  await select('MiniMax-M4');
  await protocol('Anthropic');
  check(await output.inputValue() === '24576' && await display.inputValue() === 'Custom MiniMax', 'Lost manual edits on protocol change');
  await button('取消').click();
  check(await page.evaluate(() => window.modelPromptFixture.saves.length) === 0, 'Unexpected save on cancel');
  return {passed: true, results};
}
