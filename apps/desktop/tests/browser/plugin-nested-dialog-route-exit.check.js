async (page,{requireResumedFocus=false}={}) => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const kind of ['manager','models','result','pending-result']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&ordinaryCase='+kind+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(kind=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      for(let i=4;i<=12;i++)fixture.add(String(i));
      fixture.plugin.providers=[{
        id:'synthetic-provider',pluginId:fixture.plugin.id,displayName:'Synthetic provider',description:null,providerType:'openai',resourceType:'account',hasModels:true,configured:true,
        models:['Alpha','Beta'].map(name=>({id:'synthetic-'+name,modelId:'model-'+name,pluginId:fixture.plugin.id,pluginName:fixture.plugin.name,providerId:'synthetic-provider',displayName:'Synthetic '+name,description:null,icon:'',providerType:'openai',maxOutputTokens:null,images:false,enabled:false})),
      }];
      fixture.plugin.resources[0].actions=[{id:'inspect',displayName:'Synthetic inspect',description:null,target:'resource',destructive:false,automation:null}];
      const probe=window.ordinaryRouteAudit={reads:0,writes:[],backgroundWrites:0,release:null};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='POST'&&path.endsWith('/resources/account/a/actions/inspect')){
          probe.reads++;
          const result=()=>Response.json({title:'Synthetic read result',description:'Synthetic read-only resource contents',cards:[]});
          if(kind==='pending-result')return new Promise(resolve=>{probe.release=()=>resolve(result());});
          return Promise.resolve(result());
        }
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          probe.backgroundWrites++;
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
        }
        if(method!=='GET'){
          probe.writes.push([method,path]);
          return Promise.resolve(Response.json({message:'Synthetic ordinary dialog fixture forbids writes'},{status:403}));
        }
        return original(input,init);
      };
      location.hash='/plugins';
    },kind);
    const managerButton=page.getByRole('button',{name:'账号管理',exact:true});
    await managerButton.waitFor();
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    await managerButton.click();
    const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
    await manager.waitFor();
    const search=manager.getByRole('textbox',{name:'搜索资源',exact:true});
    const models=page.getByRole('dialog',{name:'Synthetic provider 模型管理',exact:true});
    const alpha=models.getByRole('switch',{name:'启用 Synthetic Alpha',exact:true});
    const result=page.getByRole('dialog',{name:'Synthetic read result',exact:true});
    if(kind==='manager'||kind==='models'){
      await search.fill('Account 12');
      await manager.getByText('Account 12',{exact:true}).waitFor();
      if(kind==='models'){
        await manager.getByRole('button',{name:'模型管理',exact:true}).click();
        await models.waitFor();
        check(await alpha.getAttribute('aria-checked')==='false','Synthetic model draft initial state');
        await alpha.click();
        check(await alpha.getAttribute('aria-checked')==='true','Synthetic draft did not change');
      }
    }else{
      await manager.getByText('Account a',{exact:true}).locator('../..').getByRole('button',{name:'Synthetic inspect',exact:true}).click();
      if(kind==='pending-result')await page.waitForFunction(()=>typeof window.ordinaryRouteAudit.release==='function');
      else await result.getByText('Synthetic read-only resource contents',{exact:true}).waitFor();
    }
    const state=()=>page.evaluate(()=>{
      const dialogs=[...document.querySelectorAll('[role=dialog],[role=alertdialog]')];
      const visible=dialogs.filter(el=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none');
      return {hash:location.hash,visible:visible.map(el=>el.querySelector('header')?.textContent),focused:document.activeElement?.closest('[role=dialog],[role=alertdialog]')?.querySelector('header')?.textContent??null,
        maskHit:dialogs.some(el=>el.parentElement?.contains(document.elementFromPoint(20,innerHeight/2))),
        reads:window.ordinaryRouteAudit.reads,writes:window.ordinaryRouteAudit.writes};
    });
    await frames();const before=await state();
    await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await frames();
    const away=await state();
    await page.waitForTimeout(400);
    const settledAway=await state();
    await page.keyboard.press('Tab');await frames();
    const tabAway=await state();
    if(kind==='pending-result'){
      await page.evaluate(()=>window.ordinaryRouteAudit.release());
      await frames();await page.waitForTimeout(200);
    }
    await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');await frames();
    let resumedFocus=null;
    if(kind==='manager'){
      await manager.waitFor();check(await search.inputValue()==='Account 12','Manager search draft lost after leaving route');
      await manager.getByText('Account 12',{exact:true}).waitFor();
    }else if(kind==='models'){
      await models.waitFor();check(await alpha.getAttribute('aria-checked')==='true','Unsaved model toggle lost after leaving route');
      await frames();resumedFocus=await models.evaluate(el=>el.contains(document.activeElement));
      if(requireResumedFocus)check(resumedFocus,'Resumed model modal did not regain focus');
      await models.getByRole('button',{name:'取消',exact:true}).click();await models.waitFor({state:'hidden'});
      check(await search.inputValue()==='Account 12','Parent search draft lost when model dialog suspended');
    }else{
      await result.getByText('Synthetic read-only resource contents',{exact:true}).waitFor();
      await frames();resumedFocus=await result.evaluate(el=>el.contains(document.activeElement));
      if(requireResumedFocus)check(resumedFocus,'Resumed resource result did not regain focus');
      check(await page.evaluate(()=>window.ordinaryRouteAudit.reads)===1,'Re-entry repeated an existing synthetic resource read');
    }
    const returned=await state();
    results.push({kind,before,away,settledAway,tabAway,returned,resumedFocus});
  }
  console.log('ORDINARY PLUGIN ROUTE',JSON.stringify(results));
  // React Activity can take another frame to hide the existing outer manager
  // (the manager-only control measures that unrelated transition too). The
  // nested portal itself must disappear after the route change, and no mask,
  // dialog or keyboard trap may remain once the route has settled.
  const outer='Account refresh fixture 账号管理';
  const invalid=results.filter(r=>r.away.visible.some(title=>title!==outer)||
    (r.away.focused!==null&&r.away.focused!==outer)||r.settledAway.visible.length||
    r.settledAway.maskHit||r.tabAway.focused||r.returned.writes.length);
  check(invalid.length===0,'Ordinary plugin dialog blocks inactive route: '+JSON.stringify(invalid));
  return {passed:true,cases:results.length,results,realAccounts:0};
}
