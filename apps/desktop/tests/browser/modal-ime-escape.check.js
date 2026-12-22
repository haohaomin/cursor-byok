// Use the real editor + Chromium's input-method protocol. No OS IME or provider is used.
async page => {
  const check = (v, message) => { if (!v) throw new Error(message); };
  const url = new URL('/__byok-api__/tests/browser/cursor-prompts.html#/settings', page.url());
  await page.goto(url.href);
  const open = page.getByRole('button', { name: '编辑提示词', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Cursor 模式提示词', exact: true });
  const editor = dialog.getByRole('textbox', { name: '模式提示词内容', exact: true });
  const selectPlan = async () => {
    await dialog.getByRole('button', { name: '提示词文档', exact: true }).click();
    await page.getByRole('option', { name: 'plan/prompt.md', exact: true }).click();
  };
  await selectPlan();
  await editor.fill('人工修改过的草稿');
  await editor.focus();
  await page.evaluate(() => {
    window.composingEscapes = [];
    window.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') window.composingEscapes.push({
        isComposing: ev.isComposing, keyCode: ev.keyCode, trusted: ev.isTrusted,
      });
    }, true);
  });
  const ime = await page.context().newCDPSession(page);
  try {
    await ime.send('Input.imeSetComposition', { text: '草', selectionStart: 1, selectionEnd: 1 });
    await page.keyboard.press('Escape');
    const first = await page.evaluate(() => window.composingEscapes[0]);
    check(first?.trusted && first.isComposing, 'The browser did not deliver a trusted composing Escape: ' + JSON.stringify(first));
    if (!await dialog.isVisible()) {
      await open.click();
      await selectPlan();
      const retained = (await editor.inputValue()).includes('人工修改过的草稿');
      throw new Error('Composing Escape closed the editor; original draft present after reopening: ' + retained);
    }
    check((await editor.inputValue()).includes('人工修改过的草稿'), 'Composition cancellation lost previously typed text');
    // End the browser composition explicitly if the test driver did not already do so.
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    // Some IME processing keydowns carry legacy 229 without isComposing.
    await ime.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await ime.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    const processing = await page.evaluate(() => window.composingEscapes.at(-1));
    check(!processing.isComposing && processing.keyCode === 229 && processing.trusted && await dialog.isVisible(), 'An IME processing key closed the editor');
    await page.keyboard.press('Escape');
    const last = await page.evaluate(() => window.composingEscapes.at(-1));
    check(last.trusted && !last.isComposing, 'Expected a normal Escape after composition');
    await dialog.waitFor({ state: 'hidden' });
    check(await page.evaluate(() => window.promptFixture.saves.length) === 0, 'Escape unexpectedly saved settings');
    // Address the same document by identity, even if a host resets the selector on navigation.
    await open.click();
    await selectPlan();
    check(!(await editor.inputValue()).includes('人工修改过的草稿'), 'Normal Escape did not cancel the draft');
    await editor.fill('Synthetic saved plan');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: '数据概览', exact: true }).click();
    await page.getByRole('link', { name: '系统设置', exact: true }).click();
    await open.click();
    await selectPlan();
    check(await editor.inputValue() === 'Synthetic saved plan', 'Reopening the same plan lost its saved content');
    check(await page.evaluate(() => window.promptFixture.saves.length) === 1, 'Only the explicitly requested synthetic save may write');
    return { passed: true, composing: first, processing, afterComposition: last, escapeWrites: 0, explicitSaves: 1 };
  } finally { await ime.detach(); }
}
