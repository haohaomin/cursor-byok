// Chromium + the existing model-system-prompt fixture. No model or settings writes.
async page => {
  const url = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url());
  const cdp = await page.context().newCDPSession(page);
  const descriptions = [];
  try {
    for (const [locale, editLabel, toggleLabel, editorLabel] of [
      ['zh-CN', '编辑', '自定义系统提示词', '提示词内容'],
      ['en-US', 'Edit', 'Custom system instructions', 'Instructions'],
    ]) {
      url.searchParams.set('locale', locale);
      await page.goto(url.href);
      await page.getByRole('button', { name: editLabel, exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('switch', { name: toggleLabel, exact: true }).click();
      const input = dialog.getByRole('textbox', { name: editorLabel, exact: true });
      const describe = async (value, invalid) => {
        await input.fill(value);
        await input.focus();
        const state = await input.evaluate(el => {
          const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
          return { invalid: el.getAttribute('aria-invalid'), texts: ids.map(id =>
            el.ownerDocument.getElementById(id)?.textContent?.trim() || '') };
        });
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        const box = nodes.find(node => !node.ignored && node.role.value === 'textbox' && node.name?.value === editorLabel);
        const description = box?.description?.value || '';
        if (state.invalid !== String(invalid) || state.texts.length !== (invalid ? 2 : 1) ||
            !state.texts[0]?.includes(invalid ? '32769 / 32768' : '3 / 32768') ||
            state.texts.some(text => !text || !description.includes(text))) {
          throw new Error(locale + ': textbox missing its byte count or validation description: ' + JSON.stringify({ state, description }));
        }
        if (invalid && state.texts[1] !== (await dialog.getByRole('alert').innerText()).trim()) {
          throw new Error(locale + ': description does not reference the visible error');
        }
        descriptions.push({ locale, invalid });
      };
      await describe('中', false);
      await describe('中'.repeat(10923), true);
      await describe('中', false);
      if (await page.evaluate(() => window.modelPromptFixture.saves.length)) throw new Error('unexpected save');
    }
  } finally { await cdp.detach(); }
  return { passed: true, descriptions };
}
