async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(new URL('/__byok-api__/tests/browser/channels.html?locale=zh-CN#/harness/cursor', page.url()).href);
  await page.getByText('Standalone', { exact: true }).waitFor();
  await page.getByRole('button', { name: '新建渠道', exact: true }).click();
  const channel = page.getByRole('dialog', { name: '新建渠道', exact: true });
  await channel.getByRole('textbox', { name: '渠道名称', exact: true }).fill('Pointer fixture');
  await channel.getByRole('textbox', { name: '服务器地址', exact: true }).fill('http://127.0.0.1:9');
  await channel.getByRole('textbox', { name: 'API Key 显示敏感内容', exact: true }).fill('synthetic-browser-only');
  await channel.getByRole('button', { name: '保存', exact: true }).click();
  await channel.waitFor({ state: 'hidden' });

  const header = page.getByRole('button', { name: 'Pointer fixture · 0', exact: true }).locator('../..');
  await header.getByRole('button', { name: '添加模型', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加模型', exact: true });
  const combo = dialog.getByRole('combobox');
  const picker = dialog.getByRole('button', { name: /^筛选项：选择要添加的模型/ });
  const list = page.getByRole('listbox', { name: '选择要添加的模型', exact: true });

  await dialog.getByRole('button', { name: '获取模型', exact: true }).click();
  await page.getByRole('listbox').waitFor();
  await combo.press('Escape');
  check(await combo.getAttribute('aria-expanded') === 'false' && await dialog.isVisible(), 'Model list Escape did not retain the draft');
  const before = await picker.boundingBox();
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(150); // Also cover a slower click, not only immediate mouseup.
  const pressed = await picker.boundingBox();
  const stillUnderPointer = await picker.evaluate((element, point) =>
    element.contains(document.elementFromPoint(point.x, point.y)), { x, y });
  await page.mouse.up();
  check(stillUnderPointer && Math.abs(pressed.y - before.y) <= 1,
    'A focus-driven hint moved the next button during pointer down: ' + JSON.stringify({ before, pressed }));
  await list.waitFor();
  check(await picker.getAttribute('aria-expanded') === 'true', 'The first click did not open the batch picker');
  await list.getByRole('option', { name: 'catalog-b', exact: true }).click();
  await list.getByRole('option', { name: 'catalog-c', exact: true }).click();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '批量添加 1 个模型', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const imported = await page.evaluate(() => {
    const fixture = window.channelFixture;
    const hashes = fixture.catalog.channels.find(c => c.name === 'Pointer fixture').model_hashes;
    return fixture.models.filter(m => hashes.includes(m.model_hash)).map(m => m.model_id);
  });
  check(JSON.stringify(imported) === '["catalog-a"]', 'Incorrect synthetic batch selection: ' + JSON.stringify(imported));
  return { passed: true, displacement: pressed.y - before.y, openedFirstClick: true, imported };
}
