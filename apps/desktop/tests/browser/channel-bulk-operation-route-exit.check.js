// Actual channel bulk-operation dialogs, entirely synthetic fixture. No
// confirmation/submit click and every non-GET request blocked.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const url=new URL('/__byok-api__/tests/browser/channels.html#/model-groups',page.url());
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const cases=[];
  for(const mode of ['move','reasoning']){
    const entry=new URL(url.href);entry.searchParams.set('bulkRouteCase',mode);
    await page.setViewportSize({width:980,height:720});
    await page.goto(entry.href,{waitUntil:'domcontentloaded'});
    await page.getByRole('link',{name:/^Cursor/}).waitFor();
    await page.evaluate(async()=>{
      const f=window.channelFixture;
      const original=f.models[0];
      f.models=[
        {...original,model_hash:'fixture-bulk-member',model_id:'fixture-bulk-member',display_name:'Synthetic bulk member',reasoning_effort:'low',sort_order:1,api_key:'fictional-no-credential',base_url:'http://127.0.0.1:9'},
        {...original,model_hash:'fixture-bulk-standalone',model_id:'fixture-bulk-standalone',display_name:'Synthetic standalone source',sort_order:2,api_key:'fictional-no-credential',base_url:'http://127.0.0.1:9'},
      ];
      f.catalog={selection:{mode:'all'},channels:[{id:'fixture-bulk-destination',name:'Synthetic bulk route target',type:'openai',base_url:'http://127.0.0.1:9',api_key:'fictional-no-credential',use_full_url:false,openai_endpoint:'/v1/responses',custom_headers_enabled:false,custom_headers:{},sort_order:0,model_hashes:['fixture-bulk-member'],created_at_ms:1,updated_at_ms:1}]};
      const originalFetch=window.fetch;
      window.bulkRouteAudit={forbidden:[]};
      window.fetch=(input,init)=>{
        const target=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
        if(method!=='GET'){
          window.bulkRouteAudit.forbidden.push([method,target.pathname]);
          return Promise.resolve(Response.json({message:'Read-only synthetic route probe blocked an operation'},{status:403}));
        }
        return originalFetch(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refresh();
    });
    const persisted=()=>page.evaluate(()=>({members:window.channelFixture.catalog.channels[0].model_hashes,
      models:window.channelFixture.models.map(m=>[m.model_hash,m.reasoning_effort]),events:window.channelFixture.events,forbidden:window.bulkRouteAudit.forbidden}));
    const before=await persisted();
    await page.getByRole('link',{name:/^Cursor/}).click();
    await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const title=mode==='move'?'移动模型':'批量设置推理强度';
    const dialog=page.getByRole('dialog',{name:title,exact:true});
    const submit=dialog.getByRole('button',{name:mode==='move'?'移动':'应用到全部成员',exact:true});
    const target=dialog.getByRole('button',{name:mode==='move'?'目标渠道':'推理强度',exact:true});
    const sources=dialog.getByRole('button',{name:/^筛选项：选择模型/});
    if(mode==='move'){
      await page.getByRole('button',{name:'更多',exact:true}).click();
      await page.getByRole('menuitem',{name:'移动模型',exact:true}).click();
      await dialog.waitFor();
      await sources.click();
      await page.getByRole('option',{name:'Synthetic standalone source',exact:true}).click();
      await page.keyboard.press('Escape');
      await target.click();await page.getByRole('option',{name:'Synthetic bulk route target',exact:true}).click();
    }else{
      const header=page.getByRole('button',{name:/^Synthetic bulk route target ·/}).locator('..').locator('..');
      await header.getByRole('button',{name:'推理强度',exact:true}).click();
      await dialog.waitFor();await target.click();
      await page.getByRole('option',{name:'high',exact:true}).click();
    }
    await frames();
    check(await submit.isEnabled(),'Intended unconfirmed batch fixture has no actionable draft');
    const draft=async()=>({target:await target.innerText(),sources:mode==='move'?await sources.getAttribute('aria-label'):null});
    const beforeDraft=await draft();
    check(mode==='move'?beforeDraft.target.includes('Synthetic bulk route target')&&beforeDraft.sources.includes('已选 1 项'):beforeDraft.target.includes('high'),'Intended draft not selected: '+JSON.stringify(beforeDraft));
    const snapshot=async()=>{
      await frames();
      const dom=await page.evaluate(()=>{
        const dialogs=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
        const visible=dialogs.filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none');
        return {hash:location.hash,count:dialogs.length,visible:visible.length,maskHit:visible.some(el=>el.parentElement?.contains(document.elementFromPoint(20,innerHeight/2))),focused:!!document.activeElement?.closest('[role="dialog"],[role="alertdialog"]')};
      });
      return {...dom,submitEnabled:await submit.isVisible()&&await submit.isEnabled()};
    };
    const opened=await snapshot();
    check(opened.visible===1&&opened.maskHit&&opened.focused&&opened.submitEnabled,'Actual dialog was not opened: '+JSON.stringify(opened));
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');const away=await snapshot();
    await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');
    await dialog.waitFor();await frames();const returned=await snapshot(),afterDraft=await draft();
    check(JSON.stringify(afterDraft)===JSON.stringify(beforeDraft),'Returning discarded or changed the unsubmitted batch draft');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'});
    const final=await persisted();
    check(JSON.stringify(final)===JSON.stringify(before)&&final.forbidden.length===0,'Unexpected synthetic mutation: '+JSON.stringify({before,final}));
    cases.push({mode,opened,away,returned,beforeDraft,afterDraft,final});
  }
  console.log('BULK ROUTE',JSON.stringify(cases));
  const invalid=cases.filter(c=>c.away.count||c.away.visible||c.away.maskHit||c.away.focused||c.away.submitEnabled||!c.returned.visible||!c.returned.submitEnabled);
  check(!invalid.length,'Inactive bulk-operation modal remains on another route: '+JSON.stringify(invalid));
  return {passed:true,cases,realOperations:0};
}
