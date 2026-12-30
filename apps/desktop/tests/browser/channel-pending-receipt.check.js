// Actual Channel editor with controlled fictional receipts. No real writes, no DELETE.
async page => {
 const origin=new URL(page.url()).origin;
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Use loopback fixture only');
 const check=(ok,why)=>{if(!ok)throw Error(why)};
 const transport=[];
 await page.route('**/*',route=>{
  const r=route.request(),u=new URL(r.url());
  if(!['blob:','data:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(r.method())||u.pathname.startsWith('/__byok-api__/api/'))){transport.push([r.method(),u.pathname]);return route.abort()}
  return route.continue();
 });
 const results=[];
 for(const mode of ['late-edit-success','late-create-success','late-create-read-failure','late-edit-read-failure','late-header-only-read-failure','ordinary-success','late-edit-failure','ordinary-create-format','late-header-only-valid','late-header-only-invalid','late-create-invalid-disable']){
  const disableAfter=mode==='late-create-invalid-disable',isCreate=mode.startsWith('late-create-')||mode==='ordinary-create-format',late=mode.startsWith('late-'),fails=mode==='late-edit-failure',headerOnly=mode.startsWith('late-header-only-')||disableAfter,invalid=mode==='late-header-only-invalid'||disableAfter;
  const readFailure=mode.endsWith('-read-failure');
  const id='fictional-channel-receipt',originalName='Original synthetic receipt channel';
  const firstName='Submitted fictional change',lateName=headerOnly?firstName:'Later fictional edit';
  const firstUrl='https://fixture.invalid/submitted',lateUrl=headerOnly?firstUrl:'https://fixture.invalid/later',key='synthetic-only-not-a-key';
  const firstHeader='submitted-fictional-header',lateHeader='later-fictional-header',invalidMarker='later-malformed-fictional-header';
  const url=new URL('/__byok-api__/tests/browser/channels.html',origin);url.search='?locale=zh-CN&channelPendingReceipt='+mode;url.hash='/model-groups';
  await page.goto(url.href,{waitUntil:'domcontentloaded'});await page.setViewportSize({width:1100,height:900});
  await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).waitFor();
  await page.evaluate(async ({isCreate,mode,fails,id,originalName,firstName,lateName,firstUrl,lateUrl,key,firstHeader,lateHeader,disableAfter})=>{
   if(!window.channelFixture||'__TAURI_INTERNALS__'in window)throw Error('Fictional web-only fixture required');
   const f=window.channelFixture,original=window.fetch,p=window.channelPendingReceipt={attempts:[],blocked:[],release:null,failedReads:0};
   const seed={id,name:originalName,type:'openai',base_url:'https://fixture.invalid/original',api_key:key,use_full_url:false,openai_endpoint:'/v1/responses',custom_headers_enabled:false,custom_headers:{},model_hashes:[],sort_order:0,created_at_ms:1,updated_at_ms:1};
   f.catalog={selection:{mode:'all'},channels:isCreate?[]:[seed]};
   const planned=[{method:isCreate?'POST':'PUT',name:firstName,base:firstUrl,header:firstHeader,enabled:true,status:fails?503:isCreate?201:200},...(!mode.startsWith('late-')?[]:[{method:'PUT',name:lateName,base:lateUrl,header:disableAfter?firstHeader:lateHeader,enabled:!disableAfter,status:200}])];
   window.fetch=(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
    if(u.origin===location.origin&&method!=='GET'){
     const step=planned[p.attempts.length],expected='/__byok-api__/api/channels'+(method==='PUT'?'/'+id:'');
     let body;try{body=JSON.parse(String(init?.body))}catch{}
     const emptyFallback=disableAfter&&p.attempts.length===1&&JSON.stringify(body?.custom_headers)==='{}';
     if(!step||method!==step.method||u.pathname!==expected||u.search||body?.name!==step.name||body?.base_url!==step.base||body?.api_key!==key||body?.type!=='openai'||body?.openai_endpoint!=='/v1/responses'||body?.custom_headers_enabled!==step.enabled||(!emptyFallback&&JSON.stringify(body?.custom_headers)!==JSON.stringify({'x-fixture-label':step.header}))){
      p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Unexpected synthetic write blocked'},{status:403}));
     }
     p.attempts.push({method,id:method==='PUT'?id:null,name:body.name,base:body.base_url,header:body.custom_headers['x-fixture-label']??null,enabled:body.custom_headers_enabled,status:null});
     return new Promise(resolve=>{p.release=()=>{p.release=null;p.attempts.at(-1).status=emptyFallback?409:step.status;
      if(emptyFallback){resolve(Response.json({message:'Synthetic rejected stale empty fallback map'},{status:409}));return}
      if(step.status===503){resolve(Response.json({message:'Synthetic delayed rejection'},{status:503}));return}
      const saved={...seed,...body,id,updated_at_ms:2+p.attempts.length}; f.catalog.channels=[saved];
      resolve(Response.json(saved,{status:step.status}));
     }});
    }
    if(u.origin!==location.origin){p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'External blocked'},{status:403}))}
    if(mode.endsWith('-read-failure')&&u.pathname==='/__byok-api__/api/channels'&&p.attempts.length===1&&p.attempts[0].status&&!p.failedReads){
     p.failedReads++;
     return Promise.resolve(Response.json({message:'Synthetic catalog read failed after a committed write'},{status:503}));
    }
    if(u.pathname==='/__byok-api__/api/settings/commit')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
    return original(input,init);
   };
   const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
   await appStore.refresh();
   p.snapshot=()=>({failedReads:p.failedReads,attempts:structuredClone(p.attempts),blocked:structuredClone(p.blocked),channels:f.catalog.channels.map(c=>({id:c.id,name:c.name,base:c.base_url,header:c.custom_headers['x-fixture-label']??null,enabled:c.custom_headers_enabled})),busy:appStore.getSnapshot().cursorBusy,shown:appStore.getSnapshot().modelChannels.channels.map(c=>({id:c.id,name:c.name,base:c.base_url,header:c.custom_headers['x-fixture-label']??null}))});
  },{isCreate,mode,fails,id,originalName,firstName,lateName,firstUrl,lateUrl,key,firstHeader,lateHeader,disableAfter});
  await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).click();await page.waitForURL(u=>u.hash==='#/harness/cursor');
  const openExisting=label=>page.getByRole('button',{name:label+' · 0',exact:true}).locator('../..').getByRole('button',{name:'编辑渠道',exact:true}).click();
  if(isCreate)await page.getByRole('button',{name:'新建渠道',exact:true}).click();else await openExisting(originalName);
  const dialog=page.getByRole('dialog',{name:/^(编辑渠道|新建渠道)$/});
  const name=dialog.getByRole('textbox',{name:'渠道名称',exact:true}),address=dialog.getByRole('textbox',{name:'服务器地址',exact:true}),secret=dialog.getByRole('textbox',{name:/^API Key(?: 显示敏感内容)?$/});
  const save=dialog.getByRole('button',{name:'保存',exact:true}),cancel=dialog.getByRole('button',{name:'取消',exact:true});
  const snapshot=()=>page.evaluate(()=>window.channelPendingReceipt.snapshot()),settle=async()=>{
   await page.evaluate(()=>window.channelPendingReceipt.release());
   await page.waitForFunction(()=>!window.channelPendingReceipt.snapshot().busy);
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  const headerToggle=dialog.getByRole('checkbox',{name:'自定义 Headers',exact:true});
  const lines=dialog.locator('.monaco-editor .view-lines');
  const hasHeader=async marker=>(await lines.textContent()??'').includes(marker);
  const typeHeader=async (marker,{blur=true,malformed=false}={})=>{await lines.waitFor();await lines.click();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.press('Backspace');await page.keyboard.insertText(malformed?'{ '+marker:JSON.stringify({'x-fixture-label':marker}));await page.waitForFunction(marker=>document.querySelector('.monaco-editor .view-lines')?.textContent.includes(marker),marker);if(blur)await name.focus()};
  await dialog.waitFor();await name.fill(firstName);await address.fill(firstUrl);await secret.fill(key);if(!await headerToggle.isChecked())await headerToggle.press('Space');await typeHeader(firstHeader,{blur:mode!=='ordinary-create-format'});
  await save.click();await page.waitForFunction(()=>typeof window.channelPendingReceipt.release==='function');
  check(await cancel.isDisabled(),'Pending footer must be locked');
  if(late){
   check(await name.isEditable()&&await address.isEditable(),'Current ordinary channel editor does not accept late edits');
   if(!headerOnly){await name.fill(lateName);await address.fill(lateUrl)}
   await typeHeader(invalid?invalidMarker:lateHeader,{malformed:invalid});
   check(await name.inputValue()===lateName&&await address.inputValue()===lateUrl&&await hasHeader(invalid?invalidMarker:lateHeader),'Input or Headers were not accepted while pending');
   if(invalid){let malformed=false;try{JSON.parse((await lines.textContent()).replaceAll('\u00a0',' '))}catch{malformed=true}check(malformed,'Real Monaco input was auto-corrected, not a malformed draft')}
  }
  await settle();const first=await snapshot();
  check(first.attempts.length===1&&first.attempts[0].status===(fails?503:isCreate?201:200),'Expected first fictional receipt was not consumed');
  check(first.failedReads===(readFailure?1:0),'Expected failed catalog refresh after the first write');
  if(readFailure)check(isCreate?first.shown.length===0:first.shown[0]?.name===originalName,'Expected the previous catalog to survive a failed read');
  const open=await dialog.isVisible();
  const retained=open?{name:await name.inputValue(),base:await address.inputValue(),headerLate:await hasHeader(invalid?invalidMarker:lateHeader),editing:await page.getByRole('dialog',{name:'编辑渠道',exact:true}).count()===1,saveEnabled:await save.isEnabled()}:null;
  let retry=null,discarded=null,validation=null,staleFallback=null;
  if(late&&open&&retained.name===lateName&&retained.base===lateUrl&&retained.headerLate&&retained.editing&&retained.saveEnabled){
   if(readFailure){
    await name.fill(lateName+' temporary');await name.fill(lateName);
    check(await save.isEnabled()&&await address.inputValue()===lateUrl&&await hasHeader(lateHeader),'Input after a failed refresh used the pre-save catalog');
   }
   if(mode==='late-edit-read-failure'){
    const refreshName=value=>page.evaluate(async value=>{
     window.channelFixture.catalog.channels[0].name=value;
     const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
     await appStore.refresh();
    },value);
    await refreshName('Concurrent synthetic rename');
    await dialog.getByRole('alert').waitFor();
    check(await save.isDisabled()&&await name.inputValue()===lateName&&(await snapshot()).attempts.length===1,'A later successful read must still expose a real conflict');
    await refreshName(firstName);
    await dialog.getByRole('alert').waitFor({state:'hidden'});
    check(await save.isEnabled()&&await name.inputValue()===lateName,'Resolved conflict must restore explicit retry');
   }
   if(invalid){
    await save.click();await dialog.getByRole('alert').getByText('自定义 Headers 必须是有效 JSON',{exact:true}).waitFor();
    validation={noNewWrite:(await snapshot()).attempts.length===1,rawRetained:await hasHeader(invalidMarker),saveEnabled:await save.isEnabled()};
    check(validation.noNewWrite&&validation.rawRetained&&validation.saveEnabled,'Invalid later header must remain editable and block retry without writing');
    if(disableAfter){await headerToggle.press('Space');await lines.waitFor({state:'hidden'});check(!await headerToggle.isChecked(),'Could not disable malformed headers in the retained draft')}
    else await typeHeader(lateHeader);
   }
   await save.click();await page.waitForFunction(()=>typeof window.channelPendingReceipt.release==='function');await settle();
   const second=await snapshot();
   if(disableAfter&&second.attempts[1]?.status===409){
    staleFallback={second:second.attempts[1],saved:second.channels[0]};await cancel.click();await dialog.waitFor({state:'hidden'});
   }else{
    await dialog.waitFor({state:'hidden'});retry=await snapshot();
    check(retry.attempts.length===2&&retry.attempts[1].method==='PUT'&&retry.attempts[1].id===id&&retry.attempts[1].status===200&&retry.channels.length===1&&retry.channels[0].name===lateName&&retry.channels[0].base===lateUrl&&retry.channels[0].header===(disableAfter?firstHeader:lateHeader)&&retry.channels[0].enabled===!disableAfter,'Explicit retry did not save later draft to same channel, or duplicated create');
   }
  }else if(late&&!open){
   check(first.channels.length===1&&first.channels[0].name===firstName,'Unexpected baseline successful receipt');await openExisting(firstName);
   await lines.waitFor();discarded={name:await name.inputValue(),base:await address.inputValue(),headerFirst:await hasHeader(firstHeader)};await cancel.click();
  }else if(open){await cancel.click();await dialog.waitFor({state:'hidden'})}
  const final=await snapshot(),pass=(late?!!retry:!open&&first.channels.length===1&&first.channels[0].name===firstName&&first.channels[0].header===firstHeader)&&!final.blocked.length;
  results.push({mode,open,retained,first,retry,discarded,validation,staleFallback,final,pass});
 }
 const summary={passed:results.every(r=>r.pass)&&!transport.length,accepted:results.filter(r=>r.pass).length,results,transport};
 console.log('CHANNEL PENDING RECEIPT SYNTHETIC',JSON.stringify(summary));
 return summary;
}
