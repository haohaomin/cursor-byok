async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/mcp.html#/model-groups',page.url());
  const secret='synthetic-only-value-not-a-credential';
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const state=()=>page.evaluate(()=>{const p=window.mcpEditorActive;return {writes:p.writes,tests:p.tests,settled:p.settled,forbidden:p.forbidden,names:window.mcpFixture.settings.backends.map(b=>b.name)};});
  const back=async editor=>{
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');await frame();
    await page.getByRole('link',{name:'模型组',exact:true}).focus();await page.keyboard.press('Tab');
    return {visible:await editor.isVisible(),dom:await page.locator('[role="dialog"]').count(),
      secretInDom:await page.locator('input').evaluateAll((nodes,secret)=>nodes.some(node=>node.value===secret),secret),
      saveEnabled:await editor.getByRole('button',{name:'保存',exact:true}).isVisible()&&await editor.getByRole('button',{name:'保存',exact:true}).isEnabled(),
      testEnabled:await editor.getByRole('button',{name:'测试连接',exact:true}).isVisible()&&await editor.getByRole('button',{name:'测试连接',exact:true}).isEnabled(),
      trapped:await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]')),route:new URL(page.url()).hash};
  };
  const forward=async()=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/mcp');await frame();};
  const cases=[];
  for(const mode of ['unsaved-edit','unsaved-add','pending-test','pending-save-success','pending-save-failure']){
    const url=new URL(root.href);url.searchParams.set('activeEditorCase',mode);
    await page.goto(url.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).waitFor({timeout:120000});
    const expected='draft-'+mode;
    await page.evaluate(({mode,expected,secret})=>{
      const fixture=window.mcpFixture;
      fixture.settings={revision:'fake-editor-revision',enabled:true,backends:[
        {id:'fake-existing',name:'fixture',url:'https://fixture.invalid/mcp',enabled:true,has_token:true}
      ]};
      const prior=window.fetch;
      const p=window.mcpEditorActive={writes:[],tests:[],settled:[],forbidden:[],release:null,hold:mode.startsWith('pending')};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/mcp/test'&&method==='POST'){
          const body=JSON.parse(String(init.body));
          if(body.name!==expected||body.token!==secret||body.url!=='https://fixture.invalid/draft'){
            p.forbidden.push('unexpected synthetic test');return Promise.resolve(Response.json({message:'Fixture blocks unknown test input'},{status:400}));
          }
          p.tests.push(body.name);
          const response=()=>{p.settled.push(200);return Response.json({serverName:'fictional',tools:[{name:'fixture-tool'}]});};
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(response());};});}
          return Promise.resolve(response());
        }
        if(url.pathname==='/__byok-api__/api/mcp'&&method==='PUT'){
          const body=JSON.parse(String(init.body));
          const target=body.backends.find(b=>b.name===expected);
          if(!target||target.token!==secret||target.url!=='https://fixture.invalid/draft'){
            p.forbidden.push('unexpected synthetic setting');return Promise.resolve(Response.json({message:'Fixture blocks unknown editor write'},{status:400}));
          }
          p.writes.push(target.name);
          const fail=mode==='pending-save-failure'&&p.writes.length===1;
          const response=()=>{p.settled.push(fail?503:200);return fail?Promise.resolve(Response.json({message:'Fixture inactive editor save failed'},{status:503})):prior(input,init);};
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(response());};});}
          return response();
        }
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks all other writes'},{status:400}));}
        if(url.pathname==='/__byok-api__/api/mcp/config'){p.forbidden.push('config export');return Promise.resolve(Response.json({message:'No export in fixture'},{status:400}));}
        return prior(input,init);
      };
    },{mode,expected,secret});
    await page.getByRole('link',{name:'MCP 网关',exact:true}).click({noWaitAfter:true});
    const isAdd=mode==='unsaved-add';
    const openButton=isAdd?page.getByRole('button',{name:'添加后端',exact:true}):page.getByRole('button',{name:'编辑 MCP 后端: fixture',exact:true});
    await openButton.click();
    const editor=page.getByRole('dialog',{name:isAdd?'添加 MCP 后端':'编辑 MCP 后端',exact:true});
    const name=editor.getByRole('textbox',{name:'后端名称',exact:true});
    const token=editor.getByRole('textbox',{name:'后端 Bearer 令牌 显示敏感内容',exact:true});
    const save=editor.getByRole('button',{name:'保存',exact:true});
    const cancel=editor.getByRole('button',{name:'取消',exact:true});
    await name.fill(expected);await editor.getByRole('textbox',{name:'Streamable HTTP 地址',exact:true}).fill('https://fixture.invalid/draft');
    await token.fill(secret);
    if(mode.startsWith('pending')){
      if(mode==='pending-test')await editor.getByRole('button',{name:'测试连接',exact:true}).press('Enter');
      else await save.press('Enter');
      await page.waitForFunction(()=>typeof window.mcpEditorActive.release==='function');
    }
    const inactive=await back(editor);
    check(inactive.route==='#/model-groups','navigation did not reach model groups');
    let pendingProgress=false;
    if(mode==='pending-save-failure'){
      await page.evaluate(()=>window.mcpEditorActive.release());await page.waitForFunction(()=>window.mcpEditorActive.settled.length===1);await frame();
    }
    await forward();
    if(mode==='pending-test'||mode==='pending-save-success'){
      pendingProgress=await editor.isVisible()&&await cancel.isDisabled()&&await name.isDisabled();
      await page.evaluate(()=>window.mcpEditorActive.release());
      if(mode==='pending-save-success'){
        await editor.waitFor({state:'hidden'});
        await page.getByRole('button',{name:'编辑 MCP 后端: '+expected,exact:true}).waitFor();
      }else{
        await editor.getByRole('button',{name:'测试连接',exact:true}).waitFor();
        check(await name.inputValue()===expected&&await token.inputValue()===secret,'test lost editor draft/fictional token');
        await cancel.click();
      }
    }else{
      await editor.waitFor();
      check(await name.inputValue()===expected&&await token.inputValue()===secret,'return discarded editor draft/fictional token');
      if(mode==='pending-save-failure'){
        check((await state()).settled.join()==='503','fixture failure did not settle before returning');
        await save.press('Enter');await editor.waitFor({state:'hidden'});
      }else{
        await cancel.click();await editor.waitFor({state:'hidden'});
      }
    }
    const final=await state();
    check(!final.forbidden.length&&final.tests.length===(mode==='pending-test'?1:0)&&final.writes.length===(mode==='pending-save-success'?1:mode==='pending-save-failure'?2:0),'unexpected mock operation: '+JSON.stringify(final));
    if(mode==='pending-save-failure')check(final.settled.join()==='503,200','retry must be an explicit second write');
    cases.push({mode,inactive,pendingProgress,final});
  }
  check(cases.every(c=>!c.inactive.visible&&c.inactive.dom===0&&!c.inactive.secretInDom&&!c.inactive.saveEnabled&&!c.inactive.testEnabled&&!c.inactive.trapped)&&cases.filter(c=>c.mode==='pending-test'||c.mode==='pending-save-success').every(c=>c.pendingProgress),'MCP editor leaked on another route: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real Chromium Browser Back/Forward with synthetic addresses and value, no credentials, network MCP tests, real settings or provider calls'};
}
