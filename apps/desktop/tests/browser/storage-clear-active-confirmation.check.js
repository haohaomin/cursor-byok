async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/connection-settings.html#/harness/cursor',page.url());
  const dialog=page.getByRole('alertdialog');
  const clear=page.getByRole('button',{name:'清理存储空间',exact:true});
  const scope=dialog.getByRole('button',{name:'清理范围',exact:true});
  const yes=dialog.getByRole('button',{name:'确认清理',exact:true});
  const no=dialog.getByRole('button',{name:'取消',exact:true});
  const details=page.getByRole('alertdialog',{name:'确定要清理详细记录吗？',exact:true});
  const all=page.getByRole('alertdialog',{name:'确定要清理全部统计数据吗？',exact:true});
  const choose=async option=>{await scope.click();await page.getByRole('option',{name:option,exact:true}).click();};
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const state=()=>page.evaluate(()=>{const p=window.storageRouteProbe;return{attempts:p.attempts,settled:p.settled,forbidden:p.forbidden,pending:!!p.release};});
  const back=async()=>{
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');await frames();
    await page.getByRole('link',{name:/^Cursor/}).focus();await page.keyboard.press('Tab');
    return {visible:await dialog.isVisible(),raw:await page.locator('[role="alertdialog"]').count(),trapped:await page.evaluate(()=>!!document.activeElement?.closest('[role="alertdialog"]')),enabledConfirm:await yes.isVisible()&&await yes.isEnabled(),route:new URL(page.url()).hash};
  };
  const forward=async()=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/settings');await frames();};
  const samples=[];
  for(const mode of ['unsaved-all','pending-success','pending-failure']){
    const entry=new URL(root.href);entry.searchParams.set('storageRouteCase',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'系统设置',exact:true}).waitFor({timeout:120000});
    // Every DELETE is intercepted. Even a mistakenly attempted all-scope
    // request is refused and recorded; no real/delegated DELETE exists.
    await page.evaluate(mode=>{
      const prior=window.fetch;
      const p=window.storageRouteProbe={attempts:[],settled:[],forbidden:[],release:null,hold:true};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/settings/storage/statistics'){
          if(method==='GET')return Promise.resolve(Response.json({call_count:7,trace_count:3}));
          if(method!=='DELETE'){p.forbidden.push(method);return Promise.resolve(Response.json({message:'Fixture blocked method'},{status:405}));}
          const body=JSON.parse(String(init.body));
          if(body.scope!=='details') {p.forbidden.push(body.scope);return Promise.resolve(Response.json({message:'Fixture blocks every all-scope request'},{status:400}));}
          p.attempts.push(body.scope);
          const fail=mode==='pending-failure'&&p.attempts.length===1;
          const reply=()=>{p.settled.push(fail?503:200);return fail?Response.json({message:'Fixture inactive clear refused'},{status:503}):Response.json({call_count:7,trace_count:0});};
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(reply());};});}
          return Promise.resolve(reply());
        }
        if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='GET')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks other writes'},{status:400}));}
        return prior(input,init);
      };
    },mode);
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true});
    await clear.click();await details.waitFor();
    if(mode==='unsaved-all'){
      await choose('清理全部统计数据');await all.waitFor();
    }else{
      await yes.click({noWaitAfter:true});await page.waitForFunction(()=>typeof window.storageRouteProbe.release==='function');
    }
    const inactive=await back();
    check(inactive.route==='#/harness/cursor','navigation failed');
    let staleAfterReturn=false, pendingProgress=false;
    if(mode==='pending-success'){
      await forward();
      pendingProgress=await dialog.isVisible()&&await scope.isDisabled()&&await clear.isDisabled()&&await no.isDisabled();
      await page.evaluate(()=>window.storageRouteProbe.release());
      await dialog.waitFor({state:'hidden'});
      await clear.locator('xpath=self::button[not(@disabled)]').waitFor();
    }else{
      if(mode==='pending-failure'){
        await page.evaluate(()=>window.storageRouteProbe.release());
        await page.waitForFunction(()=>window.storageRouteProbe.settled.length===1);await frames();
      }
      await forward();
      staleAfterReturn=await dialog.isVisible();
      // Never confirm the old dialog, even against the synthetic endpoint.
      if(staleAfterReturn){await no.click();await dialog.waitFor({state:'hidden'});}
      await clear.click();await details.waitFor();
      if(mode==='pending-failure'){
        await yes.click();await dialog.waitFor({state:'hidden'});
      }else{
        await no.click();await dialog.waitFor({state:'hidden'});
      }
    }
    const final=await state();
    check(!final.forbidden.length&&final.attempts.length===(mode==='unsaved-all'?0:mode==='pending-success'?1:2),'unexpected request in fixture: '+JSON.stringify(final));
    if(mode==='pending-failure')check(final.settled.join()==='503,200','fresh confirmation did not retry once');
    samples.push({mode,inactive,staleAfterReturn,pendingProgress,final});
  }
  check(samples.every(s=>!s.inactive.visible&&s.inactive.raw===0&&!s.inactive.trapped&&!s.inactive.enabledConfirm&&!s.staleAfterReturn)&&samples.find(s=>s.mode==='pending-success').pendingProgress,
    'Inactive storage confirmation leaked or a stale confirmation reopened: '+JSON.stringify(samples));
  return {passed:true,samples,scope:'Real browser Back/Forward and fully intercepted invented statistics; no real DELETE, no all-scope confirmation, no external writes'};
}
