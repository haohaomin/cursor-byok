// Actual ordinary channel editor, only validated synthetic failed POST/PUT replies.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const root=new URL('/__byok-api__/tests/browser/channels.html#/harness/cursor',page.url());
  const originalName='Synthetic error retry channel',channelId='fixture-retry-channel';
  const baseUrl='https://fixture.invalid/draft',fakeKey='fictional-retry-key-not-a-credential';
  const reason1='Synthetic first save failure '+('unbrokenfixturemessage'.repeat(70));
  const reason2='Synthetic replacement error for explicit retry';
  const localReason='渠道名称、地址和 API Key 不能为空';
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const cases=[];
  for(const mode of ['edit','create']){
    await page.setViewportSize({width:980,height:720});
    const url=new URL(root.href);url.searchParams.set('feedbackRetryCase',mode);
    await page.goto(url.href);await page.getByRole('link',{name:/^Cursor/}).waitFor();
    const planned=mode==='edit'
      ? [{method:'PUT',path:'/__byok-api__/api/channels/'+channelId,name:'Synthetic initial draft',reason:reason1},
         {method:'PUT',path:'/__byok-api__/api/channels/'+channelId,name:'Synthetic revised during pending',reason:reason2}]
      : [{method:'POST',path:'/__byok-api__/api/channels',name:'Synthetic new draft',reason:reason2}];
    await page.evaluate(({originalName,channelId,baseUrl,fakeKey,planned})=>{
      const fixture=window.channelFixture;
      fixture.catalog={selection:{mode:'all'},channels:[{id:channelId,name:originalName,type:'openai',
        base_url:'https://fixture.invalid/original',api_key:'fictional-original',use_full_url:false,openai_endpoint:'/v1/responses',
        custom_headers_enabled:false,custom_headers:{},sort_order:0,model_hashes:[],created_at_ms:1,updated_at_ms:1}]};
      const prior=window.fetch;
      const p=window.channelRetryAudit={writes:[],release:null,settled:[],forbidden:[],initial:JSON.stringify([fixture.catalog,fixture.models])};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
        if(method!=='GET'||url.origin!==location.origin){
          const expect=planned[p.writes.length];
          const body=init?.body?JSON.parse(String(init.body)):null;
          if(!expect||p.release||url.origin!==location.origin||method!==expect.method||url.pathname!==expect.path||
              body?.name!==expect.name||body?.base_url!==baseUrl||body?.api_key!==fakeKey||
              'saveError' in (body??{})||Object.keys(body.custom_headers??{}).length){
            p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Unexpected synthetic operation blocked'},{status:400}));
          }
          p.writes.push({method,name:body.name});
          return new Promise(resolve=>{p.release=()=>{p.release=null;p.settled.push(503);resolve(Response.json({message:expect.reason},{status:503}));};});
        }
        if(url.pathname==='/__byok-api__/api/settings/commit')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        return prior(input,init);
      };
    },{originalName,channelId,baseUrl,fakeKey,planned});
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refresh();});
    const open=()=>mode==='create'?page.getByRole('button',{name:'新建渠道',exact:true}).click():
      page.getByRole('button',{name:new RegExp('^'+originalName+' ·')}).locator('..').locator('..').getByRole('button',{name:'编辑渠道',exact:true}).click();
    await open();
    const dialog=page.getByRole('dialog',{name:mode==='edit'?'编辑渠道':'新建渠道',exact:true});
    const name=dialog.getByRole('textbox',{name:'渠道名称',exact:true});
    const key=dialog.getByRole('textbox',{name:/^API Key(?: 显示敏感内容)?$/});
    const address=dialog.getByRole('textbox',{name:'服务器地址',exact:true});
    const save=dialog.getByRole('button',{name:'保存',exact:true});
    const cancel=dialog.getByRole('button',{name:'取消',exact:true});
    const banner=dialog.getByRole('alert');
    const writes=()=>page.evaluate(()=>window.channelRetryAudit.writes.length);
    let localValidation=null,layout=null;
    if(mode==='create'){
      await save.press('Enter');
      await banner.filter({hasText:localReason}).waitFor();
      const toast=page.getByRole('status').filter({hasText:localReason});
      await toast.waitFor();await toast.waitFor({state:'detached',timeout:10000});
      localValidation={noNetwork:await writes()===0,visibleAfterToast:await banner.filter({hasText:localReason}).isVisible()};
      check(localValidation.noNetwork&&localValidation.visibleAfterToast,'Local invalid input did not retain useful feedback');
    }
    await name.fill(planned[0].name);await address.fill(baseUrl);await key.fill(fakeKey);
    let oldReason=mode==='create'?localReason:null;
    for(let index=0;index<planned.length;index++){
      await save.press('Enter');await page.waitForFunction(()=>typeof window.channelRetryAudit.release==='function');await frames();
      check(await cancel.isDisabled()&&await banner.count()===0,'Explicit retry must clear old error while pending');
      if(mode==='edit'&&index===0){
        // Actual editing remains allowed by the existing ordinary Modal. A late
        // failure must not replace current draft input with the submitted snapshot.
        await name.fill(planned[1].name);
      }
      await page.evaluate(()=>window.channelRetryAudit.release());
      await banner.filter({hasText:planned[index].reason}).waitFor();
      await save.waitFor();await frames();
      check(await save.isEnabled()&&await cancel.isEnabled(),'Failure must release pending lock');
      const expectedName=mode==='edit'?planned[1].name:planned[index].name;
      check(await name.inputValue()===expectedName&&await address.inputValue()===baseUrl&&await key.inputValue()===fakeKey,'Late failure discarded current draft');
      if(oldReason)check(!(await banner.innerText()).includes(oldReason),'Stale previous error remained after new failure');
      oldReason=planned[index].reason;
      if(mode==='edit'&&index===0){
        await page.setViewportSize({width:430,height:420});await frames();
        const geometry=await banner.evaluate(el=>({height:el.clientHeight,scrollHeight:el.scrollHeight,width:el.clientWidth,scrollWidth:el.scrollWidth,tabIndex:el.tabIndex}));
        const box=await save.boundingBox();
        await banner.focus();await page.keyboard.press('End');await page.waitForFunction(el=>el.scrollTop>0,await banner.elementHandle());
        layout={...geometry,keyboardScrollTop:await banner.evaluate(el=>el.scrollTop),saveInViewport:!!box&&box.x>=0&&box.y>=0&&box.x+box.width<=430&&box.y+box.height<=420};
        check(geometry.scrollHeight>geometry.height&&geometry.scrollWidth<=geometry.width+1&&layout.tabIndex===0&&layout.keyboardScrollTop>0&&layout.saveInViewport&&await save.isVisible(),'Long error clips actions or loses keyboard access: '+JSON.stringify(layout));
        await page.setViewportSize({width:980,height:720});await frames();
      }
    }
    await cancel.click();await dialog.waitFor({state:'hidden'});await open();
    await dialog.waitFor();
    const fresh={noError:await banner.count()===0,originalDraft:await name.inputValue()===(mode==='edit'?originalName:'')};
    await cancel.click();await dialog.waitFor({state:'hidden'});
    const final=await page.evaluate(()=>{const p=window.channelRetryAudit;return{writes:p.writes,settled:p.settled,forbidden:p.forbidden,configurationUnchanged:p.initial===JSON.stringify([window.channelFixture.catalog,window.channelFixture.models])}});
    check(fresh.noError&&fresh.originalDraft&&final.writes.length===planned.length&&final.settled.every(x=>x===503)&&!final.forbidden.length&&final.configurationUnchanged,'Session/fixture isolation failed: '+JSON.stringify({fresh,final}));
    cases.push({mode,localValidation,layout,fresh,final});
  }
  return {passed:true,cases,allRequestsSyntheticFailures:true};
}
