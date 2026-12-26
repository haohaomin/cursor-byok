async page => {
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const check=(value,message)=>{if(!value)throw new Error(message)};
  const samples=[];
  for(const mode of ['ordinary','route','disabled-opener','removed-provider']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&modelFocus='+mode+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(()=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      fixture.plugin.providers=[{
        id:'synthetic-provider',pluginId:fixture.plugin.id,displayName:'Synthetic provider',description:null,providerType:'openai',resourceType:'account',hasModels:true,configured:true,
        models:['Alpha','Beta'].map(name=>({id:'synthetic-'+name,modelId:'model-'+name,pluginId:fixture.plugin.id,pluginName:fixture.plugin.name,providerId:'synthetic-provider',displayName:'Synthetic '+name,description:null,icon:'',providerType:'openai',maxOutputTokens:null,images:false,enabled:false})),
      }];
      const audit=window.modelFocusAudit={writes:[],background:0};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          // Visiting Settings can synchronize the built-in prompt language only.
          const patch=JSON.parse(init.body);
          if (Object.keys(patch).length !== 1 || patch.prompt_locale !== "zh-CN") audit.writes.push([method,path]);
          audit.background++;
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked language sync'},{status:403}));
        }
        if(method!=='GET'){
          audit.writes.push([method,path]);return Promise.resolve(Response.json({message:'No model writes permitted in focus-only fixture'},{status:403}));
        }
        return original(input,init);
      };
      location.hash='/plugins';
    });
    const managerButton=page.getByRole('button',{name:'账号管理',exact:true});
    await managerButton.waitFor();
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    await managerButton.click();
    const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
    const trigger=manager.getByRole('button',{name:'模型管理',exact:true});
    await trigger.waitFor(); await trigger.click();
    const models=page.getByRole('dialog',{name:'Synthetic provider 模型管理',exact:true});
    const alpha=models.getByRole('switch',{name:'启用 Synthetic Alpha',exact:true});
    await alpha.waitFor();
    await alpha.click();check(await alpha.getAttribute('aria-checked')==='true','Synthetic model draft did not change');
    if(mode==='route'){
      await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await page.waitForTimeout(400);
      await page.keyboard.press('Tab');await frames();
      await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');
      await models.waitFor();check(await alpha.getAttribute('aria-checked')==='true','Draft lost during temporary route change');
    }
    if(mode==='removed-provider'||mode==='disabled-opener'){
      await page.evaluate(async mode=>{
        const provider=window.managerFixture.plugin.providers[0];
        window.modelFocusAudit.provider=structuredClone(provider);
        if(mode==='removed-provider') window.managerFixture.plugin.providers=[];
        else provider.models=[];
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      },mode);
      if(mode==='disabled-opener'){
        await models.getByText('尚未同步模型',{exact:true}).waitFor();
        await models.getByRole('button',{name:'取消',exact:true}).click();
      }
    }else{
      await models.getByRole('button',{name:'取消',exact:true}).click();
    }
    await models.waitFor({state:'hidden'});await frames();
    await manager.waitFor();
    const focus=await manager.evaluate(el=>{
      const active=document.activeElement;
      return {tag:active?.tagName,within:el.contains(active),role:active?.getAttribute('role'),text:active?.innerText?.trim().slice(0,120),label:active?.getAttribute('aria-label'),isManager:active===el};
    });
    const stale=mode==='removed-provider'||mode==='disabled-opener';
    const same=stale?null:await trigger.evaluate(el=>el===document.activeElement);
    if(stale){
      await page.evaluate(async()=>{
        window.managerFixture.plugin.providers=[window.modelFocusAudit.provider];
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      });
      await trigger.waitFor();await frames();
      check(!await models.isVisible(),'Old model dialog revived when provider became available');
      await trigger.click();await alpha.waitFor();
      check(await alpha.getAttribute('aria-checked')==='false','Fresh reopen inherited discarded model draft');
      await models.getByRole('button',{name:'取消',exact:true}).click();await models.waitFor({state:'hidden'});await frames();
      check(await trigger.evaluate(el=>el===document.activeElement),'Fresh reopen failed to restore enabled opener');
    }
    const audit=await page.evaluate(()=>({writes:window.modelFocusAudit.writes,background:window.modelFocusAudit.background}));
    samples.push({mode,focus,same,audit});
    console.log('MODEL RETURN FOCUS',JSON.stringify(samples.at(-1)));
  }
  const invalid=samples.filter(s=>!s.focus.within||((s.mode==='removed-provider'||s.mode==='disabled-opener')?!s.focus.isManager:!s.same)||s.audit.writes.length);
  check(invalid.length===0,'Model subdialog failed to return focus to valid parent opener: '+JSON.stringify(invalid));
  return {passed:true,samples,realProviders:0};
}
