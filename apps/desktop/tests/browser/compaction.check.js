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
  const output = card.getByRole('textbox',{name:'自动压缩摘要输出上限（token）',exact:true});
  await card.getByText('自动（上下文的 10%）',{exact:true}).waitFor();
  await edit();
  check(await reserve.inputValue() === '', 'automatic reserve did not open as an empty field');
  const beforeNumbers = await page.evaluate(() => window.compactionFixture.patches.length);
  for (const [field, values] of [[timeout, ['30.5','-300','3e2','29','3601']], [output, ['-2048','1024.5','2e3','1023','65537']]]) {
    const initial = await field.inputValue();
    for (const value of values) {
      await field.fill(value);
      check(await field.inputValue() === value, `compaction field rewrote ${value} before saving`);
      await save();
      check(await field.inputValue() === value, `invalid ${value} closed the editor`);
      check(await page.evaluate(() => window.compactionFixture.patches.length) === beforeNumbers, `invalid ${value} reached API`);
    }
    await field.fill(initial);
  }
  for (const [seconds, tokens] of [['30','1024'],['3600','65536']]) {
    await timeout.fill(seconds);
    await output.fill(tokens);
    await save();
    await card.getByText(seconds,{exact:true}).waitFor();
    check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_timeout_secs) === Number(seconds), 'valid timeout boundary not saved');
    check(await page.evaluate(() => window.compactionFixture.settings.auto_compaction_output_tokens) === Number(tokens), 'valid output boundary not saved');
    await edit();
  }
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

  const file = card.getByRole('button',{name:'压缩提示词文件',exact:true});
  const choose = async name => {
    await file.click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  await edit();
  await card.getByText('~/.cursor-byok-v3/prompts', {exact:true}).waitFor();
  const openFolder = card.getByRole("button",{name:"打开文件夹",exact:true});
  check(await openFolder.count() === 0, 'browser offered native folder action');
  await page.evaluate(() => {
    window.isTauri = true;
    window.compactionFixture.failOpen = true;
    window.dispatchEvent(new Event("focus"));
  });
  await openFolder.click();
  await page.getByText("Fixture open folder failed", {exact:false}).first().waitFor();
  await page.evaluate(() => {window.compactionFixture.failOpen = false;});
  await openFolder.click();
  await page.waitForFunction(() => window.compactionFixture.openRequests.length === 2);
  check(await page.evaluate(() => window.compactionFixture.openRequests.every(r => r.method === "POST" && !r.hasBody)), 'folder action accepts a path');
  await page.evaluate(() => {window.isTauri = false;});
  await choose('tasks.md');
  await save();
  await card.getByText('tasks.md',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_prompt_file":"tasks.md"}', 'prompt selection changed unrelated settings');
  await edit();
  await page.evaluate(() => {
    window.compactionFixture.files.push("自定义.md");
    window.dispatchEvent(new Event("focus"));
  });
  await choose("自定义.md");
  await page.evaluate(() => {window.compactionFixture.failSave = true;});
  await save();
  await page.getByText('Fixture compaction save failed',{exact:false}).first().waitFor();
  check((await file.textContent()).includes("自定义.md"), 'failed save lost file');
  await card.getByRole('button',{name:'取消',exact:true}).click();
  await edit();
  check((await file.textContent()).includes("tasks.md"), 'cancel lost saved file');
  await page.evaluate(() => {
    window.compactionFixture.files = [];
    window.dispatchEvent(new Event("focus"));
  });
  await card.getByRole("status").waitFor();
  await page.evaluate(() => {
    window.compactionFixture.failList = true;
    window.dispatchEvent(new Event("focus"));
  });
  await card.getByRole('alert').waitFor();
  check((await file.textContent()).includes("tasks.md"), 'list failure lost file');
  await card.getByRole('button',{name:'恢复内置提示词',exact:true}).click();
  await save();
  await card.getByText('内置默认提示词',{exact:true}).waitFor();
  check(await page.evaluate(() => JSON.stringify(window.compactionFixture.patches.at(-1))) === '{"auto_compaction_prompt_file":""}', 'reset failed to save empty name');
  await page.evaluate(() => {window.compactionFixture.failList = false;});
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
  return {passed:true, scenarios:19, viewport:{width:820,height:558}, layout};
}
