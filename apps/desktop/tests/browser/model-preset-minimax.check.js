async page => {
  const base = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url());
  await page.goto(base.href);
  await page.getByText('Prompt fixture', { exact: true }).waitFor();
  const open = page.getByRole('button', { name: '添加模型', exact: true });
  const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const address = dialog.getByRole('textbox', { name: /^服务器地址/ });
  const key = dialog.getByPlaceholder('sk-xxxxxx');
  const model = dialog.getByRole('combobox');
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  await open.click();
  const regions = [['MiniMax CN', 'https://api.minimax.cn'], ['MiniMax Global', 'https://api.minimax.io']];
  const labels = new Set();
  for (const [name, origin] of regions) {
    check(await button(name).count() === 1, 'Missing region ' + name);
    await button(name).click();
    check(await address.inputValue() === origin, 'Wrong Responses base in ' + name);
    check(await model.inputValue() === 'MiniMax-M4', 'Wrong model in ' + name);
    await button('请求协议').getByText('Responses API', { exact: true }).waitFor();
    labels.add(await dialog.getByRole('textbox', { name: /^显示名称/ }).inputValue());
    await address.fill(origin + '/v1/');
    await key.fill('synthetic');
    for (const protocol of ['Anthropic', 'OpenAI']) {
      await button('模型类型').click();
      await page.getByRole('option', { name: protocol, exact: true }).click();
      check(await address.inputValue() === origin + (protocol === 'Anthropic' ? '/anthropic' : ''), 'Region changed on protocol switch');
      check(await key.inputValue() === 'synthetic', 'Same-region switch dropped the key');
    }
    await model.fill('MiniMax-M3.1');
    await page.getByRole('option', { name: 'MiniMax-M3.1-Flash', exact: true }).click();
    await button(regions.find(row => row[0] !== name)[0]).click();
    check(await key.inputValue() === '', 'Switching regions retained a key');
  }
  check(labels.size === 2, 'Region missing from model display names');
  await button('取消').click();
  return { passed: true, labels: [...labels] };
}
