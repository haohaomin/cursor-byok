async (page,{includeResource=false}={}) => {
  const check=(ok,message)=>{if(!ok)throw new Error(message)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const kind of ['reset','delete','card',...(includeResource?['resource']:[])]){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&routeCase='+kind+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(()=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      fixture.plugin.resources[0].actions=[
        {id:'cards',displayName:'Synthetic list cards',description:null,target:'resource',destructive:false,automation:null},
        {id:'redeem',displayName:'Synthetic redeem',description:null,target:'card',destructive:true,automation:null},
        {id:'purge',displayName:'Synthetic purge',description:null,target:'resource',destructive:true,automation:null},
      ];
      window.routeAudit={cardReads:0,forbidden:[],backgroundWrites:0};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='POST'&&path.endsWith('/resources/account/a/actions/cards')){
          window.routeAudit.cardReads++;
          return Promise.resolve(Response.json({title:'Synthetic cards',description:null,cards:[{id:'synthetic-card',title:'Synthetic card',status:'available',grantedAtMs:null,expiresAtMs:null,fields:[]}]}));
        }
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          window.routeAudit.backgroundWrites++;
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
        }
        if(method!=='GET'){
          window.routeAudit.forbidden.push([method,path]);
          return Promise.resolve(Response.json({message:'Route-abandon fixture blocked all destructive operations'},{status:403}));
        }
        return original(input,init);
      };
      location.hash='/plugins';
    });
    const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
    const row=()=>manager.getByText('Account a',{exact:true}).locator('../..');
    const managerButton=page.getByRole('button',{name:'账号管理',exact:true});
    await managerButton.waitFor();
    // Wait for an authoritative synthetic descriptor without quota refresh.
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    const cards=page.getByRole('dialog',{name:'Synthetic cards',exact:true});
    const names={reset:'恢复未初始化状态',delete:'删除账号',card:'使用重置卡',resource:'Synthetic purge'};
    const confirmation=page.getByRole('alertdialog',{name:names[kind],exact:true});
    const open=async()=>{
      if(kind==='reset'){
        await page.getByRole('button',{name:'恢复未初始化状态',exact:true}).click();
      }else{
        if(!await manager.isVisible()){await managerButton.click();await manager.waitFor();}
        if(kind==='delete')await row().getByRole('button',{name:'删除',exact:true}).click();
        else if(kind==='resource')await row().getByRole('button',{name:'Synthetic purge',exact:true}).click();
        else{
          if(!await cards.isVisible()){await row().getByRole('button',{name:'Synthetic list cards',exact:true}).click();await cards.waitFor();}
          await cards.getByRole('button',{name:'Synthetic redeem',exact:true}).click();
        }
      }
      await confirmation.waitFor(); await frames();
    };
    const state=()=>page.evaluate(()=>{
      const dialogs=[...document.querySelectorAll('[role=dialog],[role=alertdialog]')];
      const visible=dialogs.filter(el=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none');
      return {hash:location.hash,dialogs:dialogs.map(el=>[el.getAttribute('role'),el.querySelector('header')?.textContent]),
        visible:visible.map(el=>[el.getAttribute('role'),el.querySelector('header')?.textContent]),
        focused:document.activeElement?.closest('[role=dialog],[role=alertdialog]')?.getAttribute('role')??null,
        masks:visible.some(el=>el.parentElement?.contains(document.elementFromPoint(20,innerHeight/2))),
        audit:window.routeAudit};
    });
    await open(); const before=await state();
    await page.goBack(); await page.waitForFunction(()=>location.hash==='#/settings'); await frames();
    const away=await state();
    await page.goForward(); await page.waitForFunction(()=>location.hash==='#/plugins'); await frames();
    const returned=await state();
    const stale=await confirmation.isVisible();
    if(stale){await confirmation.getByRole('button',{name:'取消',exact:true}).click();await confirmation.waitFor({state:'hidden'});}
    await open();
    const reopened=await confirmation.isVisible();
    await confirmation.getByRole('button',{name:'取消',exact:true}).click(); await confirmation.waitFor({state:'hidden'});
    const end=await state();
    results.push({kind,before,away,returned,stale,reopened,end});
  }
  console.log('PLUGIN ROUTE OWNERSHIP',JSON.stringify(results));
  const invalid=results.filter(r=>r.before.focused!=='alertdialog'||
    r.away.dialogs.some(([role])=>role==='alertdialog')||r.away.visible.some(([role])=>role==='alertdialog')||
    r.away.focused!==null||r.stale||!r.reopened||r.end.audit.forbidden.length!==0);
  check(invalid.length===0,'Unconfirmed destructive plugin confirmation survives route exit: '+JSON.stringify(invalid));
  // Other, non-destructive result/manager overlays are a separate lifecycle
  // boundary. Record them rather than claiming that this guard removes them.
  const otherOverlays=results.filter(r=>r.away.visible.length>0).map(r=>({kind:r.kind,visible:r.away.visible}));

  // A user's already confirmed *synthetic* operation is different from an
  // abandoned prompt. Back must temporarily hide the busy confirmation without
  // dropping its lock or dispatching any duplicate reset.
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&routeCase=busy#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>Boolean(window.managerFixture));
  await page.evaluate(()=>{
    const previous=window.fetch;
    window.busyRouteAudit={resets:0,release:null,settled:false,forbidden:[]};
    window.fetch=(input,init)=>{
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      const method=init?.method||(input instanceof Request?input.method:'GET');
      const probe=window.busyRouteAudit;
      if(method==='DELETE'&&path==='/__byok-api__/api/plugins'){
        probe.resets++;
        return new Promise(resolve=>{probe.release=()=>{probe.settled=true;resolve(Response.json({message:'Synthetic reset refused'},{status:503}));};});
      }
      if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit') return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
      if(method!=='GET'){probe.forbidden.push([method,path]);return Promise.resolve(Response.json({message:'Synthetic fixture blocked other operations'},{status:403}));}
      return previous(input,init);
    };
    location.hash='/plugins';
  });
  const reset=page.getByRole('button',{name:'恢复未初始化状态',exact:true});
  const busyConfirmation=page.getByRole('alertdialog',{name:'恢复未初始化状态',exact:true});
  await reset.waitFor(); await reset.click(); await busyConfirmation.waitFor();
  await busyConfirmation.getByRole('button',{name:'删除并重置',exact:true}).click();
  await page.waitForFunction(()=>typeof window.busyRouteAudit.release==='function');
  check(await busyConfirmation.getByRole('button',{name:'处理中…',exact:true}).isDisabled(),'Submitted reset does not keep its confirm lock');
  await page.goBack(); await page.waitForFunction(()=>location.hash==='#/settings'); await frames();
  check(!await busyConfirmation.isVisible(),'Busy confirmation masks inactive Settings');
  await page.goForward(); await page.waitForFunction(()=>location.hash==='#/plugins');
  await busyConfirmation.getByRole('button',{name:'处理中…',exact:true}).waitFor();
  check(await busyConfirmation.getByRole('button',{name:'处理中…',exact:true}).isDisabled(),'Busy lock was lost on re-entry');
  check(await page.evaluate(()=>window.busyRouteAudit.resets)===1,'Re-entry dispatched another synthetic reset');
  await page.goBack(); await page.waitForFunction(()=>location.hash==='#/settings');
  await page.evaluate(()=>window.busyRouteAudit.release());
  await page.waitForFunction(()=>window.busyRouteAudit.settled);
  await frames();
  await page.goForward(); await page.waitForFunction(()=>location.hash==='#/plugins'); await frames();
  await reset.waitFor();
  check(!await busyConfirmation.isVisible()&&await reset.isEnabled(),'Settled failed operation revived an abandoned destructive confirmation or lost its lock');
  await reset.click(); await busyConfirmation.waitFor();
  await busyConfirmation.getByRole('button',{name:'取消',exact:true}).click(); await busyConfirmation.waitFor({state:'hidden'});
  const busy=await page.evaluate(()=>({resets:window.busyRouteAudit.resets,forbidden:window.busyRouteAudit.forbidden}));
  check(busy.resets===1&&busy.forbidden.length===0,'Busy/cancel flow duplicated requests');
  return {passed:true,cases:results.length+1,results,otherOverlays,busy,realAccounts:0};
}
