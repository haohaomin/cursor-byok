async page => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const mode of ['ordinary','replaced-before','replaced-during','metadata-only']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?batchIdentity='+mode+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async mode=>{
      const f=window.managerFixture,g=f.plugin.resources[0];
      g.canRefresh=false;g.resources.forEach((item,i)=>{item.createdAtMs=100+i;});
      g.actions=[{id:'synthetic-identity-report',displayName:'Synthetic identity report',description:null,target:'resource',destructive:false,automation:null}];
      const audit=window.batchIdentityAudit={calls:[],blocked:[],release:null};
      const fake=window.fetch;
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        const m=u.pathname.match(/^\/__byok-api__\/api\/plugins\/fixture\.manager\/resources\/account\/([abc])\/actions\/synthetic-identity-report$/);
        if(u.origin===location.origin&&method==='POST'&&m){
          const item=g.resources.find(x=>x.id===m[1]);
          audit.calls.push({id:m[1],createdAtMs:item?.createdAtMs??null,body:JSON.parse(String(init?.body??'{}'))});
          // Fake reporting: never execute any account operation. Capture the
          // identity which the request would otherwise have targeted.
          if(mode==='replaced-during'&&audit.calls.length===1)await new Promise(r=>{audit.release=r});
          return Response.json({title:'Synthetic identity report result',description:null,cards:[]});
        }
        if(u.origin!==location.origin||method!=='GET'){
          audit.blocked.push([method,u.pathname]);return Response.json({message:'Nonfixture write blocked'},{status:403});
        }
        return fake(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
    },mode);
    const more=page.getByRole('button',{name:'更多',exact:true});
    await more.click();await page.getByRole('menuitem',{name:'批量 Synthetic identity report',exact:true}).click();
    const batch=page.getByRole('dialog',{name:'批量 Synthetic identity report',exact:true});
    await batch.waitFor();await frames();
    check(await page.evaluate(()=>window.batchIdentityAudit.calls.length)===0,'Preview unexpectedly executed a synthetic request');
    const replace=async realReplacement=>page.evaluate(async realReplacement=>{
      const f=window.managerFixture,g=f.plugin.resources[0],old=g.resources.find(x=>x.id==='b');
      g.resources=g.resources.map(x=>x.id==='b'? {...old,createdAtMs:realReplacement?901:old.createdAtMs,displayName:realReplacement?'Replacement account b':'Renamed original account b',metrics:old.metrics.map(m=>({...m,value:55}))}:x);
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      const s=appStore.getSnapshot(),latest=s.plugins.find(x=>x.id==='fixture.manager')?.resources[0]?.resources.find(x=>x.id==='b');
      return {read:s.pluginListRead.status,createdAtMs:latest?.createdAtMs,displayName:latest?.displayName};
    },realReplacement);
    let replaced=null;
    if(mode==='replaced-before'||mode==='metadata-only')replaced=await replace(mode==='replaced-before');
    await frames();
    if(replaced)check(replaced.read==='ready'&&replaced.createdAtMs===(mode==='metadata-only'?101:901),'Wrong synthetic published replacement');
    const start=batch.getByRole('button',{name:'开始执行',exact:true});
    check(await start.isEnabled(),'Same action/resource should remain available');
    await start.click();
    if(mode==='replaced-during'){
      await page.waitForFunction(()=>typeof window.batchIdentityAudit.release==='function');
      replaced=await replace(true);
      check(replaced.read==='ready'&&replaced.createdAtMs===901,'Replacement was not published before the next account');
      await page.evaluate(()=>window.batchIdentityAudit.release());
    }
    const done=batch.getByRole('button',{name:'完成',exact:true});await done.waitFor();
    await frames();
    const text=await batch.innerText();
    const audit=await page.evaluate(()=>({calls:window.batchIdentityAudit.calls,blocked:window.batchIdentityAudit.blocked}));
    const shouldSkip=mode.startsWith('replaced');
    const expected=shouldSkip?[['a',100],['c',102]]:[['a',100],['b',101],['c',102]];
    const actual=audit.calls.map(x=>[x.id,x.createdAtMs]);
    const passed=JSON.stringify(actual)===JSON.stringify(expected)&&audit.calls.every(x=>JSON.stringify(x.body)==='{}')&&audit.blocked.length===0&&text.includes('已完成 3')&&text.includes(shouldSkip?'失败 1':'失败 0')&&(!shouldSkip||text.includes('来源不可用'));
    results.push({mode,replaced,actual,expected,text,audit,passed});
    await done.click();await batch.waitFor({state:'hidden'});
  }
  return {passed:results.every(x=>x.passed),results,realAccounts:0};
}
