async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message)};
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const results=[];
  for(const mode of ['unsubmitted','pending-return','settled-away']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&batchRoute='+mode+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async mode=>{
      const fixture=window.managerFixture,resource=fixture.plugin.resources[0];
      resource.canRefresh=false;
      resource.actions=[{id:'synthetic-batch-report',displayName:'Synthetic batch report',description:null,target:'resource',destructive:false,automation:null}];
      const audit=window.batchRouteAudit={calls:[],released:false,release:null,forbidden:[],background:0};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        const action=method==='POST'&&path.match(/\/api\/plugins\/fixture.manager\/resources\/account\/([^/]+)\/actions\/synthetic-batch-report$/);
        if(action){
          const id=action[1];
          audit.calls.push({id,body:JSON.parse(init.body||'{}')});
          const fail=mode==='settled-away'?id==='a':id==='b';
          const response=()=>fail?
            Response.json({message:'Synthetic report refused '+id},{status:503}):
            Response.json({title:'Synthetic report result '+id,description:null,cards:[]});
          if(audit.calls.length===1&&mode!=='unsubmitted')return new Promise(resolve=>{
            audit.release=()=>{audit.released=true;resolve(response());};
          });
          return Promise.resolve(response());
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
    },mode);
    const more=page.getByRole('button',{name:'更多',exact:true});
    await more.waitFor();
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    const batch=page.getByRole('dialog',{name:'批量 Synthetic batch report',exact:true});
    const open=async()=>{
      await more.click();
      await page.getByRole('menuitem',{name:'批量 Synthetic batch report',exact:true}).click();
      await batch.waitFor();await frames();
    };
    const state=()=>page.evaluate(()=>{
      const title='批量 Synthetic batch report';
      const dialogs=[...document.querySelectorAll('[role="dialog"]')].filter(el=>el.querySelector('header')?.textContent===title);
      const visible=dialogs.some(el=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none');
      const hit=document.elementFromPoint(20,Math.floor(innerHeight/2));
      const maskHit=dialogs.some(el=>el.parentElement?.contains(hit));
      const focus=dialogs.some(el=>el.contains(document.activeElement));
      return {hash:location.hash,rawDialogs:dialogs.length,visible,maskHit,focus,
        calls:window.batchRouteAudit.calls.map(call=>call.id),activeTag:document.activeElement?.tagName};
    });
    await open();
    check((await state()).calls.length===0,'Opening a batch preview unexpectedly ran a synthetic action');
    let lockedBefore=null;
    if(mode!=='unsubmitted'){
      await batch.getByRole('button',{name:'开始执行',exact:true}).click();
      await page.waitForFunction(()=>typeof window.batchRouteAudit.release==='function');
      const busy=batch.getByRole('button',{name:'处理中…',exact:true});await busy.waitFor();
      lockedBefore=await busy.isDisabled();
      check(lockedBefore,'Already authorized synthetic pending batch was not locked');
    }
    const before=await state();
    await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await frames();
    const firstAway=await state();
    await page.waitForTimeout(550);await frames();
    const settledAway=await state();
    await page.keyboard.press('Tab');await frames();
    const tabAway=await state();
    let responseAway=null;
    const release=async()=>page.evaluate(()=>window.batchRouteAudit.release());
    if(mode==='settled-away'){
      const snapshotCount=await page.evaluate(()=>window.managerFixture.events.filter(e=>e==='snapshot').length);
      await release();
      await page.waitForFunction(count=>window.batchRouteAudit.calls.length===3&&
        window.managerFixture.events.filter(e=>e==='snapshot').length>count,snapshotCount);
      await page.waitForTimeout(150);await frames();
      responseAway=await state();
    }
    await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');
    await frames();await page.waitForTimeout(100);
    const returned=await state();
    let returnedLock=null,progress=null,returnFocus=null,freshPreview=null;
    if(mode==='unsubmitted'){
      if(await batch.isVisible()){
        freshPreview=false;
        check(await batch.getByRole('button',{name:'开始执行',exact:true}).isEnabled(),'Returned unsubmitted preview lost its explicit Start');
      }else{
        freshPreview=true;
        await open();
      }
      await batch.getByRole('button',{name:'取消',exact:true}).click();
      await batch.waitFor({state:'hidden'});
    }else{
      // A visit can suspend this ordinary result, but must not forget the
      // one already-authorized operation or require starting it again.
      if(!await batch.isVisible()){
        results.push({mode,before,firstAway,settledAway,tabAway,responseAway,returned,lockedBefore,missingReturned:true});
        if(mode==='pending-return')await release();
        continue;
      }
      if(mode==='pending-return'){
        const busy=batch.getByRole('button',{name:'处理中…',exact:true});
        returnedLock=await busy.count()===1&&await busy.isDisabled();
        check((await state()).calls.join(',')==='a','Pending batch sent another request on return before the held first response');
        await release();
      }
      const done=batch.getByRole('button',{name:'完成',exact:true});
      await done.waitFor();await frames();
      const body=await batch.innerText();
      progress={completed:body.includes('已完成 3'),failed:body.includes('失败 1'),
        failedAccount:body.includes('Synthetic report refused '+(mode==='settled-away'?'a':'b')),
        successes:[...(mode==='settled-away'?['b','c']:['a','c'])].every(id=>body.includes('Synthetic report result '+id)),
        enabled:await done.isEnabled()};
      await done.click();await batch.waitFor({state:'hidden'});
    }
    await frames();
    returnFocus=await more.evaluate(el=>({same:document.activeElement===el,tag:document.activeElement?.tagName,
      label:document.activeElement?.getAttribute('aria-label'),insideDialog:!!document.activeElement?.closest('[role="dialog"]')}));
    const audit=await page.evaluate(()=>({calls:window.batchRouteAudit.calls,forbidden:window.batchRouteAudit.forbidden,background:window.batchRouteAudit.background}));
    const final=await state();
    results.push({mode,before,firstAway,settledAway,tabAway,responseAway,returned,lockedBefore,returnedLock,progress,returnFocus,freshPreview,audit,final});
    console.log('SYNTHETIC ORDINARY BATCH ROUTE',JSON.stringify(results.at(-1)));
  }
  // A transient frame during Activity transition is recorded separately;
  // a fully settled hidden route must never expose the modal, mask or focus.
  const leaked=s=>s&&(s.rawDialogs!==0||s.visible||s.maskHit||s.focus);
  const invalid=results.filter(r=>leaked(r.settledAway)||leaked(r.tabAway)||leaked(r.responseAway)||r.missingReturned||
    r.audit?.forbidden.length||!r.returned.visible||!r.returned.focus||r.freshPreview===true||
    (r.mode==='unsubmitted'?r.audit?.calls.length!==0:
      !r.progress?.completed||!r.progress?.failed||!r.progress?.failedAccount||!r.progress?.successes||!r.progress?.enabled||
      r.audit?.calls.map(c=>c.id).join(',')!=='a,b,c'||(r.mode==='pending-return'&&!r.returnedLock)));
  check(invalid.length===0,'Ordinary batch lifecycle leaked or lost/repeated already authorized work: '+JSON.stringify(invalid));
  return {passed:true,results,realAccounts:0,focusDiagnostics:results.map(r=>({mode:r.mode,returnFocus:r.returnFocus}))};
}
