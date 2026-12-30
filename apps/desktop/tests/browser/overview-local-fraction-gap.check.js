// Actual custom overview fields, controlled local clock and synthetic GETs only.
async page => {
  const origin=new URL(page.url()).origin;
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Use isolated local fixture');
  const check=(ok,reason)=>{if(!ok)throw Error(reason)};
  const transport=[];
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(!['data:','blob:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(req.method())||u.pathname.startsWith('/__byok-api__/api/'))){
      transport.push([req.method(),u.pathname]);return route.abort();
    }
    return route.continue();
  });
  const localEnd='2026-03-08 04:00:00',endUTC=Date.UTC(2026,2,8,8);
  const gapUTC=Date.UTC(2026,2,8,7,30,0,123);
  const ny='America/New_York';
  const cases=[
    {mode:'gap-start-iso-millis',zone:ny,start:'2026-03-08T02:30:00.123',end:localEnd,invalid:'start',normalized:[gapUTC,endUTC]},
    {mode:'gap-end-iso-millis',zone:ny,start:'2026-03-08 01:00:00',end:'2026-03-08T02:30:00.123',invalid:'end',normalized:[Date.UTC(2026,2,8,6),gapUTC]},
    {mode:'gap-space-millis',zone:ny,start:'2026-03-08 02:30:00.123',end:localEnd,invalid:'start',normalized:[gapUTC,endUTC]},
    {mode:'gap-long-fraction',zone:ny,start:'2026-03-08T02:30:00.12345',end:localEnd,invalid:'start',normalized:[gapUTC,endUTC]},
    {mode:'gap-whole-second-control',zone:ny,start:'2026-03-08T02:30:00',end:localEnd,invalid:'start'},
    {mode:'valid-before-gap',zone:ny,start:'2026-03-08T01:30:00.123',end:localEnd,expected:[Date.UTC(2026,2,8,6,30,0,123),endUTC]},
    {mode:'valid-space-millis',zone:ny,start:'2026-03-08 01:30:00.123',end:localEnd,expected:[Date.UTC(2026,2,8,6,30,0,123),endUTC]},
    {mode:'valid-after-gap-long-fraction',zone:ny,start:'2026-03-08T03:30:00.12345',end:localEnd,expected:[gapUTC,endUTC]},
    {mode:'valid-short-fraction',zone:ny,start:'2026-03-08T01:30:00.1',end:localEnd,expected:[Date.UTC(2026,2,8,6,30,0,100),endUTC]},
    {mode:'valid-explicit-offset',zone:ny,start:'2026-03-08T02:30:00.123-05:00',end:localEnd,expected:[gapUTC,endUTC]},
    {mode:'valid-explicit-utc',zone:ny,start:'2026-03-08T02:30:00.123Z',end:'2026-03-08T08:00:00Z',expected:[Date.UTC(2026,2,8,2,30,0,123),endUTC]},
    {mode:'valid-iso24',zone:ny,start:'2026-03-08T24:00:00.000',end:'2026-03-09T01:00:00.000',expected:[Date.UTC(2026,2,9,4),Date.UTC(2026,2,9,5)]},
    {mode:'valid-non-dst-zone',zone:'Asia/Kathmandu',start:'2026-03-08T02:30:00.123',end:localEnd,expected:[Date.UTC(2026,2,7,20,45,0,123),Date.UTC(2026,2,7,22,15)]},
  ];
  const cdp=await page.context().newCDPSession(page),results=[];
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  try{
    for(const c of cases){
      await cdp.send('Emulation.setTimezoneOverride',{timezoneId:c.zone});
      const url=new URL('/__byok-api__/tests/browser/overview.html',origin);url.search='?localFraction='+c.mode;url.hash='/model-groups';
      await page.goto(url.href,{waitUntil:'domcontentloaded'});await page.setViewportSize({width:1100,height:880});
      const home=page.getByRole('link',{name:'数据概览',exact:true});await home.waitFor();
      await page.evaluate(()=>{
        if(!window.overviewFixture||'__TAURI_INTERNALS__'in window)throw Error('Synthetic web-only fixture required');
        const prev=window.fetch,p=window.localFractionProbe={queries:[],blocked:[]};
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
          if(u.origin!==location.origin||method!=='GET'){p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Unexpected fixture mutation blocked'},{status:403}))}
          if(u.pathname==='/__byok-api__/api/overview'&&u.searchParams.has('start_ms')&&!u.searchParams.has('bucket_ms')){
            p.queries.push([Number(u.searchParams.get('start_ms')),Number(u.searchParams.get('end_ms'))]);
          }
          return prev(input,init);
        };
      });
      await home.click();await page.getByRole('region',{name:'调用统计'}).waitFor();await frames();
      await page.getByRole('button',{name:'自定义',exact:true}).click();
      const modal=page.getByRole('dialog',{name:'自定义概览筛选',exact:true});await modal.waitFor();
      const start=modal.getByRole('textbox',{name:'开始时间',exact:true}),end=modal.getByRole('textbox',{name:'结束时间',exact:true}),apply=modal.getByRole('button',{name:'应用',exact:true});
      await start.fill(c.start);await end.fill(c.end);await frames();
      check(await start.inputValue()===c.start&&await end.inputValue()===c.end,'Date input did not retain exact text '+c.mode);
      const startInvalid=await start.getAttribute('aria-invalid')==='true',endInvalid=await end.getAttribute('aria-invalid')==='true',enabled=await apply.isEnabled();
      const errorField=c.invalid==='start'?start:end;
      const inlineError=c.invalid?await errorField.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby')||'')?.textContent||null):null;
      const before=await page.evaluate(()=>window.localFractionProbe.queries.length);
      let queries,pass=false;
      if(enabled){
        await apply.click();await page.waitForFunction(n=>window.localFractionProbe.queries.length>n,before);await modal.waitFor({state:'hidden'});await frames();
        queries=await page.evaluate(n=>window.localFractionProbe.queries.slice(n),before);
        const expected=c.invalid?c.normalized:c.expected;
        check(expected&&queries.length>0&&queries.every(q=>q[0]===expected[0]&&q[1]===expected[1]),'Unexpected actual submitted time range: '+JSON.stringify({mode:c.mode,queries,expected}));
        pass=!c.invalid&&!startInvalid&&!endInvalid;
      }else{
        await frames();queries=await page.evaluate(n=>window.localFractionProbe.queries.slice(n),before);
        pass=!!c.invalid&&!queries.length&&(c.invalid==='start'?startInvalid&&!endInvalid:endInvalid&&!startInvalid)&&inlineError==='请输入有效的日期或时间';
        await modal.getByRole('button',{name:'取消',exact:true}).click();await modal.waitFor({state:'hidden'});
      }
      const blocked=await page.evaluate(()=>window.localFractionProbe.blocked);
      const result={mode:c.mode,zone:c.zone,text:[c.start,c.end],startInvalid,endInvalid,inlineError,enabled,queries,expected:c.expected??c.normalized??null,blocked,pass:pass&&!blocked.length};
      results.push(result);console.log('LOCAL FRACTION CASE',JSON.stringify(result));
    }
  } finally {await cdp.detach()}
  const summary={passed:results.every(x=>x.pass)&&!transport.length,accepted:results.filter(x=>x.pass).length,results,transport};
  console.log('LOCAL ISO FRACTION SYNTHETIC',JSON.stringify(summary));return summary;
}
