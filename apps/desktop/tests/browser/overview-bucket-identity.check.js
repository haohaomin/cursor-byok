// Actual overview time-filter/slider/chart with synthetic GET replies only.
async page => {
  const origin=new URL(page.url()).origin;
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Use isolated local fixture');
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const transport=[];
  await page.route('**/*',r=>{
    const q=r.request(),u=new URL(q.url());
    if(!['data:','blob:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(q.method())||u.pathname.startsWith('/__byok-api__/api/'))){
      transport.push([q.method(),u.pathname]);return r.abort();
    }
    return r.continue();
  });
  const cases=[
    {mode:'repeated-hour',zone:'America/New_York',granularity:'hour',start:'2026-11-01 00:00:00',end:'2026-11-01 03:00:00',first:Date.UTC(2026,10,1,4),last:Date.UTC(2026,10,1,8),step:3600000,indices:[1,2],ambiguous:true},
    {mode:'same-day-different-year',zone:'UTC',granularity:'day',start:'2025-01-02 00:00:00',end:'2026-01-03 00:00:00',first:Date.UTC(2025,0,2),last:Date.UTC(2026,0,3),step:86400000,indices:[0,365],ambiguous:true},
    {mode:'ordinary-short-hour',zone:'UTC',granularity:'hour',start:'2026-11-02 00:00:00',end:'2026-11-02 03:00:00',first:Date.UTC(2026,10,2),last:Date.UTC(2026,10,2,3),step:3600000,indices:[0,2],ambiguous:false},
    {mode:'ordinary-short-day',zone:'UTC',granularity:'day',start:'2026-11-02 00:00:00',end:'2026-11-06 00:00:00',first:Date.UTC(2026,10,2),last:Date.UTC(2026,10,6),step:86400000,indices:[0,3],ambiguous:false},
  ];
  const cdp=await page.context().newCDPSession(page),results=[];
  try {
    for(const data of cases){
      await cdp.send('Emulation.setTimezoneOverride',{timezoneId:data.zone});
      const url=new URL('/__byok-api__/tests/browser/overview.html',origin);url.search='?bucketIdentity='+data.mode;url.hash='/model-groups';
      await page.goto(url.href,{waitUntil:'domcontentloaded'});await page.setViewportSize({width:1100,height:1000});
      const overviewLink=page.getByRole('link',{name:'数据概览',exact:true});await overviewLink.waitFor();
      await page.evaluate(data=>{
        if(!window.overviewFixture||'__TAURI_INTERNALS__'in window)throw Error('Synthetic web-only app required');
        const probe=window.bucketIdentityProbe={reads:[],blocked:[]};
        const previous=window.fetch,count=(data.last-data.first)/data.step;
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input,location.href);
          const method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
          if(u.origin!==location.origin||method!=='GET'){probe.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Unexpected fixture mutation blocked'},{status:403}))}
          if(u.pathname==='/__byok-api__/api/overview'&&!u.searchParams.has('bucket_ms')&&Number(u.searchParams.get('start_ms'))===data.first&&Number(u.searchParams.get('end_ms'))===data.last){
            probe.reads.push({first:data.first,last:data.last,count,granularity:data.granularity});
            const series=Array.from({length:count},(_,index)=>({bucket_start_ms:data.first+data.step*index,input_tokens:20+index,output_tokens:15,cache_read_tokens:2,cache_write_tokens:1}));
            const input=series.reduce((sum,b)=>sum+b.input_tokens,0),output=count*15,read=count*2,write=count;
            return Promise.resolve(Response.json({metrics:{llm_calls:count,successful_calls:count,failed_calls:0,input_tokens:input,output_tokens:output,cache_read_tokens:read,cache_write_tokens:write,prompt_tokens:input+read+write,token_usage:input+read+write+output},model_usage:[],token_usage_granularity:data.granularity,token_usage_series:series}));
          }
          return previous(input,init);
        };
      },data);
      await overviewLink.click();
      const metrics=page.getByRole('region',{name:'调用统计'});await metrics.waitFor();
      await page.getByRole('button',{name:'自定义',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'自定义概览筛选',exact:true});await dialog.waitFor();
      await dialog.getByRole('textbox',{name:'开始时间',exact:true}).fill(data.start);
      await dialog.getByRole('textbox',{name:'结束时间',exact:true}).fill(data.end);
      await dialog.getByRole('button',{name:'应用',exact:true}).click();
      await page.waitForFunction(()=>window.bucketIdentityProbe.reads.length>0);
      const count=(data.last-data.first)/data.step;
      const slider=page.getByRole('slider',{name:'Token 消耗',exact:true});await slider.waitFor();
      await page.waitForFunction(count=>[...document.querySelectorAll('input[type=range]')].some(el=>Number(el.max)===count-1),count);
      check(Number(await slider.getAttribute('max'))===count-1,'Wrong bucket count in actual slider');
      const chart=page.locator('div[_echarts_instance_]').first();await chart.locator('canvas').first().waitFor();
      const readouts=[];
      for(const index of data.indices){
        await slider.focus();await slider.press('Home');
        if(index===count-1)await slider.press('End');
        else for(let i=0;i<index;i++)await slider.press('ArrowRight');
        const value=await slider.inputValue();check(Number(value)===index,'Actual slider did not reach bucket '+index);
        const aria=await slider.getAttribute('aria-valuetext'),title=aria.split(' · ')[0],total=38+index;
        check(aria.includes('Token 用量：'+new Intl.NumberFormat('zh-CN').format(total)),'Wrong token count in actual slider '+aria);
        await chart.scrollIntoViewIfNeeded();
        const box=await chart.boundingBox();check(box&&box.width>0,'Chart unavailable');
        // Ask the real chart for the rendered category pixel, then use actual mouse input.
        // ECharts reserves outer label space for dense charts; assuming its grid fills
        // the wrapper can land outside the first/last rendered bucket.
        const plotX=await chart.evaluate(async(el,index)=>{
          const src=performance.getEntriesByType('resource').map(x=>x.name).find(n=>n.includes('/echarts_core.js'));
          if(!src)throw Error('Chart module resource missing');
          const instance=(await import(src)).getInstanceByDom(el);
          if(!instance)throw Error('Chart instance missing');
          return instance.convertToPixel({xAxisIndex:0},index);
        },index);
        check(Number.isFinite(plotX)&&plotX>=0&&plotX<box.width,'Bucket pixel outside actual chart');
        const x=box.x+plotX,y=box.y+box.height/2;
        await page.mouse.move(box.x-4,box.y-4);
        for(let i=0;i<3;i++){await page.mouse.move(x,y+i);await page.waitForTimeout(90)}
        const tip=await chart.evaluate((el,total)=>{
          const node=[...el.querySelectorAll('div')].find(d=>d.firstChild?.nodeType===Node.TEXT_NODE&&d.innerHTML.includes('<br>')&&d.innerText.split('\n').some(line=>line.trim()==='Token 用量：'+total));
          return node?{title:node.firstChild.nodeValue,text:node.innerText}:null;
        },total);
        check(tip&&tip.text.split('\n').some(line=>line.trim()==='Token 用量：'+total),'Actual chart tooltip did not reach intended bucket '+index);
        const expected=await page.evaluate(({stamp,granularity})=>{
          const dt=new Date(stamp),opts={month:'numeric',day:'numeric'};
          const date=new Intl.DateTimeFormat('zh-CN',granularity==='day'?{...opts,timeZone:'UTC'}:opts).format(dt);
          const pad=n=>String(n).padStart(2,'0');
          return granularity==='day'?date:date+' '+pad(dt.getHours())+':'+pad(dt.getMinutes());
        },{stamp:data.first+data.step*index,granularity:data.granularity});
        const identity=await page.evaluate(({stamp,granularity,ambiguous,expected})=>{
          const dt=new Date(stamp);
          if(!ambiguous)return expected;
          if(granularity==='day')return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'numeric',day:'numeric',timeZone:'UTC'}).format(dt);
          const offset=-dt.getTimezoneOffset(),pad=n=>String(n).padStart(2,'0'),mag=Math.abs(offset);
          return expected+' UTC'+(offset<0?'-':'+')+pad(Math.floor(mag/60))+':'+pad(mag%60);
        },{stamp:data.first+data.step*index,granularity:data.granularity,ambiguous:data.ambiguous,expected});
        readouts.push({index,stamp:data.first+data.step*index,aria,title,tip:tip.title,expected,identity,total});
      }
      const [a,b]=readouts;
      const controls=a.title===a.tip+(data.granularity==='day'?' UTC':'')&&b.title===b.tip+(data.granularity==='day'?' UTC':'');
      const distinct=a.title!==b.title&&a.tip!==b.tip;
      const correctShort=readouts.every(x=>x.tip===x.expected);
      const audit=await page.evaluate(()=>window.bucketIdentityProbe);
      const correctIdentity=readouts.every(x=>x.tip===x.identity);
      const pass=controls&&distinct&&correctIdentity&&audit.reads.length>0&&!audit.blocked.length;
      const result={mode:data.mode,readouts,controls,distinct,correctShort,correctIdentity,audit,pass};results.push(result);console.log('BUCKET CASE',JSON.stringify(result));
    }
  } finally {await cdp.detach()}
  const summary={passed:results.every(x=>x.pass)&&!transport.length,accepted:results.filter(x=>x.pass).length,results,transport};
  console.log('SYNTHETIC BUCKET IDENTITY',JSON.stringify(summary));
  return summary;
}
