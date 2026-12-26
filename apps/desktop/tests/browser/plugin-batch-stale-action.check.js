async page => {
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const check=(value,message)=>{if(!value)throw new Error(message)};
  const results=[];
  for(const mode of ['ordinary','flag-before-start','removed-before-start','card-before-start','resource-before-start','membership-before-start','flag-during-run','removed-during-run','flag-after-final-sent','transient-before-start','transient-during-run','refresh-before-start','refresh-during-run','failed-before-start','failed-during-run']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&batchStale='+mode+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'更多',exact:true}).waitFor();
    await page.evaluate(async mode=>{
      const resource=window.managerFixture.plugin.resources[0];
      resource.canRefresh=false;
      resource.actions=[{id:'synthetic-report',displayName:'Synthetic report',description:null,target:'resource',destructive:false,automation:null}];
      const audit=window.batchStaleAudit={calls:[],blocked:[],release:null};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='GET'&&path.endsWith('/api/plugins')&&audit.failRead){
          audit.failRead=false;
          return Promise.resolve(Response.json({message:'Synthetic directory failure'},{status:503}));
        }
        const action=method==='POST'&&path.match(/\/api\/plugins\/fixture.manager\/resources\/account\/([^/]+)\/actions\/synthetic-report$/);
        if(action){
          audit.calls.push({id:action[1],body:JSON.parse(init.body||'{}'),destructive:resource.actions[0]?.destructive??null});
          const response=()=>Response.json({title:'Synthetic intercepted result',description:null,cards:[]});
          if((mode.endsWith('during-run')&&audit.calls.length===1)||(mode==='flag-after-final-sent'&&audit.calls.length===3)) return new Promise(resolve=>{audit.release=()=>resolve(response())});
          // No operation ever runs: even stale "destructive" requests only
          // receive an invented JSON result and are logged here.
          return Promise.resolve(response());
        }
        if(method!=='GET'){
          audit.blocked.push([method,path]);return Promise.resolve(Response.json({message:'Synthetic fixture blocked unexpected write'},{status:403}));
        }
        return original(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
    },mode);
    await page.getByRole('button',{name:'更多',exact:true}).click();
    await page.getByRole('menuitem',{name:'批量 Synthetic report',exact:true}).click();
    const batch=page.getByRole('dialog',{name:'批量 Synthetic report',exact:true});
    await batch.waitFor();
    const before=await page.evaluate(()=>window.batchStaleAudit.calls);
    check(before.length===0,'Opening the unsubmitted batch invoked synthetic requests');
    const retire=async kind=>{
      await page.evaluate(async kind=>{
        const fixture=window.managerFixture,resource=fixture.plugin.resources[0];
        if(kind==="resource")fixture.plugin.resources=[];
        else if(kind==="membership"){resource.resources=resource.resources.filter(item=>item.id!=="b");fixture.add("d");}
        else if(kind==="removed")resource.actions=[];
        else if(kind==="card")resource.actions[0].target="card";
        else resource.actions[0].destructive=true;
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
        await appStore.refreshPlugins();
        // Verify the changed descriptor is actually published to the real store.
        const latest=appStore.getSnapshot().plugins.find(item=>item.id==='fixture.manager').resources[0];
        if(kind==='resource'?Boolean(latest):kind==='membership'?latest?.resources.map(item=>item.id).join(',')!=='a,c,d':
          kind==='removed'?latest?.actions.length!==0:kind==='card'?latest?.actions[0]?.target!=='card':latest?.actions[0]?.destructive!==true)throw new Error('Synthetic changed descriptor not published');
      },kind);
      await frames();
    };
    const refreshWhileAway=async()=>{
      await page.evaluate(()=>{location.hash='/calls';});
      await page.getByRole('heading',{name:'调用',exact:true}).waitFor();
      await batch.waitFor({state:'hidden'});
      await page.waitForTimeout(400);
      if(mode.startsWith('transient'))await retire('flag');
      else await page.evaluate(async fail=>{
        window.batchStaleAudit.failRead=fail;
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
        await appStore.refreshPlugins();
        if(appStore.getSnapshot().pluginListRead.status!==(fail?'unavailable':'ready'))throw new Error('Directory control did not publish');
      },mode.startsWith('failed'));
      await page.evaluate(async()=>{
        window.managerFixture.plugin.resources[0].actions[0].destructive=false;
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
        await appStore.refreshPlugins();
      });
      await page.evaluate(()=>{location.hash='/plugins';});
      await batch.waitFor();await frames();
    };
    const refreshAway=/^(transient|refresh|failed)-/.test(mode);
    if(refreshAway&&mode.endsWith('before-start'))await refreshWhileAway();
    else if(mode.endsWith('before-start'))await retire(mode.split('-')[0]);
    const start=batch.getByRole('button',{name:'开始执行',exact:true});
    const wasEnabled=await start.count()&&await start.isEnabled();
    if(wasEnabled)await start.click();
    if(mode.endsWith('during-run')||mode==='flag-after-final-sent'){
      await page.waitForFunction(()=>typeof window.batchStaleAudit.release==='function');
      if(refreshAway)await refreshWhileAway();
      else await retire(mode.split('-')[0]);
      await page.evaluate(()=>window.batchStaleAudit.release());
    }
    if(wasEnabled)await batch.getByRole('button',{name:'完成',exact:true}).waitFor();
    await frames();
    const audit=await page.evaluate(()=>({calls:window.batchStaleAudit.calls,blocked:window.batchStaleAudit.blocked}));
    const unavailable=await batch.getByRole('alert').filter({hasText:'来源不可用'}).count()>0;
    const text=await batch.innerText();
    let remainsDisabled=null;
    if(mode==='flag-before-start'){
      await page.evaluate(async()=>{
        const resource=window.managerFixture.plugin.resources[0];
        resource.actions[0].destructive=false;
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      });
      await frames();
      remainsDisabled=await start.count()===1&&await start.isDisabled();
    }
    results.push({mode,wasEnabled,unavailable,remainsDisabled,text,audit});
    console.log('SYNTHETIC BATCH STALE',JSON.stringify(results.at(-1)));
    if(await batch.getByRole('button',{name:'完成',exact:true}).isVisible())await batch.getByRole('button',{name:'完成',exact:true}).click();
    else await batch.getByRole('button',{name:'取消',exact:true}).click();
    await batch.waitFor({state:'hidden'});
  }
  const wrong=results.filter(r=>r.audit.blocked.length||
    (r.mode==='ordinary'||r.mode.startsWith('refresh-')||r.mode==='flag-after-final-sent'?r.audit.calls.map(x=>x.id).join(',')!=='a,b,c'||r.unavailable:
      r.mode==='membership-before-start'?r.audit.calls.map(x=>x.id).join(',')!=='a,c'||r.unavailable||!r.text.includes('失败 1'):
      !r.unavailable||r.audit.calls.length!==(r.mode.endsWith('during-run')?1:0)||
      (r.mode.endsWith('before-start')&&Boolean(r.wasEnabled))||(r.mode==='flag-before-start'&&!r.remainsDisabled)||
      !r.text.includes(r.mode.endsWith('during-run')?'已完成 1':'已完成 0'))||
    r.audit.calls.some(x=>x.destructive!==false));
  check(!wrong.length,'Batch used stale action descriptor: '+JSON.stringify(wrong));
  return {passed:true,results,realAccounts:0};
}
