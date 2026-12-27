// Real overview form relative-time lifecycle, local synthetic GET replies only.
async page => {
  const origin=new URL(page.url()).origin;
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Use isolated local fixture');
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const transport=[];
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(!['data:','blob:'].includes(u.protocol)&&(u.origin!==origin||!['GET','HEAD'].includes(req.method())||u.pathname.startsWith('/__byok-api__/api/'))){
      transport.push([req.method(),u.pathname]);return route.abort();
    }
    return route.continue();
  });
  const url=new URL('/__byok-api__/tests/browser/overview.html',origin);url.search='?relativeConfirmedRange=1';url.hash='/model-groups';
  await page.goto(url.href,{waitUntil:'domcontentloaded'});await page.setViewportSize({width:1100,height:860});
  const home=page.getByRole('link',{name:'数据概览',exact:true});await home.waitFor();
  await page.evaluate(()=>{
    if(!window.overviewFixture||'__TAURI_INTERNALS__'in window)throw Error('Synthetic web-only fixture required');
    const prior=window.fetch,p=window.relativeConfirmedRange={queries:[],blocked:[]};
    window.fetch=(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
      if(u.origin!==location.origin||method!=='GET'){
        p.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Unexpected fixture operation blocked'},{status:403}));
      }
      if(u.pathname==='/__byok-api__/api/overview'&&u.searchParams.has('start_ms')&&!u.searchParams.has('bucket_ms')){
        p.queries.push({start:Number(u.searchParams.get('start_ms')),end:Number(u.searchParams.get('end_ms')),models:u.searchParams.get('model_hashes'),query:u.search});
      }
      return prior(input,init);
    };
  });
  await home.click();
  const region=page.getByRole('region',{name:'调用统计'}),custom=page.getByRole('button',{name:'自定义',exact:true});
  const dialog=page.getByRole('dialog',{name:'自定义概览筛选',exact:true});
  const start=dialog.getByRole('textbox',{name:'开始时间',exact:true}),end=dialog.getByRole('textbox',{name:'结束时间',exact:true});
  const apply=dialog.getByRole('button',{name:'应用',exact:true}),cancel=dialog.getByRole('button',{name:'取消',exact:true});
  const none=dialog.getByRole('button',{name:'筛选项：模型，全部',exact:true}),one=dialog.getByRole('button',{name:'筛选项：模型，已选 1 项',exact:true});
  const now=()=>page.evaluate(()=>Date.now());
  const count=()=>page.evaluate(()=>window.relativeConfirmedRange.queries.length);
  const after=n=>page.evaluate(n=>window.relativeConfirmedRange.queries.slice(n),n);
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const open=async()=>{await custom.click();await dialog.waitFor();await frames()};
  const originalText=async()=>await start.inputValue()==='1小时前'&&await end.inputValue()==='现在';
  const rangeSame=(a,b)=>a.start===b.start&&a.end===b.end;
  const modelHash='["mock-gpt"]';
  const results=[];
  const rangeSubmit=async(button)=>{
    const n=await count(),before=await now();
    check(await button.isEnabled(),'Expected a valid range Apply/quick control');
    await button.click();
    await page.waitForFunction(n=>window.relativeConfirmedRange.queries.length>n,n);
    await dialog.waitFor({state:'hidden'});await region.waitFor();await frames();
    const queries=await after(n),last=queries.at(-1),afterTime=await now();
    check(queries.length>0&&queries.every(q=>q.query===last.query),'Unexpected intermediate range/model query: '+JSON.stringify(queries));
    return {last,queries,before,after:afterTime};
  };
  const result=(mode,pass,details)=>{const r={mode,pass,...details};results.push(r);console.log('RELATIVE_RANGE_CASE',JSON.stringify(r))};

  await region.waitFor();await frames();
  await open();await start.fill('1小时前');await end.fill('现在');
  check(await originalText(),'Actual relative inputs not accepted');
  const first=await rangeSubmit(apply);
  const firstOk=first.last.end-first.last.start===3600000&&first.last.end>=first.before&&first.last.end<=first.after&&first.last.models===null;
  check(firstOk,'Initial relative one-hour query did not resolve at the actual Apply instant');
  result('initial-relative-confirm',firstOk,first);

  await page.waitForTimeout(1300);
  const n0=await count();
  await open();
  const reopened=await originalText(),noOpenQuery=(await count())===n0;
  result('no-edit-reopen-no-query',reopened&&noOpenQuery,{reopened,noOpenQuery,elapsedSinceFirst:await now()-first.last.end});
  // Abandon a different draft before reopening; no GET and applied text must survive.
  await start.fill('3小时前');await end.fill('1小时前');
  await cancel.click();await dialog.waitFor({state:'hidden'});await frames();
  const cancelNoGet=(await count())===n0;
  await open();
  const restored=await originalText()&&await none.isVisible(),cancelReopenNoGet=(await count())===n0;
  result('cancel-relative-draft',cancelNoGet&&restored&&cancelReopenNoGet,{cancelNoGet,restored,cancelReopenNoGet});

  await none.click();
  await page.getByRole('option',{name:'GPT-5.2',exact:true}).click();
  await page.keyboard.press('Escape');await one.waitFor();
  check(await originalText(),'Model-only edit altered the visible time text');
  check((await count())===n0,'Unapplied model selection fetched statistics');
  const modelOnly=await rangeSubmit(apply);
  check(modelOnly.last.models===modelHash&&modelOnly.before-first.last.end>1000,'Model-only control did not select its model or wait past the original timestamp');
  result('model-only-reapply',rangeSame(first.last,modelOnly.last),{first:first.last,...modelOnly});

  await page.waitForTimeout(1300);
  await open();
  check(await originalText()&&await one.isVisible(),'Reopened confirmed model or relative text missing');
  const unchanged=await rangeSubmit(apply);
  check(unchanged.last.models===modelHash&&unchanged.before-modelOnly.last.end>1000,'No-edit control did not separate Apply times');
  result('no-edit-reapply',rangeSame(modelOnly.last,unchanged.last),{previous:modelOnly.last,...unchanged});

  await page.waitForTimeout(1300);
  await open();await start.fill('2小时前');
  check(await end.inputValue()==='现在'&&await one.isVisible(),'Untouched end/model not preserved in draft');
  const edited=await rangeSubmit(apply);
  const startChanged=edited.last.start>=edited.before-7200000&&edited.last.start<=edited.after-7200000&&edited.last.start!==unchanged.last.start;
  const editOk=startChanged&&edited.last.end===unchanged.last.end&&edited.last.models===modelHash;
  result('only-start-edited',editOk,{previous:unchanged.last,startChanged,...edited});

  await page.waitForTimeout(1300);
  await open();
  const quick=await rangeSubmit(dialog.getByRole('button',{name:'近4小时',exact:true}));
  const quickOk=quick.last.end-quick.last.start===14400000&&quick.last.end>=quick.before&&quick.last.end<=quick.after&&quick.last.end>edited.last.end&&quick.last.models===modelHash;
  result('explicit-quick-refresh',quickOk,{previous:edited.last,...quick});
  const blocked=await page.evaluate(()=>window.relativeConfirmedRange.blocked);
  const summary={passed:results.every(x=>x.pass)&&!transport.length&&!blocked.length,accepted:results.filter(x=>x.pass).length,results,blocked,transport};
  console.log('RELATIVE CONFIRMED RANGE SYNTHETIC',JSON.stringify(summary));return summary;
}
