// Local real product UI, synthetic demo only; diagnose Home draft resurrection via browser history.
async page => {
 const origin=new URL(page.url()).origin;
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Local fixture only');
 const check=(ok,why)=>{if(!ok)throw Error(why)};
 const transport=[];
 await page.route('**/*',route=>{
  const r=route.request(),u=new URL(r.url());if(!['blob:','data:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(r.method())||u.pathname.startsWith('/__byok-api__/api/'))){transport.push([r.method(),u.pathname]);return route.abort()}return route.continue();
 });
 const results=[];
 for(const [width,height,delay] of [[1100,720,0],[820,558,650]]){
  const url=new URL('/__byok-api__/tests/browser/overview.html',origin);
  url.search='?rangeHistory='+delay;url.hash='/settings';
  await page.setViewportSize({width,height});await page.goto(url.href,{waitUntil:'domcontentloaded'});
  const settings=page.getByRole('button',{name:'界面语言',exact:true});await settings.waitFor();
  await page.evaluate(()=>{
   if(!window.overviewFixture||'__TAURI_INTERNALS__'in window)throw Error('Synthetic fixture required');
   const old=window.fetch;window.rangeHistoryProbe={queries:[],blocked:[]};
   window.fetch=(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
    if(u.origin!==location.origin||method!=='GET'){window.rangeHistoryProbe.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Synthetic mutation refused'},{status:403}))}
    if(u.pathname.endsWith('/api/overview')&&u.searchParams.has('start_ms'))window.rangeHistoryProbe.queries.push(u.search);
    return old(input,init);
   };
  });
  await page.getByRole('link',{name:'数据概览',exact:true}).click();await page.waitForURL(u=>u.hash==='#/');
  const trigger=width===1100?page.getByRole('button',{name:'自定义',exact:true}):page.getByRole('combobox',{name:'概览时间范围',exact:true});
  const dialog=page.getByRole('dialog',{name:'自定义概览筛选',exact:true});
  const fields=dialog.locator('input[type="text"]');const model=dialog.getByRole('button',{name:/^筛选项：模型/});
  const open=async()=>{if(width===1100)await trigger.click();else await trigger.selectOption('custom');await dialog.waitFor()};
  const setDraft=async()=>{await fields.nth(0).fill('2026-08-23 09:12:34');await fields.nth(1).fill('2026-08-23 10:23:45');await model.click();await page.getByRole('option',{name:'GPT-5.2',exact:true}).click();await page.keyboard.press('Escape');await dialog.waitFor()};
  const draft=()=>fields.evaluateAll(inputs=>inputs.map(el=>el.value));
  const audit=()=>page.evaluate(()=>window.rangeHistoryProbe);
  await open();await setDraft();const original=await draft();
  await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/settings');await settings.waitFor();
  check(!await dialog.isVisible(),'Range filter still visible on Settings');if(delay)await page.waitForTimeout(delay);
  await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/');await trigger.waitFor();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const resurrected=await dialog.isVisible(),retained=resurrected?await draft():null;
  if(resurrected){await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'})}
  await open();const fresh=await draft();check(fresh.join(',')!==original.join(',')&&await dialog.getByRole('button',{name:'筛选项：模型，全部',exact:true}).count()===1,'Fresh open restored canceled draft');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  const beforeApply=await audit();
  const hasDraftQuery=beforeApply.queries.some(q=>new URLSearchParams(q).get('model_hashes')?.includes('mock-gpt'));
  check(!hasDraftQuery,'Unapplied selection was queried');
  await open();await setDraft();check(await dialog.getByRole('button',{name:'应用',exact:true}).isEnabled(),'Valid draft cannot be applied');
  await dialog.getByRole('button',{name:'应用',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>window.rangeHistoryProbe.queries.some(q=>new URLSearchParams(q).get('model_hashes')?.includes('mock-gpt')));
  const afterApply=await audit();
  results.push({width,delay,resurrected,retained,fresh,blocked:afterApply.blocked,applyWorked:true});
 }
 const summary={passed:results.every(r=>!r.resurrected&&!r.blocked.length)&&!transport.length,results,transport};
 console.log('HOME RANGE HISTORY SYNTHETIC',JSON.stringify(summary));
 check(summary.passed,'Abandoned custom filter was resurrected via history');
 return summary;
}