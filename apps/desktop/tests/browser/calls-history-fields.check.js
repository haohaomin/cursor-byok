// Real Calls route and auto-refresh entry point, demo transport fully in-memory.
// Historical pages keep row identities/order, not stale fields for matching IDs.
async page => {
  const origin=new URL(page.url()).origin;
  const root=origin+'/__byok-api__/demo/index.html#/calls';
  let network=0;
  await page.addInitScript(()=>localStorage.setItem('cursor-byok.locale','zh-CN'));
  await page.route(url=>url.pathname.startsWith('/__byok-api__/api/')||(/^https?:$/.test(url.protocol)&&url.origin!==origin),r=>{network++;return r.abort();});
  await page.goto(root,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'下一页',exact:true}).waitFor();
  await page.getByText('mock-call-001',{exact:true}).waitFor({state:'attached'});
  await page.evaluate(async()=>{
    const original=window.fetch.bind(window);
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
    window.callHistoryStore=appStore;
    const seed=(await (await original('/__byok-api__/api/llm-calls?limit=200')).json())[0];
    if(!seed)throw Error('Expected synthetic demo call template');
    const id=n=>'history-receipt-'+n;
    const make=(end,count=200)=>Array.from({length:count},(_,i)=>{
      const n=end-i;
      return {...seed,call_id:id(n),run_id:'fixture',conversation_id:'fixture',
        created_at_ms:n,display_name:'Fixture call '+n,status:n===180||n===179?'running':'completed',
        duration_ms:null,total_tokens:null,error_kind:null,error_message:null};
    });
    const f=window.callHistoryProbe={rows:make(200),reads:0,denied:0,mode:'ready',make,id};
    window.fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:input,location.href);
      const method=init?.method||(input instanceof Request?input.method:'GET');
      if(url.origin!==location.origin||method!=='GET'){
        f.denied++;return Response.json({message:'Unexpected fixture transport blocked'},{status:405});
      }
      if(url.pathname==='/__byok-api__/api/llm-calls'){
        f.reads++;
        return f.mode==='fail'?Response.json({message:'Synthetic calls history read unavailable'},{status:503}):Response.json(f.rows);
      }
      return original(input,init);
    };
  });
  const rows=page.locator('table tbody tr');
  const header=await page.locator('table thead th').allTextContents();
  const indexes={id:header.indexOf('Call ID'),status:header.indexOf('状态'),duration:header.indexOf('耗时'),tokens:header.indexOf('Total Token'),error:header.indexOf('Error Message')};
  if(Object.values(indexes).some(i=>i<0))throw Error('Missing expected columns: '+JSON.stringify(header));
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const snapshot=async()=>rows.evaluateAll((rs,ix)=>rs.map(r=>{
    const cells=[...r.querySelectorAll('td')].map(c=>c.textContent.trim());
    return {id:cells[ix.id],status:cells[ix.status],duration:cells[ix.duration],tokens:cells[ix.tokens],error:cells[ix.error]};
  }),indexes);
  const refresh=async(phase,top)=>{
    const reads=await page.evaluate(()=>window.callHistoryProbe.reads);
    await page.evaluate(({phase,top})=>{
      const f=window.callHistoryProbe;
      f.mode=phase==='fail'?'fail':'ready';
      if(phase==='settle'){
        f.rows=f.make(201).map(row=>{
          if(row.call_id===f.id(180))return {...row,status:'completed',duration_ms:500,total_tokens:26};
          if(row.call_id===f.id(179))return {...row,status:'failed',duration_ms:700,error_kind:'fixture',error_message:'Synthetic terminal failure'};
          return row;
        });
      }
      if(phase==='aged')f.rows=f.make(top);
      if(phase==='short')f.rows=f.make(top,3);
      window.dispatchEvent(new Event('focus'));
    },{phase,top});
    await page.waitForFunction(({phase,top,reads})=>{
      const f=window.callHistoryProbe,s=window.callHistoryStore.getSnapshot();
      if(f.reads<=reads)return false;
      if(phase==='fail')return s.callsRead==='unavailable';
      if(s.callsRead!=='ready'||s.calls[0]?.call_id!==f.id(top))return false;
      if(phase==='settle')return s.calls.find(x=>x.call_id===f.id(180))?.status==='completed';
      if(phase==='short')return s.calls.length===3;
      return true;
    },{phase,top,reads});
    await frame();
  };
  const btn=name=>page.getByRole('button',{name,exact:true});
  const indicator=s=>page.getByText(s,{exact:true});
  const ids=rs=>rs.map(r=>r.id);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const target=(rs,n)=>rs.find(r=>r.id==='history-receipt-'+n);
  const success=(rs)=>{const r=target(rs,180);return r?.status==='completed'&&r.duration==='500 ms'&&r.tokens==='26';};
  const failure=(rs)=>{const r=target(rs,179);return r?.status==='failed'&&r.duration==='700 ms'&&r.error==='Synthetic terminal failure';};
  const checks={},observations={};
  await refresh('initial',200);
  await indicator('第 1 / 10 页').waitFor();
  observations.first=await snapshot();
  checks.firstPageInitial=observations.first[0]?.id==='history-receipt-200'&&observations.first.length===20;
  await btn('下一页').click();
  await indicator('第 2 / 10 页').waitFor();
  observations.before=await snapshot();
  checks.historyPrecondition=observations.before.length===20&&observations.before[0]?.id==='history-receipt-180'&&target(observations.before,180)?.status==='running'&&target(observations.before,179)?.status==='running';
  await refresh('settle',201);
  observations.settled=await snapshot();
  checks.stableOrderDespiteNewCall=same(ids(observations.before),ids(observations.settled))&&await indicator('第 2 / 10 页').isVisible();
  checks.sameIdSuccessMetricsRefresh=success(observations.settled);
  checks.sameIdFailureMetricsRefresh=failure(observations.settled);
  await refresh('fail',201);
  observations.failedPoll=await snapshot();
  checks.failedPollKeepsObservedFields=same(observations.settled,observations.failedPoll)&&await page.getByText('调用 · 来源不可用',{exact:true}).isVisible();
  // Both previously observed rows now leave the bounded 200-row live window.
  // The historical session still owns their position and latest observed fields.
  await refresh('aged',401);
  observations.aged=await snapshot();
  checks.agedOutIdentityAndLatestFieldsRetained=same(ids(observations.before),ids(observations.aged))&&success(observations.aged)&&failure(observations.aged);
  await btn('第一页').click();
  await indicator('第 1 / 10 页').waitFor();
  observations.live=await snapshot();
  checks.firstPageReturnsToLive=observations.live[0]?.id==='history-receipt-401'&&observations.live.length===20;
  await btn('下一页').click();
  await indicator('第 2 / 10 页').waitFor();
  await refresh('short',403);
  await indicator('第 1 / 1 页').waitFor();
  observations.short=await snapshot();
  checks.shortSuccessfulReadDiscardsHistory=observations.short.length===3&&observations.short[0]?.id==='history-receipt-403'&&await btn('下一页').isDisabled();
  const audit=await page.evaluate(()=>({reads:window.callHistoryProbe.reads,denied:window.callHistoryProbe.denied,current:window.callHistoryStore.getSnapshot().calls.length}));
  checks.onlySyntheticReads=network===0&&audit.denied===0&&audit.current===3;
  // Keep compact evidence without dropping the identity/status comparisons.
  return {passed:Object.values(checks).every(Boolean),checks,audit,network,preIds:ids(observations.before),settledIds:ids(observations.settled),agedIds:ids(observations.aged),fields:{initial:[target(observations.before,180),target(observations.before,179)],settled:[target(observations.settled,180),target(observations.settled,179)],aged:[target(observations.aged,180),target(observations.aged,179)]},boundary:'Real Calls page with local synthetic GET-only demo data, no deletion or real service'};
}
