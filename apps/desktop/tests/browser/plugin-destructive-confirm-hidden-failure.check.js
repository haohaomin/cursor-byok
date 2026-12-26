async page => {
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const check=(value,message)=>{if(!value)throw new Error(message)};
  const results=[];
  for(const mode of ['hidden-failure','returned-failure','never-left-failure']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&hiddenFailure='+mode+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(()=>{
      const original=window.fetch;
      const audit=window.hiddenResetAudit={calls:0,release:null,runtimeReads:0,settled:false,forbidden:[],background:0};
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='GET'&&path==='/__byok-api__/api/plugins/runtime')audit.runtimeReads++;
        if(method==='DELETE'&&path==='/__byok-api__/api/plugins'){
          audit.calls++;
          return new Promise(resolve=>{
            audit.release=()=>{audit.settled=true;resolve(Response.json({message:'Synthetic hidden reset refused'},{status:503}));};
          });
        }
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          audit.background++;return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
        }
        if(method!=='GET'){
          audit.forbidden.push([method,path]);
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unexpected operation'},{status:403}));
        }
        return original(input,init);
      };
      location.hash='/plugins';
    });
    const trigger=page.getByRole('button',{name:'恢复未初始化状态',exact:true});
    const prompt=page.getByRole('alertdialog',{name:'恢复未初始化状态',exact:true});
    const button=prompt.getByRole('button',{name:'删除并重置',exact:true});
    const busy=prompt.getByRole('button',{name:'处理中…',exact:true});
    await trigger.waitFor();await trigger.click();await prompt.waitFor();
    await button.click();await page.waitForFunction(()=>typeof window.hiddenResetAudit.release==='function');
    await busy.waitFor();check(await busy.isDisabled(),'Already submitted synthetic request not locked');
    let awayHidden=null,returnedLocked=null;
    if(mode!=='never-left-failure'){
      await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');
      await page.waitForTimeout(450);await frames();
      awayHidden=!(await prompt.isVisible());
      check(awayHidden,'Fully hidden busy confirmation still shown on unrelated route');
      if(mode==='returned-failure'){
        await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');
        await busy.waitFor();returnedLocked=await busy.isDisabled();
        check(returnedLocked,'Resumed pending operation unlocked before its response');
      }
    }
    await page.evaluate(()=>{
      window.returnedEnabled=0;
      const watch=window.staleWatch=new MutationObserver(records=>{
        for(const record of records) for(const node of record.addedNodes){
          if(node.nodeType===1&&node.querySelector('[role="alertdialog"] footer button:last-child:not(:disabled)'))window.returnedEnabled++;
        }
      });
      watch.observe(document.body,{childList:true,subtree:true});
    });
    const beforeRuntime=await page.evaluate(()=>window.hiddenResetAudit.runtimeReads);
    await page.evaluate(()=>window.hiddenResetAudit.release());
    await page.waitForFunction(async beforeRuntime=>{
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      const snapshot=appStore.getSnapshot();
      return window.hiddenResetAudit.settled&&window.hiddenResetAudit.runtimeReads>beforeRuntime&&
        snapshot.error?.includes('Synthetic hidden reset refused');
    },beforeRuntime);
    // The synthetic 503 and its real appStore error have settled. Give the
    // hidden Activity time for the reset async callback to clear busy.
    await page.waitForTimeout(150);await frames();
    if(mode==='hidden-failure'){
      await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');
    }
    await trigger.waitFor();await frames();await page.waitForTimeout(100);
    const returnedEnabled=await page.evaluate(()=>{window.staleWatch.disconnect();return window.returnedEnabled;});
    if(mode!=='never-left-failure')check(!returnedEnabled,'A departed reset briefly exposed its stale submit button');
    else check(await prompt.getByRole('alert').innerText()==='Synthetic hidden reset refused','Missing reset failure on active visit');
    const stale=await prompt.isVisible();
    let retryable=false;
    if(stale){
      retryable=await button.isEnabled();
      await prompt.getByRole('button',{name:'取消',exact:true}).click();
      await prompt.waitFor({state:'hidden'});
    }
    await trigger.click();await prompt.waitFor();
    const fresh=await button.isEnabled();
    const previousError=await prompt.getByRole('alert').count();
    check(!previousError,'Fresh review must not show a previous failure');
    await prompt.getByRole('button',{name:'取消',exact:true}).click();await prompt.waitFor({state:'hidden'});
    const audit=await page.evaluate(()=>({calls:window.hiddenResetAudit.calls,forbidden:window.hiddenResetAudit.forbidden,background:window.hiddenResetAudit.background,runtimeReads:window.hiddenResetAudit.runtimeReads,settled:window.hiddenResetAudit.settled}));
    results.push({mode,returnedEnabled,previousError,awayHidden,returnedLocked,stale,retryable,fresh,audit});
    console.log('PLUGIN HIDDEN FAILURE',JSON.stringify(results.at(-1)));
  }
  const invalid=results.filter(r=>r.audit.calls!==1||r.audit.forbidden.length||!r.fresh||
    (r.mode==='never-left-failure'?!r.stale||!r.retryable:r.stale||r.retryable));
  check(!invalid.length,'Abandoned destructive confirmation revived after failed synthetic request: '+JSON.stringify(invalid));
  return {passed:true,results,realResets:0};
}
