async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for (const mode of ['visible-manager','visible-add','hidden-manager','failed-read-control','retained-route-control']) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?visitDisappearance='+mode+'#/calls',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture;f.plugin.resources[0].canRefresh=false;
      const audit=window.visitDisappearanceAudit={mode:'present',reads:[],blocked:[]};
      const fake=window.fetch;
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        if(u.origin!==location.origin||method!=='GET'){
          audit.blocked.push([method,u.pathname]);return Response.json({message:'Nonfixture or mutating request blocked'},{status:403});
        }
        if(u.pathname==='/__byok-api__/api/plugins'){
          audit.reads.push(audit.mode);
          if(audit.mode==='absent')return Response.json([]);
          if(audit.mode==='failed')return Response.json({message:'Synthetic descriptor read failed'},{status:503});
        }
        return fake(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();location.hash='/plugins';
    });
    const isAdd=mode==='visible-add';
    const opener=page.getByRole('button',{name:isAdd?'添加账号':'账号管理',exact:true});
    const dialog=page.getByRole('dialog',{name:isAdd?'添加 Account refresh fixture 账号':'Account refresh fixture 账号管理',exact:true});
    await opener.click();await dialog.waitFor();await frames();
    const change=async value=>page.evaluate(async value=>{
      const audit=window.visitDisappearanceAudit;const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');audit.mode=value;await appStore.refreshPlugins();const s=appStore.getSnapshot();return {read:s.pluginListRead.status,count:s.plugins.length};
    },value);
    const away=async()=>{await page.goBack();await page.waitForFunction(()=>location.hash==='#/calls');await dialog.waitFor({state:'hidden'});await page.waitForTimeout(650)};
    const comeBack=async()=>{await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');await frames()};
    const close=()=>dialog.getByRole('button',{name:'取消',exact:true}).click();
    let first=null,second=null,afterReturn=null,reopened=null,afterGone=null,restored=null,fresh=false;
    const control=mode.endsWith('-control');
    if(mode==='failed-read-control'){
      first=await change('failed');await frames();check(await dialog.isVisible(),'failed read incorrectly retired valid dialog');
      second=await change('present');await frames();afterReturn=await dialog.isVisible();
    } else if(mode==='retained-route-control'){
      await away();await comeBack();await dialog.waitFor();afterReturn=await dialog.isVisible();
    } else {
      if(mode==='hidden-manager')await away();
      first=await change('absent');
      if(mode==='hidden-manager')await comeBack();
      await dialog.waitFor({state:'hidden'});await opener.waitFor({state:'hidden'});await frames();
      afterGone=!await dialog.isVisible()&&!await opener.isVisible();
      second=await change('present');await opener.waitFor();
      // Restoring a manager can immediately start a second local snapshot read.
      // Sample the actual accepted ready descriptor, not that transient pending flag.
      const ready=await page.waitForFunction(async()=>{
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
        const s=appStore.getSnapshot();
        return s.pluginListRead.status==='ready'&&s.plugins.length===1 ? {read:s.pluginListRead.status,count:s.plugins.length}:false;
      });
      second=await ready.jsonValue();await ready.dispose();await frames();await frames();
      restored=await opener.isVisible();reopened=await dialog.isVisible();
      if(reopened)await close();
      await dialog.waitFor({state:'hidden'});await opener.click();await dialog.waitFor();fresh=await dialog.isVisible();
    }
    if(await dialog.isVisible())await close();await dialog.waitFor({state:'hidden'});
    const audit=await page.evaluate(()=>({reads:window.visitDisappearanceAudit.reads,blocked:window.visitDisappearanceAudit.blocked}));
    const passed=control?
      afterReturn===true&&audit.blocked.length===0&&(mode!=='failed-read-control'||first.read==='unavailable'&&first.count===1&&second.read==='ready'&&second.count===1):
      first.read==='ready'&&first.count===0&&afterGone===true&&second.read==='ready'&&second.count===1&&restored===true&&reopened===false&&fresh===true&&audit.blocked.length===0;
    results.push({mode,passed,first,second,afterReturn,afterGone,restored,reopened,fresh,audit});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0};
}
