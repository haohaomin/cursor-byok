async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const root=new URL('/__byok-api__/tests/browser/channels.html#/model-groups',page.url());
  const failure='Synthetic channel save rejected: fixture unavailable';
  const channelId='fixture-feedback-channel',originalName='Synthetic feedback channel';
  const draftName='Synthetic edited channel',baseUrl='https://fixture.invalid/draft';
  const fakeKey='fictional-channel-feedback-key-not-a-credential';
  const path='/__byok-api__/api/channels/'+channelId;
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const cases=[];
  for(const mode of ['same-page','hidden']){
    const start=new URL(root.href);start.searchParams.set('feedbackCase',mode);
    await page.goto(start.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:/^Cursor/}).waitFor();
    await page.evaluate(({failure,channelId,originalName,draftName,baseUrl,fakeKey,path})=>{
      const fixture=window.channelFixture;
      fixture.catalog={selection:{mode:'all'},channels:[{
        id:channelId,name:originalName,type:'openai',base_url:'https://fixture.invalid/original',
        api_key:'fictional-original',use_full_url:false,openai_endpoint:'/v1/responses',
        custom_headers_enabled:false,custom_headers:{},sort_order:0,model_hashes:[],
        created_at_ms:1,updated_at_ms:1
      }]};
      const prior=window.fetch;
      const p=window.channelFeedbackProbe={writes:[],settled:[],forbidden:[],release:null,initial:JSON.stringify([fixture.catalog,fixture.models])};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=String(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
        if(url.origin===location.origin&&method==='PUT'&&url.pathname===path){
          const body=JSON.parse(String(init.body));
          if(p.writes.length||body.name!==draftName||body.api_key!==fakeKey||body.base_url!==baseUrl){
            p.forbidden.push('unexpected fictional save');return Promise.resolve(Response.json({message:'Blocked synthetic unexpected save'},{status:400}));
          }
          p.writes.push({method,path:url.pathname});
          return new Promise(resolve=>{p.release=()=>{p.release=null;p.settled.push(503);resolve(Response.json({message:failure},{status:503}));};});
        }
        if(method!=='GET'||url.origin!==location.origin){
          p.forbidden.push(method+' '+url.origin+url.pathname);
          return Promise.resolve(Response.json({message:'Blocked unexpected transport or write'},{status:400}));
        }
        if(url.pathname==='/__byok-api__/api/settings/commit')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        return prior(input,init);
      };
    },{failure,channelId,originalName,draftName,baseUrl,fakeKey,path});
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refresh();});
    await page.getByRole('link',{name:/^Cursor/}).click({noWaitAfter:true});
    await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const open=()=>page.getByRole('button',{name:new RegExp('^'+originalName+' ·')}).locator('..').locator('..').getByRole('button',{name:'编辑渠道',exact:true}).click();
    await open();
    const dialog=page.getByRole('dialog',{name:'编辑渠道',exact:true});
    const name=dialog.getByRole('textbox',{name:'渠道名称',exact:true});
    const key=dialog.getByRole('textbox',{name:/^API Key(?: 显示敏感内容)?$/});
    const address=dialog.getByRole('textbox',{name:'服务器地址',exact:true});
    const save=dialog.getByRole('button',{name:'保存',exact:true});
    const cancel=dialog.getByRole('button',{name:'取消',exact:true});
    const toast=page.getByRole('status').filter({hasText:failure});
    const alert=dialog.getByRole('alert').filter({hasText:failure});
    const initialError=await alert.count();
    await name.fill(draftName);await address.fill(baseUrl);await key.fill(fakeKey);
    await save.press('Enter');
    await page.waitForFunction(()=>typeof window.channelFeedbackProbe.release==='function');
    check(await cancel.isDisabled(),'pending save did not lock Cancel');
    let away=null;
    if(mode==='hidden'){
      await page.goBack({waitUntil:'commit'});
      await page.waitForURL(u=>u.hash==='#/model-groups');
      await page.waitForTimeout(650);
      await frames();
      away={route:new URL(page.url()).hash,rawDialogs:await page.locator('[role="dialog"]').count(),
        visible:await dialog.isVisible(),keyInDocument:await page.locator('input').evaluateAll((nodes,fakeKey)=>nodes.some(n=>n.value===fakeKey),fakeKey)};
      check(!away.visible&&away.rawDialogs===0&&!away.keyInDocument,'hidden route control failed: '+JSON.stringify(away));
    }
    await page.evaluate(()=>window.channelFeedbackProbe.release());
    await page.waitForFunction(()=>window.channelFeedbackProbe.settled.join(',')==='503');
    await toast.waitFor({state:'visible',timeout:10000});
    const observedToast=await toast.textContent();
    const toastObservedAt=Date.now();
    await toast.waitFor({state:'detached',timeout:10000});
    const elapsedAfterObservation=Date.now()-toastObservedAt;
    await frames();
    const afterToast={toastCount:await toast.count(),bodyIncludesFailure:await page.locator('body').evaluate((body,failure)=>body.innerText.includes(failure),failure)};
    if(mode==='hidden'){
      check(afterToast.toastCount===0&&!afterToast.bodyIncludesFailure,'error leaked into inactive route after toast expired');
      await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');
      await dialog.waitFor({state:'visible'});await frames();
    }
    await dialog.waitFor();
    const returned={route:new URL(page.url()).hash,nameDraft:await name.inputValue()===draftName,
      addressDraft:await address.inputValue()===baseUrl,keyDraft:await key.inputValue()===fakeKey,
      saveEnabled:await save.isEnabled(),cancelEnabled:await cancel.isEnabled(),
      localAlertVisible:await alert.isVisible(),failureInDialogText:(await dialog.innerText()).includes(failure),
      failureAnywhere:(await page.locator('body').innerText()).includes(failure),toastCount:await toast.count()};
    check(initialError===0&&returned.nameDraft&&returned.addressDraft&&returned.keyDraft&&returned.saveEnabled&&returned.cancelEnabled,'draft/lock control failed: '+JSON.stringify(returned));
    check(returned.localAlertVisible&&returned.failureInDialogText&&returned.failureAnywhere&&returned.toastCount===0&&
      (mode==='hidden'||afterToast.bodyIncludesFailure),'The failed attempt must remain visible in its draft after the global toast expires: '+JSON.stringify({mode,afterToast,returned}));
    await cancel.click();await dialog.waitFor({state:'hidden'});
    await open();await dialog.waitFor();
    const fresh={originalName:await name.inputValue()===originalName,localErrorCount:await alert.count()};
    await cancel.click();await dialog.waitFor({state:'hidden'});
    const final=await page.evaluate(()=>{const p=window.channelFeedbackProbe;return{writes:p.writes,settled:p.settled,forbidden:p.forbidden,configurationUnchanged:p.initial===JSON.stringify([window.channelFixture.catalog,window.channelFixture.models])}});
    check(fresh.originalName&&fresh.localErrorCount===0&&final.writes.length===1&&final.settled.join(',')==='503'&&!final.forbidden.length&&final.configurationUnchanged,'scope/no-write control failed: '+JSON.stringify({fresh,final}));
    cases.push({mode,away,observedToast,elapsedAfterObservation,afterToast,returned,fresh,final});
  }
  return {passed:true,cases,missingDurableFeedback:cases.filter(c=>!c.returned.localAlertVisible&&!c.returned.failureInDialogText).map(c=>c.mode),scope:'Actual ordinary channel editor, exactly one intercepted fictional 503 per case, no success/retry/transport; real toast expiry observed, hidden route held past Activity transition'};
}
