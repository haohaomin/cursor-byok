// Actual Cursor model order controls, only synthetic reorder receipts. No real mutations.
async page => {
 const origin=new URL(page.url()).origin;
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Local synthetic fixture required');
 const check=(ok,why)=>{if(!ok)throw Error(why)};
 const transport=[];
 await page.route('**/*',route=>{
  const r=route.request(),u=new URL(r.url());
  if(!['blob:','data:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(r.method())||u.pathname.startsWith('/__byok-api__/api/'))){transport.push([r.method(),u.pathname]);return route.abort()}
  return route.continue();
 });
 const url=new URL('/__byok-api__/tests/browser/channels.html',origin);
 url.search='?locale=zh-CN&reorderReceiptProbe=1';url.hash='/model-groups';
 await page.goto(url.href,{waitUntil:'domcontentloaded'});await page.setViewportSize({width:1100,height:900});
 await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).waitFor();
 await page.evaluate(async()=>{
  if(!window.channelFixture||'__TAURI_INTERNALS__'in window)throw Error('Fictional web-only fixture required');
  const f=window.channelFixture,seed=f.models[0],old=window.fetch;
  const identities=['A','B','C'];
  f.models=identities.map((c,i)=>({...seed,model_hash:'fixture-reorder-'+c,model_id:'fixture-reorder-'+c,display_name:'Receipt order '+c,sort_order:i+1,base_url:'https://fixture.invalid/models',api_key:'fictional-not-credential'}));
  f.catalog={selection:{mode:'all'},channels:[]};
  const p=window.orderReceiptProbe={hold:false,release:null,oldRead:null,attempts:[],blocked:[],reject:false};
  const order=items=>items.map(m=>m.model_hash.slice(-1));
  const reorder=ids=>ids.map((id,i)=>({...f.models.find(m=>m.model_hash===id),sort_order:i+1}));
  window.fetch=(input,init)=>{
   const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
   if(u.origin===location.origin&&method==='GET'&&u.pathname==='/__byok-api__/api/models'&&p.hold){
    p.hold=false;const captured=structuredClone(f.models);
    return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(Response.json(captured))}});
   }
   if(u.origin===location.origin&&method==='PUT'&&u.pathname==='/__byok-api__/api/models/order'&&!u.search){
    const ids=JSON.parse(String(init?.body)).model_hashes;
    if(!Array.isArray(ids)||ids.length!==3||new Set(ids).size!==3||ids.some(id=>!f.models.some(m=>m.model_hash===id))){
     p.blocked.push(['invalid reorder',ids]);return Promise.resolve(Response.json({message:'Synthetic invalid order'},{status:400}));
    }
    p.attempts.push({order:ids.map(id=>id.slice(-1)),status:p.reject?503:200});
    if(p.reject)return Promise.resolve(Response.json({message:'Synthetic reorder rejected'},{status:503}));
    f.models=reorder(ids);return Promise.resolve(Response.json(f.models));
   }
   if(u.origin!==location.origin||method!=='GET'){
    p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Forbidden in reorder probe'},{status:403}));
   }
   return old(input,init);
  };
  const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
  await appStore.refresh();
  p.startOldRead=()=>{p.hold=true;p.oldRead=appStore.refresh()};
  p.settleOld=async()=>{if(!p.release)throw Error('No held old read');p.release();await p.oldRead};
  p.publish=async ids=>{f.models=reorder(ids.map(c=>'fixture-reorder-'+c));await appStore.refresh()};
  p.state=()=>({store:order(appStore.getSnapshot().models),server:order(f.models),busy:appStore.getSnapshot().busy,cursorBusy:appStore.getSnapshot().cursorBusy,error:appStore.getSnapshot().error,attempts:structuredClone(p.attempts),blocked:structuredClone(p.blocked)});
 });
 await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).click();await page.waitForURL(u=>u.hash==='#/harness/cursor');
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const snapshot=async()=>{await frames();const state=await page.evaluate(()=>window.orderReceiptProbe.state());const ui=await page.locator('button[aria-label^="拖动模型 Receipt order "]').evaluateAll(nodes=>nodes.sort((a,b)=>Number(a.closest('[data-index]')?.dataset.index??0)-Number(b.closest('[data-index]')?.dataset.index??0)).map(n=>n.getAttribute('aria-label').match(/Receipt order ([ABC])/)[1]));return {...state,ui}};
 const equal=(s,ids)=>s.store.join('')===ids&&s.ui.join('')===ids;
 const down=c=>page.getByRole('button',{name:'下移模型 Receipt order '+c,exact:true});
 await down('A').waitFor();check(equal(await snapshot(),'ABC'),'Warm store/UI wrong order');
 await page.evaluate(()=>window.orderReceiptProbe.startOldRead());await page.waitForFunction(()=>typeof window.orderReceiptProbe.release==='function');
 check(await down('A').isEnabled(),'Actual reorder is not reachable during old refresh');
 await down('A').click();
 await page.waitForFunction(()=>{const s=window.orderReceiptProbe.state();return s.attempts.length===1&&!s.cursorBusy});
 const confirmed=await snapshot();check(equal(confirmed,'BAC')&&confirmed.server.join('')==='BAC'&&confirmed.attempts[0].status===200,'Confirmed receipt did not publish expected synthetic order');
 await page.evaluate(()=>window.orderReceiptProbe.settleOld());
 const afterOlder=await snapshot();
 const oldReadPreserved=equal(afterOlder,'BAC')&&afterOlder.server.join('')==='BAC';
 // The guard must not freeze the confirmed order against a later authoritative read.
 await page.evaluate(()=>window.orderReceiptProbe.publish(['C','B','A']));
 const later=await snapshot();check(equal(later,'CBA')&&later.server.join('')==='CBA','Later authoritative read was suppressed');
 // Ordinary rejected reorder must still roll back the optimistic order.
 await page.evaluate(()=>{window.orderReceiptProbe.reject=true});
 await down('C').click();await page.waitForFunction(()=>{const s=window.orderReceiptProbe.state();return s.attempts.length===2&&!s.cursorBusy});
 const rejected=await snapshot();check(equal(rejected,'CBA')&&rejected.server.join('')==='CBA'&&rejected.attempts[1].status===503,'Rejected synthetic reorder failed rollback');
 const summary={passed:oldReadPreserved&&!transport.length&&!rejected.blocked.length,confirmed,afterOlder,later,rejected,oldReadPreserved,transport,safe:'Only synthetic model reorder receipts; all management/network transport blocked.'};
 console.log('MODEL REORDER RECEIPT SYNTHETIC',JSON.stringify(summary));
 check(summary.passed,'Older published model catalog undid confirmed model order');
 return summary;
}