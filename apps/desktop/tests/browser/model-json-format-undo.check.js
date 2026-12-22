async page => {
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const base = new URL('/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor', page.url()).href;
  await page.goto(base);
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const original = JSON.stringify({temperature:1}, null, 2);
  const pretty = JSON.stringify({temperature:2}, null, 2);
  const cases = [
    ['blur', ': 1', ':2', true], ['button', ': 1', ':2', true],
    ['canonical no-op', '1', '2', false], ['malformed no-op', ': 1', ':', false],
  ];
  const failures = [];
  let savedAfterUndo;
  for (const [name, from, to, changes] of cases) {
    await page.reload();
    await page.getByText('Prompt fixture', {exact:true}).waitFor();
    await page.evaluate(async () => {
      const { appStore } = await import('/__byok-api__/src/shared/store/appStore.ts');
      const model = window.modelPromptFixture.models[0];
      model[model.type === 'openai' ? 'openai_extra_params' : 'anthropic_extra_params'] = {temperature:1};
      await appStore.refresh();
    });
    await page.getByRole('button', {name:'编辑',exact:true}).click();
    const dialog = page.getByRole('dialog', {name:'编辑模型',exact:true});
    const toggle = dialog.getByRole('switch', {name:/^(OpenAI|Anthropic) 额外参数$/});
    if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click();
    const field = toggle.locator('../..');
    const line = field.locator('.view-lines .view-line').nth(1);
    await line.waitFor();
    const read = () => field.evaluate(async element => {
      const { fieldValue } = await import('/__byok-api__/tests/browser/model-json-undo-inspect.ts');
      return fieldValue(element);
    });
    const focus = async () => { await line.click({position:{x:10,y:6}}); await frame(); };
    const key = async stroke => { await page.keyboard.press(stroke); await frame(); return read(); };
    check(await read() === original, 'Expected the original synthetic model');
    await focus();
    await page.keyboard.press('End');
    for (const _ of from) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.insertText(to);
    await frame();
    const typed = original.replace(from, to);
    check(await read() === typed, 'Keyboard setup: ' + JSON.stringify({name,typed,actual:await read()}));
    if (name === 'blur' || name === 'malformed no-op') {
      await dialog.getByRole('textbox', {name:/^备注/}).focus();
    } else {
      // Keep editor focus: exercise the Format button itself, independently of formatting on blur.
      await field.getByRole('button', {name:'格式化',exact:true}).evaluate(button => button.click());
    }
    await frame();
    const expected = changes ? pretty : typed;
    check(await read() === expected, 'Unexpected formatted text for ' + name);
    await focus();
    const undo1 = await key('ControlOrMeta+z');
    if (changes) {
      const undo2 = await key('ControlOrMeta+z');
      const redo1 = await key('ControlOrMeta+Shift+z');
      const redo2 = await key('ControlOrMeta+Shift+z');
      if (undo1 !== typed || undo2 !== original || redo1 !== typed || redo2 !== expected) failures.push({name,undo1,undo2,redo1,redo2});
    } else if (undo1 !== original) failures.push({name,undo1});
    if (name === 'blur') {
      await key('ControlOrMeta+z');
      await key('ControlOrMeta+z');
      await dialog.getByRole('button', {name:'保存',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      savedAfterUndo = await page.evaluate(() => {
        const saved = window.modelPromptFixture.saves;
        if (saved.length !== 1) throw Error('Expected one explicit settings save');
        return saved[0][saved[0].type === 'openai' ? 'openai_extra_params' : 'anthropic_extra_params'].temperature;
      });
      if (savedAfterUndo !== 1) failures.push({name:'saved after undo',savedAfterUndo});
    } else {
      await dialog.getByRole('button', {name:'取消',exact:true}).click();
      check(await page.evaluate(() => window.modelPromptFixture.saves.length) === 0, 'Unexpected settings write');
    }
  }
  if (failures.length) throw Error('Lost Monaco edit history: ' + JSON.stringify(failures));
  return {passed:true,cases:cases.map(row=>row[0]),savedAfterUndo,writes:1};
}
