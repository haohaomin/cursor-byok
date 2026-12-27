async page => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const entry = new URL('/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor', page.url());
  const cases = [];
  for (const mode of ['ordinary', 'edit-while-saving', 'create-while-saving', 'failed-save-retry']) {
    const create = mode === 'create-while-saving';
    const later = mode !== 'ordinary';
    const fail = mode === 'failed-save-retry';
    entry.searchParams.set('pendingInput', mode);
    await page.goto(entry.href);
    const seedName = 'Synthetic JSON fixture model';
    const seedRow = page.getByText(seedName, { exact: true }).locator('xpath=..');
    await seedRow.waitFor();
    await page.evaluate(() => {
      const original = structuredClone(window.modelJsonDraftFixture.model);
      const prior = window.fetch;
      const p = window.pendingInputProbe = { original, models: [original], attempts: [], denied: [], release: null };
      window.fetch = (input, init) => {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        const m = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const r = '/__byok-api__/api/models';
        const deny = why => {
          p.denied.push(why);
          return Promise.resolve(Response.json({ message: 'Rejected synthetic operation' }, { status: 400 }));
        };
        if (u.origin !== location.origin) return deny('nonfixture origin');
        if (u.pathname === r && m === 'GET') return Promise.resolve(Response.json(p.models));
        if (m === 'GET') return prior(input, init);
        const isCreate = m === 'POST' && u.pathname === r;
        const id = m === 'PUT' && u.pathname.startsWith(r + '/') ? decodeURIComponent(u.pathname.slice(r.length + 1)) : null;
        if (!isCreate && !(id && p.models.some(x => x.model_hash === id))) return deny(m + ' ' + u.pathname);
        if (p.release || p.attempts.length >= 2) return deny('duplicate submission');
        const json = JSON.parse(String(init?.body));
        const data = isCreate ? json?.models?.[0] : json;
        if ((isCreate && json.models.length !== 1) || !data?.display_name?.startsWith('Synthetic pending ')
          || ![original.api_key, 'unused-fictional-pending-key'].includes(data.api_key)) return deny('unrecognized fixture input');
        const attempt = { m, id, name: data.display_name, note: data.tooltip_data, status: null, savedId: null };
        p.attempts.push(attempt);
        return new Promise(resolve => { p.release = status => {
          p.release = null;
          attempt.status = status;
          if (status === 503) {
            resolve(Response.json({ message: 'Controlled synthetic write failure' }, { status })); return;
          }
          const saved = { ...original, ...data, model_hash: 'fixture-receipt-' + p.attempts.length };
          attempt.savedId = saved.model_hash;
          p.models = isCreate ? [...p.models, saved] : p.models.map(x => x.model_hash === id ? saved : x);
          resolve(Response.json(isCreate ? [saved] : saved, { status }));
        }; });
      };
    });
    if (create) await page.getByRole('button', { name: '添加模型', exact: true }).click();
    else await seedRow.getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.getByRole('dialog');
    const name = editor.getByRole('textbox', { name: '显示名称', exact: true });
    const note = editor.getByRole('textbox', { name: '备注', exact: true });
    const save = editor.getByRole('button', { name: '保存', exact: true });
    const sent = 'Synthetic pending ' + mode;
    const memo = 'Synthetic memo';
    if (create) {
      await editor.getByPlaceholder('https://api.openai.com', { exact: true }).fill('https://fixture.invalid');
      await editor.getByPlaceholder('sk-xxxxxx', { exact: true }).fill('unused-fictional-pending-key');
      await editor.getByRole('combobox').fill('pending-fixture-model');
    }
    await name.fill(sent);
    await note.fill(memo);
    await save.click();
    await page.waitForFunction(() => typeof window.pendingInputProbe.release === 'function');
    check(await editor.locator('footer button').last().isDisabled(), 'Fixture did not hold an in-flight save: ' + mode);
    const editable = await name.isEditable() && await note.isEditable();
    if (later && editable) {
      await name.focus(); await name.press('End'); await page.keyboard.type(' later');
      await note.focus(); await note.press('End'); await page.keyboard.type(' later');
      check(await name.inputValue() === sent + ' later' && await note.inputValue() === memo + ' later',
        'Actual keys did not change the held draft: ' + mode);
    }
    const accepted = later && editable;
    const wantedName = sent + (accepted ? ' later' : '');
    const wantedNote = memo + (accepted ? ' later' : '');
    const settle = async status => {
      await page.evaluate(status => window.pendingInputProbe.release(status), status);
      await page.waitForFunction(async () =>
        !(await import('/__byok-api__/src/shared/store/appStore.ts')).appStore.getSnapshot().cursorBusy);
      await frame();
    };
    await settle(fail ? 503 : create ? 201 : 200);
    const observe = () => page.evaluate(() => {
      const p = window.pendingInputProbe;
      return { attempts: p.attempts, denied: p.denied, rows: p.models.map(x => [x.model_hash, x.display_name, x.tooltip_data]) };
    });
    const first = await observe();
    check(first.attempts.length === 1 && first.attempts[0].name === sent && first.attempts[0].note === memo
      && first.attempts[0].m === (create ? 'POST' : 'PUT') && first.denied.length === 0, 'Unexpected first receipt: ' + mode);
    const visible = await editor.isVisible();
    const retained = visible && await name.inputValue() === wantedName && await note.inputValue() === wantedNote;
    let correct = fail ? retained : accepted ? retained : !visible;
    if (!fail) check(first.rows.some(r => r[0] === first.attempts[0].savedId && r[1] === sent && r[2] === memo), 'Receipt not applied');
    if (fail) check(first.rows.length === 1 && first.rows[0][1] === seedName, 'A failed write changed the fixture');
    if ((accepted || fail) && retained) {
      check(await save.isEnabled(), 'Explicit retry unavailable');
      await save.click();
      await page.waitForFunction(() => typeof window.pendingInputProbe.release === 'function' || window.pendingInputProbe.denied.length);
      const second = await observe();
      check(second.denied.length === 0 && second.attempts.length === 2, 'Unexpected duplicate create or old ID on retry: ' + mode);
      const expectedId = fail ? first.attempts[0].id : first.attempts[0].savedId;
      correct &&= second.attempts[1].m === 'PUT' && second.attempts[1].id === expectedId
        && second.attempts[1].name === wantedName && second.attempts[1].note === wantedNote;
      await settle(200);
      correct &&= !await editor.isVisible();
    }
    const final = await observe();
    const writeCount = (accepted || fail) && retained ? 2 : 1;
    const expectedRows = create ? 2 : 1;
    correct &&= !final.denied.length && final.rows.length === expectedRows && final.attempts.length === writeCount
      && final.rows.some(r => r[1] === wantedName && r[2] === wantedNote);
    // Verify the settled value through the same UI rather than relying solely on the memory transport.
    const saved = final.rows.find(r => r[0] === final.attempts.at(-1).savedId);
    let reopened = null;
    if (!await editor.isVisible() && saved) {
      await page.getByText(saved[1], { exact: true }).locator('xpath=..').getByRole('button', { name: '编辑', exact: true }).click();
      reopened = [await name.inputValue(), await note.inputValue()];
      correct &&= reopened[0] === wantedName && reopened[1] === wantedNote;
    } else correct = false;
    cases.push({ mode, accepted, visibleAfterReceipt: visible, retained, attempts: final.attempts, reopened, passed: correct });
  }
  return { passed: cases.every(c => c.passed), cases };
}
