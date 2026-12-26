async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/legacy-import-review.html#/harness/cursor',page.url());
  const dialog=page.getByRole('alertdialog',{name:'确认导入旧版模型配置',exact:true});
  const confirm=dialog.getByRole('button',{name:'确认导入',exact:true});
  const cancel=dialog.getByRole('button',{name:'取消',exact:true});
  const source=page.getByText('Synthetic source location (no file)',{exact:true});
  const settings=page.getByRole('link',{name:'系统设置',exact:true});
  const cursor=page.getByRole('link',{name:/^Cursor/});
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const read=()=>page.evaluate(()=>{const p=window.legacyRouteProbe;return{reads:p.reads,posts:p.posts,settled:p.settled,forbidden:p.forbidden};});
  const nav=async(link,hash)=>{await link.click({noWaitAfter:true});await page.waitForURL(u=>u.hash===hash);await frames();};
  const back=async(hash)=>{
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash===hash);await frames();
    await (hash==='#/settings'?settings:cursor).focus();await page.keyboard.press('Tab');
    return {visible:await dialog.isVisible(),sourceDom:await source.count(),confirmEnabled:await confirm.isVisible()&&await confirm.isEnabled(),trapped:await page.evaluate(()=>!!document.activeElement?.closest('[role="alertdialog"]')),route:new URL(page.url()).hash};
  };
  const forward=async(hash)=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash===hash);await frames();};
  const cases=[];
  for(const mode of ['settings-preview','cursor-preview','pending-success','pending-failure']){
    const entry=new URL(root.href);entry.searchParams.set('legacyRouteCase',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await cursor.waitFor({timeout:120000});
    await page.evaluate(mode=>{
      const prior=window.fetch;
      const p=window.legacyRouteProbe={reads:[],posts:[],settled:[],forbidden:[],release:null,hold:mode.startsWith('pending')};
      const ticket=()=> 'synthetic-ticket-'+p.reads.length;
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/models/import-v0049'&&method==='GET'){
          p.reads.push(init?.cache);
          return Promise.resolve(Response.json({source:'Synthetic source location (no file)',preview_ticket:ticket(),total:1,new_models:1,existing_models:0,
            models:[{row_id:0,model_id:'synthetic-placeholder',type:'openai',display_name:'Synthetic model preview '+p.reads.length,existing:false}]}));
        }
        if(url.pathname==='/__byok-api__/api/models/import-v0049/confirm'&&method==='POST'){
          const body=JSON.parse(String(init.body));
          p.posts.push(body.preview_ticket);
          if(body.preview_ticket!==ticket()){p.forbidden.push('stale fake ticket');return Promise.resolve(Response.json({message:'Fixture rejects stale ticket'},{status:409}));}
          const fail=mode==='pending-failure'&&p.posts.length===1;
          const response=()=>{p.settled.push(fail?503:200);return fail?Response.json({message:'Synthetic inactive import refusal'},{status:503}):Response.json({imported:1,skipped:0,total:1});};
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(response());};});}
          return Promise.resolve(response());
        }
        if(method==='GET'&&(url.pathname==='/__byok-api__/api/models'||url.pathname==='/__byok-api__/api/plugins'))return Promise.resolve(Response.json([]));
        if(method==='GET'&&url.pathname==='/__byok-api__/api/settings/commit')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks all real/non-import actions'},{status:400}));}
        return prior(input,init);
      };
    },mode);
    // Only read synthetic endpoints via the actual global refresh, to expose
    // the Cursor empty-model gate without removing any real model.
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refresh();});
    await nav(settings,'#/settings');
    const isCursor=mode==='cursor-preview';
    if(isCursor)await nav(cursor,'#/harness/cursor');
    const activeHash=isCursor?'#/harness/cursor':'#/settings',inactiveHash=isCursor?'#/settings':'#/harness/cursor';
    const open=page.getByRole('button',{name:isCursor?'导入旧版配置':'查看并导入',exact:true});
    await open.click();await dialog.getByText('Synthetic model preview 1',{exact:true}).waitFor();
    if(mode.startsWith('pending')){
      await confirm.click({noWaitAfter:true});await page.waitForFunction(()=>typeof window.legacyRouteProbe.release==='function');
    }
    const inactive=await back(inactiveHash);
    let staleAfterReturn=false,pendingProgress=false;
    if(mode==='pending-success'){
      await forward(activeHash);
      pendingProgress=await dialog.isVisible()&&await cancel.isDisabled()&&await open.isDisabled();
      await page.evaluate(()=>window.legacyRouteProbe.release());
      await dialog.waitFor({state:'hidden'});
      await open.locator('xpath=self::button[not(@disabled)]').waitFor();
    }else{
      if(mode==='pending-failure'){
        await page.evaluate(()=>window.legacyRouteProbe.release());await page.waitForFunction(()=>window.legacyRouteProbe.settled.length===1);await frames();
      }
      await forward(activeHash);
      staleAfterReturn=await dialog.isVisible();
      // Do not confirm any review carried over from the previous page.
      if(staleAfterReturn){await cancel.click();await dialog.waitFor({state:'hidden'});}
      await open.click();await dialog.getByText('Synthetic model preview 2',{exact:true}).waitFor();
      if(mode==='pending-failure'){await confirm.click();await dialog.waitFor({state:'hidden'});}
      else{await cancel.click();await dialog.waitFor({state:'hidden'});}
    }
    const final=await read();
    check(!final.forbidden.length&&final.reads.every(r=>r==='no-store')&&final.posts.length===(mode.endsWith('preview')?0:mode==='pending-success'?1:2),'unexpected synthetic request: '+JSON.stringify(final));
    if(mode==='pending-failure')check(final.posts.join()==='synthetic-ticket-1,synthetic-ticket-2'&&final.settled.join()==='503,200','retry must use a new reviewed ticket');
    cases.push({mode,inactive,staleAfterReturn,pendingProgress,final});
  }
  check(cases.every(c=>!c.inactive.visible&&c.inactive.sourceDom===0&&!c.inactive.confirmEnabled&&!c.inactive.trapped&&!c.staleAfterReturn)&&cases.find(c=>c.mode==='pending-success').pendingProgress,
    'Inactive import preview retained source DOM/action or stale review: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real two route hosts and browser history, fabricated source/opaque tickets only; every import POST synthetic, no file or real model'};
}
