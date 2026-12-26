async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const entry = new URL('/__byok-api__/tests/browser/model-json-drafts.html?explore-activation-read=1#/harness/cursor', page.url());
  await page.goto(entry.href); await page.setViewportSize({width: 980,height:720});
  await page.getByText('Synthetic JSON fixture model',{exact:true}).waitFor({timeout:60000});
  await page.evaluate(() => {
    const original = window.fetch;
    const f = window.exploreActivation = { value:false, reads:[], writes:[], holdPut:false, holdRead:false, failRead:false, releasePut:null, releaseRead:null, unexpected:[] };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname !== '/__byok-api__/api/settings/cheaper-explore') return original(input,init);
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        const value = f.value;
        if (f.failRead) { f.failRead = false; f.reads.push({error:true}); return Promise.resolve(Response.json({message:'Fixture Explore refresh failed'},{status:503})); }
        f.reads.push({value});
        if (f.holdRead) {
          f.holdRead = false;
          return new Promise(resolve => { f.releaseRead = () => { f.releaseRead = null; resolve(Response.json(value)); }; });
        }
        return Promise.resolve(Response.json(value));
      }
      if (method !== 'PUT') { f.unexpected.push(method); throw Error('Unexpected fixture method'); }
      const value = JSON.parse(String(init.body));
      if (typeof value !== 'boolean') { f.unexpected.push(value); throw Error('Expected a synthetic boolean'); }
      f.writes.push(value);
      const response = () => { f.value = value; return Response.json(value); };
      if (f.holdPut) {
        f.holdPut = false;
        return new Promise(resolve => { f.releasePut = () => { f.releasePut = null; resolve(response()); }; });
      }
      return Promise.resolve(response());
    };
  });
  const card = page.getByText('搜索子代理',{exact:true}).locator('xpath=ancestor::section[1]');
  const toggle = card.getByRole('switch',{name:'为 Explore 自动选择单价更低的模型',exact:true});
  const retry = card.getByRole('button',{name:'重试',exact:true});
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const away = async () => {
    await page.getByRole('link',{name:/^Cursor/}).click({noWaitAfter:true}); await page.waitForURL(u=>u.hash === '#/harness/cursor'); await frames();
  };
  const back = async () => {
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true}); await page.waitForURL(u=>u.hash === '#/settings'); await frames();
  };
  const ready = async value => toggle.locator('xpath=self::button[not(@disabled) and @aria-checked="'+value+'"]').waitFor();
  const state = () => page.evaluate(() => {
    const {value,reads,writes,unexpected,releasePut,releaseRead} = window.exploreActivation;
    return {value,reads,writes,unexpected,putPending:!!releasePut,readPending:!!releaseRead};
  });
  await back(); await ready(false);
  await away(); await page.evaluate(() => { window.exploreActivation.value = true; }); await back();
  await page.waitForFunction(() => window.exploreActivation.reads.length === 2, null, {timeout:4000}).catch(() => {});
  const refreshed = await state();
  check(refreshed.reads.length === 2 && refreshed.reads[1].value && await toggle.getAttribute('aria-checked') === 'true' && refreshed.writes.length === 0,
    'ready Explore preference remains stale after revisiting Settings: '+JSON.stringify(refreshed));
  await ready(true);

  await page.evaluate(() => { window.exploreActivation.holdPut = true; });
  await toggle.click(); await page.waitForFunction(() => window.exploreActivation.releasePut);
  await away(); await back();
  check(await toggle.isDisabled() && (await state()).reads.length === 2 && (await state()).writes.length === 1, 'reactivating during save must not start a competing read');
  await page.evaluate(() => window.exploreActivation.releasePut()); await ready(false);

  await away(); await page.evaluate(() => { window.exploreActivation.value = true; window.exploreActivation.failRead = true; }); await back();
  await card.getByRole('alert').filter({hasText:'Fixture Explore refresh failed'}).waitFor();
  check(await toggle.count() === 0 && (await state()).reads.length === 3, 'failed refresh displayed a previous value as current');
  await retry.click(); await ready(true);
  check((await state()).reads.length === 4 && (await state()).writes.length === 1, 'retry changed a setting or read more than once');

  await away(); await page.evaluate(() => { window.exploreActivation.holdRead = true; }); await back();
  await page.waitForFunction(() => window.exploreActivation.releaseRead);
  await away(); await page.evaluate(() => { window.exploreActivation.value = false; }); await back(); await ready(false);
  await page.evaluate(() => window.exploreActivation.releaseRead()); await frames();
  const final = await state();
  check(final.reads.length === 6 && final.writes.join() === 'false' && !final.unexpected.length && !final.value && await toggle.getAttribute('aria-checked') === 'false',
    'stale background reactivation read overrode a later confirmed value: '+JSON.stringify(final));
  return {passed:true,scenarios:['ready reactivation confirms external change','reactivating during save avoids competing GET','failed refresh hides old value; retry reads once','late inactive reactivation read cannot overwrite fresh state'],refreshed,final,scope:'real Settings UI with synthetic booleans only; no Explore task, provider, model or real setting was accessed'};
}
