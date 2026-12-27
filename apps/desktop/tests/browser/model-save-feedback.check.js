async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const entry = new URL('/__byok-api__/tests/browser/model-json-drafts.html#/model-groups', page.url());
  const seed = 'Synthetic JSON fixture model';
  const reason = 'Synthetic model write rejected (503)';
  const reason2 = 'Synthetic model retry rejected (409)';
  const local = '请填写服务器地址或完整请求 URL、API Key 和模型名称';
  const cases = [];
  for (const mode of ['active', 'hidden', 'retry', 'create-validation']) {
    const create = mode === 'create-validation';
    const draft = 'Synthetic feedback ' + mode;
    entry.searchParams.set('modelFeedback', mode);
    await page.goto(entry.href);
    await page.getByRole('link',{name:/^Cursor/}).waitFor();
    await page.evaluate(({draft,create,reason,reason2}) => {
      const prefix = '/__byok-api__/api';
      const original = structuredClone(window.modelJsonDraftFixture.model);
      const prior = window.fetch;
      const p = window.modelFeedback = { writes: [], denied: [], release: null, original, current: structuredClone(original) };
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const deny = why => {
          p.denied.push(why);
          return Promise.resolve(Response.json({message:'Blocked unexpected synthetic operation'},{status:400}));
        };
        if (url.origin !== location.origin) return deny('external');
        if (method === 'GET' && url.pathname === prefix + '/models') return Promise.resolve(Response.json([p.current]));
        if (method === 'GET' && url.pathname === prefix + '/settings/commit') return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        if (method === 'GET') return prior(input,init);
        const expectedPath = create ? prefix + '/models' : prefix + '/models/' + original.model_hash;
        if (method !== (create?'POST':'PUT') || url.pathname !== expectedPath || p.release || p.writes.length >= 2)
          return deny(method+' '+url.pathname);
        const body = JSON.parse(String(init.body));
        const data = create ? body?.models?.[0] : body;
        if (data?.display_name !== draft || (create && body.models.length !== 1)
            || data.api_key !== (create?'synthetic-model-feedback-key':original.api_key))
          return deny('unexpected payload');
        const w = {method, path:url.pathname, name:data.display_name, memo:data.tooltip_data, response:null};
        p.writes.push(w);
        return new Promise(resolve => { p.release = () => {
          p.release = null;
          const status = p.writes.length === 1 ? 503 : 409;
          w.response = status;
          resolve(Response.json({message:status===503 ? reason : reason2},{status}));
        }; });
      };
    },{draft,create,reason,reason2});
    await page.getByRole('link',{name:/^Cursor/}).click();
    await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const open = () => create
      ? page.getByRole('button',{name:'添加模型',exact:true}).click()
      : page.getByText(seed,{exact:true}).locator('xpath=..').getByRole('button',{name:'编辑',exact:true}).click();
    await open();
    const dialog = page.getByRole('dialog',{name:create?'添加模型':'编辑模型',exact:true});
    const name = dialog.getByRole('textbox',{name:'显示名称',exact:true});
    const memo = dialog.getByRole('textbox',{name:'备注',exact:true});
    const save = dialog.getByRole('button',{name:'保存',exact:true});
    const cancel = dialog.getByRole('button',{name:'取消',exact:true});
    const alert = text => dialog.getByRole('alert').filter({hasText:text});
    const toast = text => page.getByRole('status').filter({hasText:text});
    const frames = () => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const state = () => page.evaluate(()=>{const p=window.modelFeedback;return {writes:p.writes,denied:p.denied,unchanged:JSON.stringify(p.original)===JSON.stringify(p.current)}});
    const waitToast = async text => {
      await toast(text).waitFor({state:'visible',timeout:10000});
      await toast(text).waitFor({state:'detached',timeout:10000});
    };
    await name.fill(draft);await memo.fill('Original synthetic draft memo');
    let validation = null;
    if(create){
      await save.click();
      await waitToast(local);
      validation = {reason:await alert(local).isVisible(),writes:(await state()).writes.length,
        draft:await name.inputValue()===draft};
      await dialog.getByPlaceholder('https://api.openai.com',{exact:true}).fill('https://fixture.invalid');
      await dialog.getByPlaceholder('sk-xxxxxx',{exact:true}).fill('synthetic-model-feedback-key');
      await dialog.getByRole('combobox').fill('synthetic-model-feedback-id');
    }
    await save.click();
    await page.waitForFunction(()=>typeof window.modelFeedback.release==='function');
    check(await cancel.isDisabled(),'Busy control not actually exercised');
    const beforeFirst = {localGone:!(await alert(local).isVisible())};
    let away = null;
    if(mode==='hidden'){
      await page.goBack({waitUntil:'commit'});
      await page.waitForURL(u=>u.hash==='#/model-groups');
      await page.waitForTimeout(650);await frames();
      away={dialog:await dialog.isVisible(),alert:await alert(reason).isVisible()};
      check(!away.dialog&&!away.alert,'Hidden route is not actually hidden');
    }
    await page.evaluate(()=>window.modelFeedback.release());
    await page.waitForFunction(()=>window.modelFeedback.writes[0]?.response===503);
    await waitToast(reason);
    if(mode==='hidden'){
      away.afterFailureVisible=await alert(reason).isVisible();
      await page.goForward({waitUntil:'commit'});
      await page.waitForURL(u=>u.hash==='#/harness/cursor');
      await dialog.waitFor();await frames();
    }
    const persisted = {reason:await alert(reason).isVisible(),draft:await name.inputValue()===draft,
      memo:await memo.inputValue()==='Original synthetic draft memo',retry:await save.isEnabled(),cancel:await cancel.isEnabled()};
    let retry=null;
    if(mode==='retry'){
      await memo.fill('Edited synthetic retry memo');
      await save.click();
      await page.waitForFunction(()=>typeof window.modelFeedback.release==='function');
      retry={oldGone:!(await alert(reason).isVisible())};
      await page.evaluate(()=>window.modelFeedback.release());
      await waitToast(reason2);
      Object.assign(retry,{newReason:await alert(reason2).isVisible(),oldAbsent:!(await alert(reason).isVisible()),
        memo:await memo.inputValue()==='Edited synthetic retry memo',enabled:await save.isEnabled()});
    }
    await cancel.click();await dialog.waitFor({state:'hidden'});
    await open();await dialog.waitFor();
    const fresh = {noError:await dialog.getByRole('alert').count()===0,
      original:await name.inputValue()===(create?'':seed)};
    await cancel.click();
    const audit = await state();
    const passed = (!validation || validation.reason&&validation.writes===0&&validation.draft&&beforeFirst.localGone)
      && persisted.reason&&persisted.draft&&persisted.memo&&persisted.retry&&persisted.cancel
      && (!away || !away.afterFailureVisible)
      && (!retry || retry.oldGone&&retry.newReason&&retry.oldAbsent&&retry.memo&&retry.enabled)
      && fresh.noError&&fresh.original&&audit.unchanged&&audit.denied.length===0
      && audit.writes.map(x=>x.response).join(',')===(mode==='retry'?'503,409':'503');
    cases.push({mode,validation,beforeFirst,away,persisted,retry,fresh,audit,passed});
  }
  return {passed:cases.every(x=>x.passed),cases};
}
