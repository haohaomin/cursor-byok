async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const root = new URL('/__byok-api__/tests/browser/commit-stale-write.html#/harness/cursor', page.url());
  const card = page.getByText('Commit 提交代码模型设置', { exact: true }).locator('xpath=ancestor::section[1]');
  const choose = async (label, value, lang) => {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('option', { name: value, exact: true }).click();
    await page.waitForFunction(lang => document.documentElement.lang === lang, lang);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const state = () => page.evaluate(() => {
    const f = window.commitLocaleProbe;
    return { reads: f.reads, requested: f.requested, applied: f.applied, failed: f.failed, pending: !!f.release, commit: window.commitStaleFixture.commit, unexpected: f.unexpected };
  });
  const cases = [];
  for (const mode of ['automatic', 'explicit-reset', 'failed-auto-reset']) {
    const url = new URL(root.href);
    url.searchParams.set('probe', mode);
    await page.goto(url.href); await page.setViewportSize({ width: 980, height: 720 });
    await page.getByText('Fixture model before rename', { exact: true }).waitFor({timeout:60000});
    await page.evaluate(mode => {
      const f = window.commitStaleFixture;
      f.commit = { ...f.commit, prompt:'', prompt_locale:'zh-CN' };
      const original = window.fetch;
      const p = window.commitLocaleProbe = { reads:[], requested:[], applied:[], failed:[], release:null, hold:true, unexpected:[] };
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method || 'GET';
        if (url.pathname !== '/__byok-api__/api/settings/commit') return original(input, init);
        const lang = new Headers(init?.headers).get('accept-language');
        if (method === 'GET') {
          p.reads.push(lang);
          return original(input, init);
        }
        if (method !== 'PATCH') { p.unexpected.push(method); throw new Error('Synthetic Commit permits only GET/PATCH'); }
        const body = JSON.parse(String(init?.body));
        if (Object.keys(body).some(key => key !== 'prompt' && key !== 'prompt_locale') || body.prompt_locale !== lang || (Object.hasOwn(body,'prompt') && body.prompt !== '')) {
          p.unexpected.push(body); throw new Error('Unexpected fixture write');
        }
        p.requested.push(body);
        if (p.hold && !Object.hasOwn(body, 'prompt') && body.prompt_locale === 'en-US') {
          p.hold = false;
          await new Promise(resolve => { p.release = resolve; });
          p.release = null;
          if (mode === "failed-auto-reset") {
            p.failed.push(body);
            return Response.json({ message:"Fixture locale sync failed" }, {status:503});
          }
        }
        const response = await original(input,init);
        p.applied.push(body);
        return response;
      };
    }, mode);
    await page.getByRole('link', { name:'系统设置', exact:true }).click();
    await card.getByText('Fixture model before rename（fixture-model）', { exact:true }).waitFor({timeout:60000});
    await choose('界面语言','English','en-US');
    await page.waitForFunction(() => typeof window.commitLocaleProbe.release === 'function');
    await choose('Display language','简体中文','zh-CN');
    if (mode !== 'automatic') {
      await card.getByRole('button', { name:'提示词设置', exact:true }).click();
      const dialog = page.getByRole('dialog', { name:'提示词设置', exact:true });
      await dialog.getByRole('button', { name:'恢复默认', exact:true }).click();
      await dialog.getByRole('button', { name:'保存', exact:true }).click();
    }
    // In the old implementation this read/save can overtake the held English
    // locale-only write, making the final persisted language English.
    // Allow it to reach the fixture if present without requiring it in a serialized implementation.
    await page.waitForFunction(mode => {
      const p = window.commitLocaleProbe;
      return mode === 'automatic' ? p.reads.filter(x => x === 'zh-CN').length >= 2
        : p.requested.some(x => Object.hasOwn(x,'prompt'));
    }, mode, {timeout:3000}).catch(() => {});
    const before = await state();
    await page.evaluate(() => window.commitLocaleProbe.release());
    await page.waitForFunction(() => [...window.commitLocaleProbe.applied, ...window.commitLocaleProbe.failed].some(x => x.prompt_locale === 'en-US'));
    // The correct implementation reconciles the most recent displayed language after waiting.
    let finalCorrect = true;
    try {
      await page.waitForFunction(() => {
        const p = window.commitLocaleProbe;
        return p.applied.some(x => x.prompt_locale === 'zh-CN') && window.commitStaleFixture.commit.prompt_locale === 'zh-CN';
      }, null, {timeout:10000});
    } catch { finalCorrect = false; }
    const after = await state();
    check(finalCorrect, mode+' left the built-in prompt in the previous language: '+JSON.stringify({before,after}));
    check(after.commit.prompt === '' && after.commit.model_id === 'fixture-model-before-rename' && !after.unexpected.length, mode+' changed unrelated prompt/model');
    if (mode === 'failed-auto-reset') {
      check(after.failed.length === 1 && after.failed[0].prompt_locale === 'en-US' && after.applied.length === 1 && after.applied[0].prompt_locale === 'zh-CN', 'failed automatic sync stranded the subsequent explicit save');
    } else {
      check(after.applied.length === 2 && after.applied[0].prompt_locale === 'en-US' && after.applied[1].prompt_locale === 'zh-CN', mode+' locale writes did not settle in order');
    }
    check(mode === 'automatic' || Object.hasOwn(after.applied.at(-1),'prompt'), 'explicit reset was silently dropped');
    if (mode !== 'automatic') await page.getByRole('dialog',{name:'提示词设置',exact:true}).waitFor({state:'hidden'});
    cases.push({mode,before,after});
  }
  return {passed:true,cases,scope:'real settings UI; fake Commit model/preferences only, no generation or credential use'};
}
