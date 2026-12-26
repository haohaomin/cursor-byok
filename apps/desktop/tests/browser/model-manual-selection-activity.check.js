async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/model-json-drafts.html?manualBatchActivity=fixture#/model-groups',page.url());
  const key='fictional-batch-activity-not-a-credential',sourceA='https://fixture.invalid/catalog-a',sourceB='https://fixture.invalid/catalog-b';
  const initial=['route-keep','route-drop','route-other'];
  const editor=page.getByRole('dialog',{name:'添加模型',exact:true});
  const discover=editor.getByRole('button',{name:'获取模型',exact:true});
  const picker=editor.getByRole('button',{name:/^筛选项：选择要添加的模型/});
  const list=page.getByRole('listbox',{name:'选择要添加的模型'});
  const batch=editor.getByRole('button',{name:/^批量添加 \d+ 个模型$/});
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.goto(root.href);await page.setViewportSize({width:980,height:720});
  await page.getByRole('link',{name:/^Cursor/}).waitFor({timeout:120000});
  await page.evaluate(({key,sourceA,sourceB,initial})=>{
    const previous=window.fetch;
    const p=window.manualBatchActivity={catalog:initial,discoveries:[],forbidden:[]};
    window.fetch=(input,init)=>{
      const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method??'GET';
      if(url.pathname==='/__byok-api__/api/models/discover'&&method==='POST'){
        const body=JSON.parse(String(init.body));
        if(body.api_key!==key||![sourceA,sourceB].includes(body.base_url)){p.forbidden.push('unknown synthetic discovery');return Promise.resolve(Response.json({message:'Fixture blocked discovery'},{status:400}));}
        p.discoveries.push(body.base_url);return Promise.resolve(Response.json({models:p.catalog}));
      }
      if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='GET')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
      if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'All other requests blocked'},{status:400}));}
      return previous(input,init);
    };
  },{key,sourceA,sourceB,initial});
  await page.getByRole('link',{name:/^Cursor/}).click({noWaitAfter:true});await page.waitForURL(u=>u.hash==='#/harness/cursor');
  await page.getByRole('button',{name:'添加模型',exact:true}).click();
  const address=editor.getByPlaceholder('https://api.openai.com',{exact:true});
  await address.fill(sourceA);await editor.getByPlaceholder('sk-xxxxxx',{exact:true}).fill(key);
  let reads=0;
  const refresh=async catalog=>{
    await page.evaluate(catalog=>{window.manualBatchActivity.catalog=catalog;},catalog);
    await discover.press('Enter');reads++;
    await page.waitForFunction(reads=>window.manualBatchActivity.discoveries.length===reads,reads);
    if(catalog.length){
      const combo=editor.getByRole('combobox',{expanded:true});await combo.waitFor();await combo.press('Escape');
      await batch.waitFor();
    } else await batch.waitFor({state:'hidden'});
  };
  const inspect=async catalog=>{
    const count=Number((await batch.innerText()).match(/\d+/)[0]);
    await picker.press('Enter');await list.waitFor();
    const ids=[];for(const id of catalog)if(await list.getByRole('option',{name:id,exact:true}).getAttribute('aria-selected')==='true')ids.push(id);
    await picker.press('Enter');await list.waitFor({state:'hidden'});
    return {count,ids};
  };
  const wantOne=async catalog=>{
    await picker.press('Enter');await list.waitFor();
    for(const id of catalog){const option=list.getByRole('option',{name:id,exact:true});const selected=await option.getAttribute('aria-selected')==='true';if(selected!==(id==='route-keep'))await option.click();}
    await picker.press('Enter');await list.waitFor({state:'hidden'});
  };
  await refresh(initial);await wantOne(initial);
  const before=await inspect(initial);check(before.count===1&&before.ids.join()==='route-keep','manual-selection positive control failed');
  await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');await editor.waitFor({state:'hidden'});await frame();
  await page.waitForTimeout(600);await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');await editor.waitFor();await frame();
  const returned=await inspect(initial);
  // Keep the remainder a genuine source-change positive control even when
  // the old implementation had wrongly reselected every model on return.
  await wantOne(initial);
  const reordered=['route-other','route-keep','route-new'];await refresh(reordered);const sameSource=await inspect(reordered);
  await refresh([]);const restoredCatalog=['route-new','route-keep'];await refresh(restoredCatalog);const restored=await inspect(restoredCatalog);
  await address.fill(sourceB);const newCatalog=['fresh-a','fresh-b'];await refresh(newCatalog);const changedSource=await inspect(newCatalog);
  await editor.getByRole('button',{name:'取消',exact:true}).click();await editor.waitFor({state:'hidden'});
  const requests=await page.evaluate(()=>({discoveries:window.manualBatchActivity.discoveries,forbidden:window.manualBatchActivity.forbidden}));
  const result={before,returned,sameSource,restored,changedSource,requests};
  check(sameSource.count===1&&sameSource.ids.join()==='route-keep'&&restored.count===1&&restored.ids.join()==='route-keep','same-source catalog/empty positive control changed: '+JSON.stringify(result));
  check(changedSource.count===2&&changedSource.ids.join()==='fresh-a,fresh-b'&&requests.discoveries.join()===Array(4).fill(sourceA).concat(sourceB).join()&&!requests.forbidden.length,'new source reset or synthetic request control failed: '+JSON.stringify(result));
  check(returned.count===1&&returned.ids.join()==='route-keep','Returning from a hidden Activity silently opted the other model IDs back in: '+JSON.stringify(result));
  return {passed:true,...result,scope:'Actual keyboard and pointer model selection, cached Activity Back/Forward, entirely fabricated catalog; only synthetic discovery, zero save/batch/provider requests'};
}
