async page => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  await page.goto(new URL('/__byok-api__/tests/browser/compaction.html#/settings', page.url()).href);
  await page.reload();
  await page.setViewportSize({width:820,height:558});
  const card = page.getByText('自动压缩设置',{exact:true}).locator('xpath=ancestor::section[1]');
  const edit = () => card.getByRole('button',{name:'编辑',exact:true}).click();
  const save = () => card.getByRole('button',{name:'保存',exact:true}).click();
  const reserve = card.getByRole('textbox',{name:'自动压缩预留空间（token）',exact:true});
  const timeout = card.getByRole('textbox',{name:'自动压缩超时（秒）',exact:true});
  await card.getByText('自动（上下文的 10%）',{exact:true}).waitFor();
  await card.getByText('Cursor 原版（内置）',{exact:true}).first().waitFor();
  await card.getByText('提示：点击“打开文件夹”可查看全部提示词文件；文件名就是下拉框选项名，新增文件后会自动扫描。切换文件或修改所选文件后，下一次压缩时生效，无需重启 BYOK。',{exact:true}).waitFor();
  await card.getByRole('button',{name:'打开文件夹',exact:true}).click();
  check(await page.evaluate(() => window.compactionFixture.openedFolders.at(-1)) === 'prompts', 'open folder did not target the scanned prompts folder');
  await edit();
  check(await reserve.inputValue() === '', 'automatic reserve did not open as an empty field');
  await reserve.fill('150000');
  await save();
  await card.getByText('150000',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_reserve_tokens":150000}', 'save changed unrelated settings');
  await edit();
  await timeout.fill('600');
  await save();
  await card.getByText('600',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_timeout_secs":600}', 'unrelated edit rewrote the reserve');
  check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_reserve_tokens) === 150000, 'unrelated edit lost reserve');

  await edit();
  await card.getByRole('button',{name:'压缩提示词文件',exact:true}).click();
  for (const file of ['aider.md', 'opencode.md', 'my-prompt.md']) {
    await page.getByRole('option',{name:file,exact:true}).waitFor();
  }
  await page.getByRole('option',{name:'opencode.md',exact:true}).click();
  await card.getByRole('button',{name:'打开文件夹',exact:true}).click();
  check(await page.evaluate(() => window.compactionFixture.openedFolders.at(-1)) === 'prompts', 'edit folder button did not target the shared prompts folder');
  await page.evaluate(() => window.compactionFixture.promptFiles.push('custom-user-prompt.md'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await card.getByRole('button',{name:'压缩提示词文件',exact:true}).click();
  await page.getByRole('option',{name:'custom-user-prompt.md',exact:true}).waitFor();
  await page.getByRole('option',{name:'opencode.md',exact:true}).click();
  await save();
  await card.getByText('opencode.md',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_prompt_file":"opencode.md"}', 'prompt file save changed unrelated settings');
  check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_timeout_secs) === 600, 'prompt file save lost timeout');
  await edit();
  await card.getByRole('button',{name:'恢复 Cursor 原版',exact:true}).click();
  await save();
  await card.getByText('Cursor 原版（内置）',{exact:true}).first().waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_prompt_file":""}', 'restore did not switch back to the built-in Cursor prompt');

  await edit();
  const count = await page.evaluate(() => window.compactionFixture.patches.length);
  for (const invalid of ['0','1000001','1.5','-100']) {
    await reserve.fill(invalid);
    await save();
    check(await reserve.inputValue() === invalid, 'invalid draft was silently rewritten');
    check(await page.evaluate(() => window.compactionFixture.patches.length) === count, 'invalid reserve reached API');
  }
  await reserve.fill('200000');
  await page.evaluate(() => { window.compactionFixture.failSave = true; });
  await save();
  await page.getByText('Fixture compaction save failed',{exact:false}).waitFor();
  check(await reserve.inputValue() === '200000', 'failed save discarded draft');
  check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_reserve_tokens) === 150000, 'failed save changed stored settings');
  await save();
  await card.getByText('200000',{exact:true}).waitFor();
  await edit();
  await reserve.fill('');
  await reserve.press('Enter');
  await card.getByText('自动（上下文的 10%）',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_reserve_tokens":null}', 'clearing reserve did not send explicit null');
  check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_timeout_secs) === 600, 'reset changed timeout');

  await edit();
  await reserve.fill('42');
  await card.getByRole('button',{name:'取消',exact:true}).click();
  await edit();
  check(await reserve.inputValue() === '', 'cancel did not restore saved automatic mode');
  await card.scrollIntoViewIfNeeded();
  const layout = await card.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { x:rect.x, right:rect.right, inputs:[...element.querySelectorAll('input')].map(input => input.getBoundingClientRect().width), documentHeight:document.documentElement.scrollHeight, documentWidth:document.documentElement.scrollWidth, scrollY };
  });
  check(layout.x >= 0 && layout.right <= 820 && layout.documentWidth <= 820, 'card overflows minimum window width');
  check(layout.inputs.every(width => width >= 180), 'input collapsed under long descriptions');
  check(layout.documentHeight <= 558 && layout.scrollY === 0, 'settings scrolled document instead of virtual viewport');
  check(await page.getByRole('link',{name:'系统设置',exact:true}).isVisible(), 'navigation became unreachable');
  await page.screenshot({path:'output/playwright/pr353-compaction-zh-minimum.png'});

  await page.goto(new URL('/__byok-api__/tests/browser/compaction.html?locale=en-US#/settings', page.url()).href);
  const english = page.getByText('Automatic compaction',{exact:true}).locator('xpath=ancestor::section[1]');
  await english.getByRole('button',{name:'Edit',exact:true}).click();
  const englishReserve = english.getByRole('textbox',{name:'Automatic compaction reserve (tokens)',exact:true});
  check(await englishReserve.getAttribute('placeholder') === 'Automatic (10% of context)', 'English placeholder missing');
  await english.scrollIntoViewIfNeeded();
  await page.screenshot({path:'output/playwright/pr353-compaction-en-minimum.png'});
  await englishReserve.fill('1000000');
  await english.getByRole('button',{name:'Save',exact:true}).click();
  await english.getByText('1000000',{exact:true}).waitFor();
  await page.getByRole('link',{name:'Overview',exact:true}).click();
  await page.getByRole('link',{name:'System settings',exact:true}).click();
  await english.getByText('1000000',{exact:true}).waitFor();
  return {passed:true, scenarios:13, viewport:{width:820,height:558}, layout};
}
