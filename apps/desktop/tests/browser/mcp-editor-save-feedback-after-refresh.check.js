async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/mcp.html#/model-groups',page.url());
  const failure='Fixture earlier explicit save failed (503)';
  const replacement='Fixture second explicit save refused (400)';
  const readFailure='Fixture warm read unavailable';
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const state=()=>page.evaluate(()=>{const p=window.editorFeedbackProbe;return{reads:p.reads,attempts:p.attempts,settled:p.settled,forbidden:p.forbidden};});
  const cases=[];
  for(const mode of ['active-failure','away-edit','away-add','away-cancel','away-two-failures','read-only-recovery']){
    const entry=new URL(root.href);entry.searchParams.set('feedbackCase',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).waitFor({timeout:120000});
    const expected='fixture-'+mode;
    await page.evaluate(({mode,expected,failure,replacement,readFailure})=>{
      const fixture=window.mcpFixture;
      fixture.settings={revision:'fake-feedback-initial',enabled:true,backends:[{id:'fixture-existing',name:'original',url:'https://fixture.invalid/mcp',enabled:true,has_token:false}]};
      const prior=window.fetch;
      const p=window.editorFeedbackProbe={reads:0,attempts:[],settled:[],release:null,forbidden:[],failRead:false};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/mcp'&&method==='GET'){
          p.reads++;
          if(p.failRead){p.failRead=false;return Promise.resolve(Response.json({message:readFailure},{status:503}));}
          return prior(input,init);
        }
        if(url.pathname==='/__byok-api__/api/mcp'&&method==='PUT'){
          const body=JSON.parse(String(init.body)),target=body.backends.find(b=>b.name===expected);
          if(!target||target.url!=='https://fixture.invalid/draft'||Object.hasOwn(target,'token')){
            p.forbidden.push('unexpected fake save');return Promise.resolve(Response.json({message:'Fixture blocks unknown editor write'},{status:400}));
          }
          p.attempts.push(body.revision);
          if(p.attempts.length===1){
            const fail=()=>{p.settled.push(503);return Response.json({message:failure},{status:503});};
            if(mode==='active-failure')return Promise.resolve(fail());
            return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(fail());};});
          }
          if(mode==='away-two-failures'&&p.attempts.length===2){p.settled.push(400);return Promise.resolve(Response.json({message:replacement},{status:400}));}
          p.settled.push(200);return prior(input,init);
        }
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks other operations'},{status:400}));}
        if(url.pathname==='/__byok-api__/api/mcp/config'){p.forbidden.push('export');return Promise.resolve(Response.json({message:'No fixture export'},{status:400}));}
        return prior(input,init);
      };
    },{mode,expected,failure,replacement,readFailure});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).click({noWaitAfter:true});
    const add=mode==='away-add';
    const open=()=>page.getByRole('button',{name:add?'添加后端':'编辑 MCP 后端: original',exact:true}).click();
    await open();
    const editor=page.getByRole('dialog',{name:add?'添加 MCP 后端':'编辑 MCP 后端',exact:true});
    const name=editor.getByRole('textbox',{name:'后端名称',exact:true});
    const save=editor.getByRole('button',{name:'保存',exact:true});
    const cancel=editor.getByRole('button',{name:'取消',exact:true});
    const error=editor.getByRole('alert').filter({hasText:failure});
    await name.fill(expected);await editor.getByRole('textbox',{name:'Streamable HTTP 地址',exact:true}).fill('https://fixture.invalid/draft');
    if(mode==='read-only-recovery'){
      await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');
      await page.evaluate(()=>{window.editorFeedbackProbe.failRead=true;});
      await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/mcp');
      const readError=editor.getByRole('alert').filter({hasText:readFailure});
      await readError.waitFor();
      const before=(await state()).reads;
      await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');
      await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/mcp');
      await page.waitForFunction(n=>window.editorFeedbackProbe.reads>n,before);await frame();
      check(!await readError.isVisible()&&await name.inputValue()===expected,'read-only error was incorrectly retained as a failed save');
      await cancel.click();await editor.waitFor({state:'hidden'});
      const final=await state();
      check(final.attempts.length===0&&!final.forbidden.length,'read-only recovery issued a write');
      cases.push({mode,failureVisible:true,readOnlyErrorCleared:true,final});
      continue;
    }
    await save.press('Enter');
    if(mode==='active-failure'){
      await error.waitFor();
    }else{
      await page.waitForFunction(()=>!!window.editorFeedbackProbe.release);
      await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');await frame();
      await page.evaluate(()=>window.editorFeedbackProbe.release());
      await page.waitForFunction(()=>window.editorFeedbackProbe.settled.length===1);await frame();
      const beforeReads=(await state()).reads;
      await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/mcp');
      await page.waitForFunction(n=>window.editorFeedbackProbe.reads>n,beforeReads);await frame();
      await editor.waitFor();await save.locator('xpath=self::button[not(@disabled)]').waitFor();
    }
    const after=await state(),failureVisible=await error.isVisible();
    check(await name.inputValue()===expected&&after.settled.join()==='503'&&after.attempts.length===1,'draft or failed fake write evidence changed');
    if(mode==='away-cancel'){
      await cancel.click();await editor.waitFor({state:'hidden'});await open();await editor.waitFor();
      check(!await error.isVisible()&&await name.inputValue()==='original','new editor inherited the previous draft error');
      await cancel.click();
    }else{
      await save.press('Enter');
      if(mode==='away-two-failures'){
        await editor.getByRole('alert').filter({hasText:replacement}).waitFor();
        check(!await error.isVisible(),'a fresh save error did not replace the earlier retained feedback');
        await save.press('Enter');
      }
      await editor.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'编辑 MCP 后端: '+expected,exact:true}).waitFor();
    }
    const final=await state();
    check(!final.forbidden.length&&final.attempts.length===(mode==='away-cancel'?1:mode==='away-two-failures'?3:2)&&final.settled.join()===(mode==='away-cancel'?'503':mode==='away-two-failures'?'503,400,200':'503,200'),'unexpected fake retry/write');
    cases.push({mode,failureVisible,after,final});
  }
  check(cases.every(c=>c.failureVisible),'Successful settings read erased the explicit editor save failure: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real Chromium active/inactive editor feedback, fully intercepted fictional settings writes; no credential or MCP call'};
}
