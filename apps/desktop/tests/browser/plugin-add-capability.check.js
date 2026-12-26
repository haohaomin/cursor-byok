async page => {
  const check=(condition,message)=>{if(!condition)throw new Error(message);};
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
  await page.evaluate(()=>{
    window.capabilityProbe={imports:[],forbidden:[],hold:null};
    const fixture=window.managerFixture;
    const fallback=window.fetch;
    window.fetch=(input,init)=>{
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      const probe=window.capabilityProbe;
      if (init?.method==='POST' && path.endsWith('/resources/account/import')) {
        probe.imports.push(JSON.parse(init.body));
        return new Promise(resolve=>{probe.hold=()=>resolve(Response.json({added:1,updated:0,warnings:[],modelSyncError:null}));});
      }
      if (init?.method && init.method!=='GET') {
        probe.forbidden.push([init.method,path]);
        return Promise.resolve(Response.json({error:'Blocked synthetic fixture operation'},{status:403}));
      }
      return fallback(input,init);
    };
    fixture.plugin.resources[0].canRefresh=false;
  });
  async function capability(add,canImport) {
    await page.evaluate(async ({add,canImport})=>{
      const resource=window.managerFixture.plugin.resources[0];
      resource.add=add?[{id:'synthetic-add',type:'oauth2.0',displayName:'Synthetic credential flow',description:null}]:[];
      resource.import=canImport?{displayName:'Synthetic import',description:null,accept:['.json'],multiple:true}:null;
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
    },{add,canImport});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  }
  const add=page.getByRole('button',{name:'添加账号',exact:true});
  const directImport=page.getByRole('button',{name:'批量导入',exact:true});
  const menu=page.getByRole('button',{name:'更多',exact:true});
  const menuImport=page.getByRole('menuitem',{name:'批量导入',exact:true});
  const manager=page.getByRole('button',{name:'账号管理',exact:true});
  await capability(false,true);
  if (await add.isVisible()){
    await add.click();
    const dialog=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
    await dialog.waitFor();
    const actions=await dialog.getByRole('button',{name:'开始登录',exact:true}).count();
    console.log('IMPORT-ONLY ADD DIALOG',JSON.stringify({actions,body:(await dialog.innerText()).slice(0,150)}));
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  }
  check(!await add.isVisible()&&await directImport.isVisible(),'Import-only plugin exposes the empty interactive Add route rather than its supported import action');
  check(await manager.isVisible(),'Import-only existing accounts no longer manageable');
  await menu.click();
  check(await menuImport.isVisible(),'Import-only plugin lost the existing More -> import route');
  await menu.press('Escape');
  const chooser=page.waitForEvent('filechooser');
  await directImport.click();
  const chosen=await chooser;
  const input=await chosen.element().evaluate(el=>({accept:el.accept,multiple:el.multiple}));
  check(JSON.stringify(input)===JSON.stringify({accept:'.json',multiple:true}),'Import capability file filter changed');
  await chosen.setFiles({name:'synthetic-capability.json',mimeType:'application/json',buffer:Buffer.from('{"fixture":true}')});
  await page.waitForFunction(()=>typeof window.capabilityProbe.hold==='function');
  check(await page.getByRole('button',{name:'正在导入…',exact:true}).isDisabled(),'Pending primary import allows duplicate submissions');
  await menu.click();
  check(await page.getByRole('menuitem',{name:'正在导入…',exact:true}).isDisabled(),'Existing menu import remains enabled during a primary import');
  await menu.press('Escape');
  await page.evaluate(()=>window.capabilityProbe.hold());
  await page.getByRole('status').filter({hasText:'导入完成：新增 1，更新 0'}).waitFor();
  await directImport.waitFor();
  check(await directImport.isEnabled(),'Import action not restored after success');

  await capability(true,true);
  await add.waitFor();
  check(!await directImport.isVisible(),'OAuth+import plugin unexpectedly changed its primary action');
  await menu.click(); await menuImport.waitFor(); await menu.press('Escape');
  await add.click();
  let dialog=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
  await dialog.getByText('Synthetic credential flow',{exact:true}).waitFor();
  check(await dialog.getByRole('button',{name:'开始登录',exact:true}).count()===1,'Supported interactive method missing');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await dialog.waitFor({state:'hidden'});

  await capability(true,false);
  await add.waitFor();
  await menu.click(); check(!await menuImport.isVisible(),'OAuth-only plugin offers unsupported import'); await menu.press('Escape');
  await capability(false,false);
  check(!await add.isVisible()&&!await directImport.isVisible()&&await manager.isVisible(),'Plugin without add/import still offers unsupported add or lost management');
  await capability(false,true);
  await page.evaluate(async()=>{
    const resource=window.managerFixture.plugin.resources[0];
    resource.resources=[]; resource.selection.resourceId=null;
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    await appStore.refreshPlugins();
  });
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check(await directImport.isVisible()&&!await add.isVisible()&&!await manager.isVisible(),'Empty import-only plugin lacks its only supported configuration action');
  const probe=await page.evaluate(()=>({imports:window.capabilityProbe.imports,forbidden:window.capabilityProbe.forbidden}));
  check(JSON.stringify(probe)===JSON.stringify({imports:[[{name:'synthetic-capability.json',content:'{"fixture":true}'}]],forbidden:[]}),
    'Unexpected synthetic fixture action: '+JSON.stringify(probe));
  return {passed:true,combinations:5,directImport:1,forbidden:0,realAccounts:0};
}
