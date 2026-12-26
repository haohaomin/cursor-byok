async page => {
  const check=(condition,message)=>{if(!condition)throw new Error(message);};
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
  await page.evaluate(async()=>{
    const fixture=window.managerFixture;
    fixture.plugin.resources[0].canRefresh=false;
    fixture.plugin.resources[0].actions=[
      {id:'inspect',displayName:'Synthetic inspect',description:null,target:'resource',destructive:false,automation:null},
      {id:'purge',displayName:'Synthetic purge',description:'Synthetic irreversible operation',target:'resource',destructive:true,automation:null},
      {id:'cards',displayName:'Synthetic cards',description:null,target:'resource',destructive:false,automation:null},
      {id:'consume-reset-card',displayName:'Synthetic redeem',description:null,target:'card',destructive:true,automation:null},
    ];
    const probe=window.destructiveFixture={calls:[],hold:null,forbidden:[]};
    const fallback=window.fetch;
    window.fetch=(input,init)=>{
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      const match=path.match(/\/api\/plugins\/fixture.manager\/resources\/account\/([^/]+)\/actions\/([^/]+)$/);
      if(init?.method==='POST'&&match) {
        const [,id,action]=match;
        probe.calls.push({id,action,body:JSON.parse(init.body||'{}')});
        if(action==='purge') {
          if(id==='b') return Promise.resolve(Response.json({message:'Synthetic operation refused'},{status:503}));
          return new Promise(resolve=>{probe.hold=()=>resolve(Response.json({title:'Synthetic purge completed',description:null,cards:[]}));});
        }
        if(action==='cards') return Promise.resolve(Response.json({title:'Synthetic cards retrieved',description:null,cards:[{id:'synthetic-card',title:'Synthetic card',status:'available',grantedAtMs:null,expiresAtMs:null,fields:[]}]}));
        return Promise.resolve(Response.json({title:'Synthetic inspection complete',description:null,cards:[]}));
      }
      if(init?.method&&init.method!=='GET') {
        probe.forbidden.push([init.method,path]);
        return Promise.resolve(Response.json({message:'Synthetic fixture blocked unexpected write'},{status:403}));
      }
      return fallback(input,init);
    };
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  const calls=()=>page.evaluate(()=>window.destructiveFixture.calls);
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.getByRole('button',{name:'账号管理',exact:true}).click();
  const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
  const row=id=>manager.getByText('Account '+id,{exact:true}).locator('../..');
  const purge=id=>row(id).getByRole('button',{name:'Synthetic purge',exact:true});
  await purge('a').click(); await frames();
  const confirmation=page.getByRole('alertdialog',{name:'Synthetic purge',exact:true});
  const before=await calls();
  console.log('BEFORE ANY CONFIRMATION',JSON.stringify({requests:before,confirmation:await confirmation.isVisible()}));
  check(before.length===0&&await confirmation.isVisible(),'Destructive resource action was invoked before explicit confirmation: '+JSON.stringify(before));
  check(await confirmation.getByText('Synthetic irreversible operation',{exact:true}).isVisible(),'Action description lost before confirmation');
  check(await confirmation.getByText('确认对 Account a 执行此操作？此操作可能无法撤销。',{exact:true}).isVisible(),'Confirmation lacks the affected account and warning');
  await frames();
  check(await confirmation.getByRole('button',{name:'确认',exact:true}).evaluate(el=>el===document.activeElement),'Confirmation focus did not reach its explicit confirm control');
  await confirmation.getByRole('button',{name:'取消',exact:true}).click(); await confirmation.waitFor({state:'hidden'});
  check((await calls()).length===0,'Cancel executed destructive action');
  await frames();
  check(await purge('a').evaluate(el=>el===document.activeElement),'Cancel did not restore the initiating account action');
  // The descriptor can change during a confirmation. If the action disappears
  // the modal must retire, restore context, and never invoke the old endpoint.
  await purge('a').click(); await confirmation.waitFor();
  await page.evaluate(async()=>{
    const fixture=window.managerFixture;
    const resource=fixture.plugin.resources[0];
    window.destructiveFixture.retired=resource.actions.find(action=>action.id==='purge');
    resource.actions=resource.actions.filter(action=>action.id!=='purge');
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await confirmation.waitFor({state:'hidden'});
  await manager.getByRole('alert').filter({hasText:'来源不可用'}).waitFor();
  await frames();
  check((await calls()).length===0,'Retired action was executed');
  check(await manager.evaluate(el=>el===document.activeElement),'Retired trigger did not fall back to the containing manager');
  await page.evaluate(async()=>{
    window.managerFixture.plugin.resources[0].actions.push(window.destructiveFixture.retired);
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await purge('a').waitFor();
  await purge('a').focus(); await purge('a').press('Enter');
  await confirmation.getByRole('button',{name:'确认',exact:true}).click();
  await page.waitForFunction(()=>typeof window.destructiveFixture.hold==='function');
  await confirmation.waitFor({state:'hidden'});
  check((await calls()).length===1,'Confirm dispatched incorrect number of destructive requests');
  await frames();
  check((await calls()).length===1,'Pending action duplicated the request');
  await page.evaluate(()=>window.destructiveFixture.hold());
  const completed=page.getByRole('dialog',{name:'Synthetic purge completed',exact:true}); await completed.waitFor();
  await frames();
  check(await completed.evaluate(el=>el.contains(document.activeElement)),'Completed result did not retain dialog focus');
  await completed.getByRole('button',{name:'关闭',exact:true}).click();
  await completed.waitFor({state:'hidden'}); await frames();
  check(await purge('a').evaluate(el=>el===document.activeElement),'Result close did not restore the original action opener');

  await purge('b').click(); await confirmation.waitFor();
  check((await confirmation.innerText()).includes('Account b'),'New confirmation reused previous account');
  await confirmation.getByRole('button',{name:'确认',exact:true}).click();
  const failed=page.getByRole('dialog',{name:'Synthetic purge',exact:true});
  await failed.getByRole('alert').filter({hasText:'Synthetic operation refused'}).waitFor();
  check((await calls()).filter(call=>call.id==='b'&&call.action==='purge').length===1,'Rejected destructive action retried automatically');
  await frames();
  check(await failed.evaluate(el=>el.contains(document.activeElement)),'Failure feedback lost focus from result dialog');
  await failed.getByRole('button',{name:'关闭',exact:true}).click(); await failed.waitFor({state:'hidden'}); await frames();
  check(await purge('b').evaluate(el=>el===document.activeElement),'Failed result close did not restore its action opener');

  await row('c').getByRole('button',{name:'Synthetic inspect',exact:true}).click();
  const inspection=page.getByRole('dialog',{name:'Synthetic inspection complete',exact:true}); await inspection.waitFor();
  check(!await confirmation.isVisible(),'Non-destructive inspect incorrectly requires confirmation');
  await inspection.getByRole('button',{name:'关闭',exact:true}).click(); await inspection.waitFor({state:'hidden'});

  await row('c').getByRole('button',{name:'Synthetic cards',exact:true}).click();
  const cards=page.getByRole('dialog',{name:'Synthetic cards retrieved',exact:true}); await cards.waitFor();
  await cards.getByRole('button',{name:'Synthetic redeem',exact:true}).click();
  const redeem=page.getByRole('alertdialog',{name:'使用重置卡',exact:true}); await redeem.waitFor();
  check(!(await calls()).some(call=>call.action==='consume-reset-card'),'Existing card-level confirmation regressed');
  await redeem.getByRole('button',{name:'取消',exact:true}).click();
  await redeem.waitFor({state:'hidden'});
  await cards.getByRole('button',{name:'关闭',exact:true}).click(); await cards.waitFor({state:'hidden'});
  const all=await calls();
  check(JSON.stringify(all.map(({id,action})=>[id,action]))===JSON.stringify([['a','purge'],['b','purge'],['c','inspect'],['c','cards']]),'Unexpected synthetic calls: '+JSON.stringify(all));
  check(await page.evaluate(()=>window.destructiveFixture.forbidden.length)===0,'Unexpected non-fixture writes');
  for (const [locale, manage, cancel, warning] of [
    ['en-US','Manage accounts','Cancel','Run this action on Account a? This action may be irreversible.'],
    ['pt-BR','Gerenciamento de contas','Cancelar','Executar esta ação em Account a? Esta ação pode ser irreversível.'],
    ['ru-RU','Управление аккаунтами','Отмена','Выполнить это действие для Account a? Оно может быть необратимым.'],
  ]) {
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale='+locale+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:manage,exact:true}).waitFor();
    await page.evaluate(async()=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      fixture.plugin.resources[0].actions=[{id:'purge',displayName:'Synthetic purge',description:null,target:'resource',destructive:true,automation:null}];
      const original=window.fetch;
      window.localizedDestructiveWrites=[];
      window.fetch=(input,init)=>{
        if(init?.method&&init.method!=='GET') {
          window.localizedDestructiveWrites.push([init.method,String(input)]);
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unexpected write'},{status:403}));
        }
        return original(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    });
    await page.getByRole('button',{name:manage,exact:true}).click();
    const localizedManager=page.getByRole('dialog',{name:/Account refresh fixture/});
    const trigger=localizedManager.getByText('Account a',{exact:true}).locator('../..').getByRole('button',{name:'Synthetic purge',exact:true});
    await trigger.click();
    const prompt=page.getByRole('alertdialog',{name:'Synthetic purge',exact:true});
    await prompt.getByText(warning,{exact:true}).waitFor();
    await prompt.getByRole('button',{name:cancel,exact:true}).click();
    await prompt.waitFor({state:'hidden'}); await frames();
    check(await trigger.evaluate(el=>el===document.activeElement),locale+' cancellation did not restore trigger focus');
    check(await page.evaluate(()=>window.localizedDestructiveWrites.length)===0,locale+' localized cancel/browser probe sent a write');
  }
  return {passed:true,confirmedDestructive:2,cancelledDestructive:5,retiredDestructive:1,nonDestructive:2,syntheticCalls:all.length,translatedLocales:4,realAccounts:0};
}
