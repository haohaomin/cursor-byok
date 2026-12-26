async page => {
  const check = (ok,message) => { if(!ok) throw new Error(message); };
  const root = new URL('/__byok-api__/tests/browser/cursor-prompts.html#/harness/cursor',page.url());
  const dialog = page.getByRole('dialog',{name:'Cursor 模式提示词',exact:true});
  const edit = dialog.getByRole('textbox',{name:'模式提示词内容',exact:true});
  const raw = page.locator('textarea[aria-label="模式提示词内容"]');
  const save = dialog.getByRole('button',{name:'保存',exact:true});
  const cancel = dialog.getByRole('button',{name:'取消',exact:true});
  const open = page.getByRole('button',{name:'编辑提示词',exact:true});
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const state = () => page.evaluate(() => {
    const p = window.promptActiveProbe;
    return {writes:p.writes,settled:p.settled,saved:window.promptFixture.settings,unexpected:p.unexpected};
  });
  const back = async () => {
    await page.goBack({waitUntil:'commit'}); await page.waitForURL(url=>url.hash==='#/harness/cursor'); await frames();
    // Keyboard focus outside must not be dragged back into the inactive portal.
    await page.getByRole('link',{name:/^Cursor/}).focus(); await page.keyboard.press('Tab');
    return {visible:await dialog.isVisible(),rawDom:await raw.count(),focusTrapped:await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),route:new URL(page.url()).hash};
  };
  const forward = async () => {
    await page.goForward({waitUntil:'commit'}); await page.waitForURL(url=>url.hash==='#/settings'); await frames();
  };
  const cases = [];
  for (const mode of ['unsaved','pending-success','pending-failure']) {
    const entry = new URL(root.href); entry.searchParams.set('promptRouteCase',mode);
    await page.goto(entry.href); await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'系统设置',exact:true}).waitFor({timeout:60000});
    await page.evaluate(mode => {
      const prior = window.fetch;
      const fixture = window.promptFixture;
      const p = window.promptActiveProbe = {writes:[],settled:[],unexpected:[],hold:mode!=='unsaved',release:null};
      window.fetch = (input,init) => {
        const url = new URL(input instanceof Request ? input.url : input,location.href);
        if(url.pathname!=='/__byok-api__/api/settings/cursor-prompts') return prior(input,init);
        const method=init?.method??'GET';
        if(method==='GET') return Promise.resolve(Response.json({settings:fixture.settings,defaults:fixture.defaults,max_document_bytes:65536}));
        if(method!=='PUT') {p.unexpected.push(method);throw Error('Only synthetic settings permitted');}
        const body=JSON.parse(String(init.body));
        if(body.modes.agent!==('Synthetic draft '+mode) || body.enabled!==true) {p.unexpected.push(body);throw Error('Unexpected synthetic prompt');}
        const first=p.writes.length===0;
        p.writes.push(body);
        const response=()=>{
          const fail=first&&mode==='pending-failure';
          p.settled.push(fail?503:200);
          if(fail) return Response.json({message:'Fixture inactive prompt save failed'},{status:503});
          fixture.settings=body;
          return Response.json({settings:fixture.settings,defaults:fixture.defaults,max_document_bytes:65536});
        };
        if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(response());};});}
        return Promise.resolve(response());
      };
    },mode);
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true});
    await open.click(); await dialog.waitFor();
    const expected='Synthetic draft '+mode;
    await edit.fill(expected);
    await dialog.getByRole('switch',{name:'启用提示词自定义注入',exact:true}).click();
    if(mode!=='unsaved'){
      await save.click({noWaitAfter:true});
      await page.waitForFunction(() => typeof window.promptActiveProbe.release === 'function');
    }
    const inactive=await back();
    check(inactive.route==='#/harness/cursor','navigation itself failed');
    if(mode!=='unsaved'){
      await page.evaluate(() => window.promptActiveProbe.release());
      await page.waitForFunction(() => window.promptActiveProbe.settled.length === 1);
      await frames();
    }
    await forward();
    if(mode==='pending-success'){
      await dialog.waitFor({state:'hidden'});
      await page.getByText('自定义注入已启用',{exact:true}).waitFor();
      await open.click(); await dialog.waitFor();
      check(await edit.inputValue()===expected,'confirmed save did not survive inactive page');
      await cancel.click();
    }else{
      await dialog.waitFor();
      check(await edit.inputValue()===expected && await dialog.getByRole('switch').getAttribute('aria-checked')==='true','return discarded the pending draft');
      if(mode==='unsaved'){
        await cancel.click();
      }else{
        await save.click(); await dialog.waitFor({state:'hidden'});
        check((await state()).saved.modes.agent===expected,'retry after returning did not save the retained draft');
      }
    }
    const final=await state();
    check(!final.unexpected.length && final.writes.length===(mode==='unsaved'?0:mode==='pending-success'?1:2),'navigation made an unexpected write');
    if(mode==='pending-failure')check(final.settled.join()==='503,200','failed pending save was not retried once');
    cases.push({mode,inactive,final});
  }
  check(cases.every(c=>!c.inactive.visible&&c.inactive.rawDom===0&&!c.inactive.focusTrapped),'Inactive Cursor prompt dialog remained visible/focusable or retained editor DOM: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'real browser Back/Forward and synthetic prompt settings; no real prompts, provider or model'};
}
