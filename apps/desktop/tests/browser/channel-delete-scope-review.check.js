// Product UI, local synthetic fixture only. Every attempted DELETE is rejected.
async page => {
  const origin = new URL(page.url()).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Isolated loopback fixture required');
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const transport = [];
  await page.route('**/*', route => {
    const r = route.request(), u = new URL(r.url());
    if (!['data:', 'blob:'].includes(u.protocol) && (u.origin !== origin || !['GET','HEAD'].includes(r.method()) || u.pathname.startsWith('/__byok-api__/api/'))) {
      transport.push([r.method(), u.pathname]); return route.abort();
    }
    return route.continue();
  });
  const cases = [
    ['grow', [], ['A', 'B'], 'changed'],
    ['replace-same-count', ['A'], ['B'], 'changed'],
    ['remove-target', ['A'], null, 'changed'],
    ['reorder-only', ['A', 'B'], ['B', 'A'], 'stable'],
    ['unchanged', ['A'], ['A'], 'stable'],
    ['failed-read', ['A'], ['A', 'B'], 'unpublished'],
    ['another-window-added', [], ['B'], 'server'],
    ['another-window-replaced', ['A'], ['B'], 'server'],
    ['another-window-removed', ['A'], null, 'server'],
  ];
  const records = [];
  for (const [mode,before,after,expectation] of cases) {
    const id='inert-channel-review', name='Fictional review scope';
    const url=new URL('/__byok-api__/tests/browser/channels.html',origin);
    url.search='?locale=zh-CN&reviewProbe='+mode;
    url.hash='/model-groups';
    await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000});
    await page.setViewportSize({width:1100,height:860});
    await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).waitFor();
    await page.evaluate(async ({id,name,before,after,expectation}) => {
      if ('__TAURI_INTERNALS__' in window || !window.channelFixture) throw Error('Fictional web-only fixture required');
      const f=window.channelFixture, original=window.fetch, seed=f.models[0];
      const ids=chars=>chars.map(c=>'inert-review-'+c);
      f.models=['A','B'].map(c=>({...seed,model_hash:ids([c])[0],model_id:ids([c])[0],display_name:'Fictional review model '+c}));
      const channel={id,name,type:'openai',base_url:'https://fixture.invalid/channel',api_key:'fictional-not-credential',use_full_url:false,openai_endpoint:'/v1/responses',custom_headers_enabled:false,custom_headers:{},sort_order:0,created_at_ms:1,updated_at_ms:1};
      const snapshot=chars=>({selection:{mode:'all'},channels:chars===null?[]:[{...channel,model_hashes:ids(chars)}]});
      f.catalog=snapshot(before);
      const p=window.scopeReviewProbe={blocked:[],rejected:[],failedRead:false};
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
        if(u.origin===location.origin&&u.pathname==='/__byok-api__/api/channels/'+id&&method==='DELETE'&&!u.search){
          const body=JSON.parse(init.body);
          if(JSON.stringify(body)!==JSON.stringify({model_hashes:ids(before)})) p.blocked.push('wrong reviewed IDs');
          p.rejected.push(id);
          if(expectation==='server'){
            f.catalog=snapshot(after);
            return Promise.resolve(Response.json({code:'channel_members_changed',message:'Review expired'},{status:after===null?404:409}));
          }
          return Promise.resolve(Response.json({message:'Synthetic rejection; no state changed'},{status:409}));
        }
        if(u.origin!==location.origin||method!=='GET'){
          p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Forbidden in review'},{status:403}));
        }
        if(p.failedRead&&u.pathname==='/__byok-api__/api/channels')return Promise.resolve(Response.json({message:'Synthetic read failed'},{status:503}));
        return original(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refresh();
      p.publish=async(chars,failRead)=>{f.catalog=snapshot(chars);p.failedRead=failRead;await appStore.refresh();p.failedRead=false;};
      p.snapshot=()=>appStore.getSnapshot().modelChannels.channels.find(c=>c.id===id)?.model_hashes.map(x=>x.slice(-1))??null;
    },{id,name,before,after,expectation});
    await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).click();
    await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const header=n=>page.getByRole('button',{name:name+' · '+n,exact:true});
    const opener=n=>header(n).locator('../..').getByRole('button',{name:'删除渠道',exact:true});
    const dialog=page.getByRole('alertdialog',{name:'删除渠道',exact:true});
    const confirm=dialog.getByRole('button',{name:'删除',exact:true});
    await opener(before.length).click();await dialog.waitFor();
    check((await dialog.innerText()).includes(before.length+' 个模型'),'initial review scope incorrect');
    check(await page.evaluate(()=>window.scopeReviewProbe.rejected.length===0),'unexpected early attempt');
    if(expectation!=='server')await page.evaluate(async({after,failRead})=>window.scopeReviewProbe.publish(after,failRead),{after,failRead:expectation==='unpublished'});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const snapshot=await page.evaluate(()=>window.scopeReviewProbe.snapshot());
    const displayed=['unpublished','server'].includes(expectation)?before:after;
    check(JSON.stringify(snapshot)===JSON.stringify(displayed),'wrong published state: '+JSON.stringify({mode,snapshot}));
    const visible=await dialog.isVisible(), reviewText=visible?await dialog.innerText():null;
    const canSubmit=visible&&await confirm.isEnabled();
    if(canSubmit){
      await confirm.click();
      await page.waitForFunction(()=>window.scopeReviewProbe.rejected.length===1);
      await page.waitForFunction(async()=>!(await import('/__byok-api__/src/shared/store/appStore.ts')).appStore.getSnapshot().cursorBusy);
    }
    if(expectation==='server'){
      await dialog.waitFor({state:'hidden'});
      await page.getByText('模型配置已发生变化，请刷新后重试',{exact:true}).first().waitFor();
    }else if(await dialog.isVisible()){await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'});}
    let fresh=null;
    const latest=expectation==='server'?after:displayed;
    if(latest!==null){
      await opener(latest.length).click();await dialog.waitFor();
      fresh=await confirm.isEnabled()&&(await dialog.innerText()).includes(latest.length+' 个模型');
      await dialog.getByRole('button',{name:'取消',exact:true}).click();
    }
    const audit=await page.evaluate(()=>({rejected:window.scopeReviewProbe.rejected,blocked:window.scopeReviewProbe.blocked,now:window.scopeReviewProbe.snapshot()}));
    const pass=(expectation==='changed'?!canSubmit&&audit.rejected.length===0:canSubmit&&audit.rejected.length===1)&&!audit.blocked.length&&JSON.stringify(audit.now)===JSON.stringify(latest)&&(latest===null||fresh===true);
    records.push({mode,expectation,before,after,snapshot,visible,canSubmit,reviewText,fresh,audit,pass});
  }
  const summary={passed:records.every(r=>r.pass)&&!transport.length,tests:records.length,accepted:records.filter(r=>r.pass).length,records,transport};
  console.log('SYNTHETIC CHANNEL SCOPE REVIEW',JSON.stringify(summary));
  check(summary.passed,'Stale scope still confirmable: '+records.filter(r=>!r.pass).map(r=>r.mode).join(', '));
  return summary;
}
