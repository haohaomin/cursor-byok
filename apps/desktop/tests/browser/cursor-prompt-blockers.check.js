// Run from the local synthetic cursor-prompts fixture. No real prompt settings are read or written.
async page => {
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const passed = [];
  for (const lang of ['zh-CN', 'en-US']) {
    const zh = lang === 'zh-CN';
    const prefix = zh ? '公共前缀' : 'Shared prefix';
    const url = new URL('/__byok-api__/tests/browser/cursor-prompts.html', page.url());
    url.searchParams.set('locale', lang);
    url.hash = '/settings';
    await page.goto(url.href);
    await page.setViewportSize({ width: 820, height: 558 });
    const open = () => page.getByRole('button', { name: zh ? '编辑提示词' : 'Edit prompts', exact: true }).click();
    await open();
    const dialog = page.getByRole('dialog', { name: zh ? 'Cursor 模式提示词' : 'Cursor mode prompts', exact: true });
    const editor = dialog.getByRole('textbox', { name: zh ? '模式提示词内容' : 'Mode prompt content', exact: true });
    const save = dialog.getByRole('button', { name: zh ? '保存' : 'Save', exact: true });
    const alert = dialog.getByRole('alert');
    const select = async name => {
      await dialog.getByRole('button', { name: zh ? '提示词文档' : 'Prompt document', exact: true }).click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    const over = '🙂'.repeat(16_384) + 'a'; // 65,537 UTF-8 bytes
    await editor.fill(over);
    await select(prefix);
    await editor.fill('中'.repeat(21_846)); // 65,538 bytes
    await select('ask/prompt.md');
    await editor.fill('valid');
    check(await save.isDisabled(), 'Save must remain blocked by an oversized, non-selected document');
    const text = await alert.innerText();
    check(text.includes(prefix) && text.includes('agent/prompt.md') && !text.includes('ask/prompt.md'),
      'Error did not identify just the two oversized documents: ' + text);
    check(await page.evaluate(() => window.promptFixture.saves.length) === 0, 'Navigation wrote a draft');
    await select(prefix);
    await editor.fill('');
    const remaining = await alert.innerText();
    check(!remaining.includes(prefix) && remaining.includes('agent/prompt.md') && await save.isDisabled(),
      'Repairing one document did not narrow the blocker list');
    await select('agent/prompt.md');
    await editor.fill(over.slice(0, -1)); // exactly 65,536 bytes
    check(await alert.count() === 0 && await save.isEnabled(), 'Exactly at the byte limit must remain valid');
    await save.click();
    await dialog.waitFor({ state: 'hidden' });
    const saved = await page.evaluate(() => ({ n: window.promptFixture.saves.length,
      bytes: new TextEncoder().encode(window.promptFixture.settings.modes.agent).length,
      ask: window.promptFixture.settings.modes.ask, prefix: window.promptFixture.settings.common_prefix }));
    check(saved.n === 1 && saved.bytes === 65_536 && saved.ask === 'valid' && saved.prefix === '',
      'The one explicit save did not keep the repaired contents');
    await open();
    await select('plan/prompt.md'); await editor.fill(over);
    await dialog.getByRole('button', { name: zh ? '取消' : 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    check(await page.evaluate(() => window.promptFixture.saves.length) === 1, 'Cancel wrote oversized text');
    passed.push(lang);
  }
  return { passed: true, locales: passed };
}
