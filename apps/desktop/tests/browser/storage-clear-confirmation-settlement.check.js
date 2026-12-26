async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/connection-settings.html#/harness/cursor',page.url());
  const dialog=page.getByRole('alertdialog',{name:'确定要清理详细记录吗？',exact:true});
  const clear=page.getByRole('button',{name:'清理存储空间',exact:true});
  const confirm=dialog.getByRole('button',{name:'确认清理',exact:true});
  const cancel=dialog.getByRole('button',{name:'取消',exact:true});
  const scope=dialog.getByRole('button',{name:'清理范围',exact:true});
  const failure=page.getByText('Synthetic stored clear refusal',{exact:true});
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const rawState=()=>page.evaluate(()=>{const p=window.storageClearSettlementProbe;return {attempts:p.attempts,settled:p.settled,forbidden:p.forbidden,pending:!!p.release};});
  const returnToSettings=async()=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/settings');await frames();};
  const results=[];
  for(const mode of ['failed-while-hidden','failed-after-return-pending','failed-without-leaving']){
    const entry=new URL(root.href);entry.searchParams.set('storageClearSettlementCase',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'系统设置',exact:true}).waitFor({timeout:120000});
    await page.evaluate(()=>{
      const previous=window.fetch;
      const p=window.storageClearSettlementProbe={attempts:[],settled:[],forbidden:[],release:null};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/settings/storage/statistics'){
          if(method==='GET')return Promise.resolve(Response.json({call_count:7,trace_count:3}));
          if(method==='DELETE'){
            const body=JSON.parse(String(init.body));
            if(body.scope!=='details'){p.forbidden.push(body.scope);return Promise.resolve(Response.json({message:'All other scopes blocked'},{status:400}));}
            p.attempts.push(body.scope);
            if(p.attempts.length===1)return new Promise(resolve=>{p.release=()=>{p.release=null;p.settled.push(503);resolve(Response.json({message:'Synthetic stored clear refusal'},{status:503}));};});
            p.settled.push(200);return Promise.resolve(Response.json({call_count:7,trace_count:0}));
          }
        }
        if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='GET')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'All other writes blocked'},{status:400}));}
        return previous(input,init);
      };
    });
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true});
    await clear.click();await dialog.waitFor();await confirm.click({noWaitAfter:true});
    await page.waitForFunction(()=>typeof window.storageClearSettlementProbe.release==='function');
    const started=await rawState();check(started.attempts.join()==='details'&&started.pending,'first confirmation was not held');
    if(mode!=='failed-without-leaving'){
      await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');
      // Observe the old control leave the accessible UI. The cached subtree
      // may be detached instead of preserving a hidden button in document.
      // Let Activity disconnect its effects before releasing the response.
      await clear.waitFor({state:'hidden'});
      await frames();await page.waitForTimeout(400);
      check(await page.locator('[role=alertdialog]').count()===0,'hidden route still contains clear confirmation');
    }
    let returnedPending=false,consumedWhileHidden=false,hiddenButtonReleased=null;
    if(mode==='failed-after-return-pending'){
      await returnToSettings();
      returnedPending=await dialog.isVisible()&&await scope.isDisabled()&&await clear.isDisabled()&&await cancel.isDisabled();
      check(returnedPending,'return during pending lost the existing operation lock');
    }
    await page.evaluate(()=>window.storageClearSettlementProbe.release());
    // Unlike resolving a mock, a visible frontend error proves the application
    // consumed the rejected response. The finally block then releases the lock.
    await failure.waitFor({timeout:10000});await frames();
    if(mode==='failed-while-hidden'){
      check(new URL(page.url()).hash==='#/harness/cursor','response did not fail on the other route');
      consumedWhileHidden=await failure.isVisible();
      await page.waitForTimeout(100);
      // Hidden Activity may defer DOM commits. Record whether the hidden
      // button is released; the visible frontend error above establishes
      // consumption regardless of hidden DOM scheduling.
      hiddenButtonReleased=await page.evaluate(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='清理存储空间'&&!b.disabled&&b.getClientRects().length===0));
      await returnToSettings();
    }
    await clear.locator('xpath=self::button[not(@disabled)]').waitFor();
    const stale=await dialog.isVisible();
    const beforeRetry=await rawState();
    check(beforeRetry.attempts.join()==='details'&&beforeRetry.settled.join()==='503'&&!beforeRetry.forbidden.length,'failure caused an implicit retry or another write');
    // Never confirm a stale review. Capture it for red evidence and explicitly
    // reopen after canceling; uninterrupted active failures keep their retry.
    if(mode!=='failed-without-leaving'){
      if(stale){await cancel.click();await dialog.waitFor({state:'hidden'});}
      await clear.click();await dialog.waitFor();
    }else check(stale&&await confirm.isEnabled(),'active failure lost the legitimate explicit retry');
    await confirm.click();await dialog.waitFor({state:'hidden'});
    const final=await rawState();
    check(final.attempts.join()==='details,details'&&final.settled.join()==='503,200'&&!final.forbidden.length&&!final.pending,'retry not exactly one explicit synthetic request');
    results.push({mode,returnedPending,consumedWhileHidden,hiddenButtonReleased,stale,final});
  }
  check(results[0].consumedWhileHidden&&results[0].stale===false&&results[1].returnedPending&&results[1].stale===false&&results[2].stale===true,'Abandoned confirmation was restored after the failure: '+JSON.stringify(results));
  return {passed:true,results,scope:'Actual cached route Activity and consumed fixture error; only synthetic details DELETE, every other write refused, no real clear'};
}
