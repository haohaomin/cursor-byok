async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/commit-stale-write.html#/harness/cursor',page.url());
  const card=page.getByText('Commit 提交代码模型设置',{exact:true}).locator('xpath=ancestor::section[1]');
  const open=card.getByRole('button',{name:'提示词设置',exact:true});
  const dialog=page.getByRole('dialog',{name:'提示词设置',exact:true});
  const text=dialog.getByRole('textbox',{name:'提交信息提示词',exact:true});
  const raw=page.locator('textarea[aria-label="提交信息提示词"]');
  const save=dialog.getByRole('button',{name:'保存',exact:true});
  const cancel=dialog.getByRole('button',{name:'取消',exact:true});
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const state=()=>page.evaluate(()=>{const p=window.commitPromptActivity;return{writes:p.writes,settled:p.settled,forbidden:p.forbidden,confirmed:window.commitStaleFixture.commit.prompt};});
  const back=async()=>{
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');await frame();
    await page.getByRole('link',{name:/^Cursor/}).focus();await page.keyboard.press('Tab');
    return {visible:await dialog.isVisible(),raw:await raw.count(),saveEnabled:await save.isVisible()&&await save.isEnabled(),trapped:await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]')),route:new URL(page.url()).hash};
  };
  const forward=async()=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/settings');await frame();};
  const cases=[];
  for(const mode of ['unsaved-custom','unsaved-default','pending-success','pending-failure']){
    const entry=new URL(root.href);entry.searchParams.set('commitPromptRoute',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:'系统设置',exact:true}).waitFor({timeout:120000});
    const expected=mode==='unsaved-default'?'Synthetic default prompt':'Synthetic draft '+mode;
    await page.evaluate(({mode,expected})=>{
      const prior=window.fetch;
      const f=window.commitStaleFixture;
      const p=window.commitPromptActivity={writes:[],settled:[],forbidden:[],release:null,hold:mode.startsWith('pending')};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method??'GET';
        if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='GET')return Promise.resolve(Response.json(f.commit));
        if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='PATCH'){
          const body=JSON.parse(String(init.body));
          if(Object.keys(body).sort().join()!=='prompt,prompt_locale'||body.prompt!==expected||body.prompt_locale!=='zh-CN'){
            p.forbidden.push(body);return Promise.resolve(Response.json({message:'Fixture rejects unknown Commit prompt write'},{status:400}));
          }
          p.writes.push(body);
          const fail=mode==='pending-failure'&&p.writes.length===1;
          const response=()=>{
            p.settled.push(fail?503:200);
            if(fail)return Response.json({message:'Fixture inactive Commit save failed'},{status:503});
            f.commit={...f.commit,prompt:body.prompt,prompt_locale:body.prompt_locale};
            return Response.json(f.commit);
          };
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(response());};});}
          return Promise.resolve(response());
        }
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks other writes'},{status:400}));}
        return prior(input,init);
      };
    },{mode,expected});
    await page.getByRole('link',{name:'系统设置',exact:true}).click({noWaitAfter:true});
    await open.click();await dialog.waitFor();
    if(mode==='unsaved-default'){
      await dialog.getByRole('button',{name:'恢复默认',exact:true}).click();
      check(await text.inputValue()===expected,'synthetic default reset not shown');
    }else await text.fill(expected);
    if(mode.startsWith('pending')){
      await save.click({noWaitAfter:true});await page.waitForFunction(()=>typeof window.commitPromptActivity.release==='function');
    }
    const inactive=await back();
    let pendingProgress=false;
    if(mode==='pending-failure'){
      await page.evaluate(()=>window.commitPromptActivity.release());await page.waitForFunction(()=>window.commitPromptActivity.settled.length===1);await frame();
    }
    await forward();
    if(mode==='pending-success'){
      pendingProgress=await dialog.isVisible()&&await text.isDisabled()&&await cancel.isDisabled();
      await page.evaluate(()=>window.commitPromptActivity.release());await dialog.waitFor({state:'hidden'});
      await open.click();await dialog.waitFor();
      check(await text.inputValue()===expected,'confirmed prompt changed after inactive save');
      await cancel.click();
    }else{
      await dialog.waitFor();
      check(await text.inputValue()===expected,'history navigation discarded the retained draft/reset');
      if(mode==='pending-failure'){await save.click();await dialog.waitFor({state:'hidden'});}
      else await cancel.click();
    }
    const final=await state();
    check(!final.forbidden.length&&final.writes.length===(mode.startsWith('unsaved')?0:mode==='pending-success'?1:2),'unexpected synthetic Commit mutation: '+JSON.stringify(final));
    if(mode==='pending-failure')check(final.settled.join()==='503,200'&&final.confirmed===expected,'explicit retry after returning did not save draft');
    if(mode.startsWith('unsaved'))check(final.confirmed==='Original synthetic custom prompt','navigation/Cancel saved an unconfirmed draft');
    cases.push({mode,inactive,pendingProgress,final});
  }
  check(cases.every(c=>!c.inactive.visible&&c.inactive.raw===0&&!c.inactive.saveEnabled&&!c.inactive.trapped)&&cases.find(c=>c.mode==='pending-success').pendingProgress,'Inactive Commit editor still owns unrelated route: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real browser Back/Forward with fictional prompt values and intercepted config only; never generates or invokes models'};
}
