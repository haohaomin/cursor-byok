async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const root=new URL('/__byok-api__/tests/browser/channels.html#/model-groups',page.url());
  const secret='fictional-channel-editor-key-not-a-credential',path='/__byok-api__/api/channels',channelId='fixture-route-channel';
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const state=()=>page.evaluate(()=>{const p=window.channelEditorActiveProbe;return{writes:p.writes,settled:p.settled,forbidden:p.forbidden,channels:window.channelFixture.catalog.channels.map(c=>c.name)};});
  const back=async editor=>{
    await page.goBack({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/model-groups');await frame();
    await page.getByRole('link',{name:'模型组',exact:true}).focus();await page.keyboard.press('Tab');
    const save=editor.getByRole('button',{name:'保存',exact:true});
    return {visible:await editor.isVisible(),raw:await page.locator('[role="dialog"]').count(),secretInDom:await page.locator('input').evaluateAll((nodes,secret)=>nodes.some(node=>node.value===secret),secret),
      saveEnabled:await save.isVisible()&&await save.isEnabled(),trapped:await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]')),route:new URL(page.url()).hash};
  };
  const forward=async()=>{await page.goForward({waitUntil:'commit'});await page.waitForURL(u=>u.hash==='#/harness/cursor');await frame();};
  const cases=[];
  for(const mode of ['unsaved-edit','unsaved-create','unsaved-headers','pending-create-success','pending-create-hidden','pending-edit-failure']){
    const entry=new URL(root.href);entry.searchParams.set('channelEditorRouteCase',mode);
    await page.goto(entry.href);await page.setViewportSize({width:980,height:720});
    await page.getByRole('link',{name:/^Cursor/}).waitFor({timeout:120000});
    const expected='Synthetic channel draft '+mode;
    await page.evaluate(({mode,expected,secret,path,channelId})=>{
      const fixture=window.channelFixture;
      fixture.catalog={selection:{mode:'all'},channels:[{id:channelId,name:'Synthetic route channel',type:'openai',base_url:'https://fixture.invalid/channel',api_key:'fictional-original',use_full_url:false,openai_endpoint:'/v1/responses',custom_headers_enabled:false,custom_headers:{},sort_order:0,model_hashes:[],created_at_ms:1,updated_at_ms:1}]};
      const prior=window.fetch;
      const p=window.channelEditorActiveProbe={writes:[],settled:[],forbidden:[],release:null,hold:mode.startsWith('pending')};
      window.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method??'GET';
        const allowed=(mode.startsWith('pending-create')&&url.pathname===path&&method==='POST')||(mode==='pending-edit-failure'&&url.pathname===path+'/'+channelId&&method==='PUT');
        if(allowed){
          const body=JSON.parse(String(init.body));
          if(body.name!==expected||body.api_key!==secret||body.base_url!=='https://fixture.invalid/draft'){
            p.forbidden.push('unexpected synthetic channel body');return Promise.resolve(Response.json({message:'Fixture blocks unknown channel body'},{status:400}));
          }
          p.writes.push(method);
          const fail=mode==='pending-edit-failure'&&p.writes.length===1;
          const reply=()=>{p.settled.push(fail?503:mode.startsWith('pending-create')?201:200);return fail?Promise.resolve(Response.json({message:'Synthetic channel save refusal'},{status:503})):prior(input,init);};
          if(p.hold){p.hold=false;return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(reply());};});}
          return reply();
        }
        if(url.pathname==='/__byok-api__/api/settings/commit'&&method==='GET')return Promise.resolve(Response.json({model_id:'',prompt:'',prompt_locale:'zh-CN',default_prompt:'Synthetic default'}));
        if(method!=='GET'){p.forbidden.push(method+' '+url.pathname);return Promise.resolve(Response.json({message:'Fixture blocks other writes/discovery/test'},{status:400}));}
        return prior(input,init);
      };
    },{mode,expected,secret,path,channelId});
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refresh();});
    await page.getByRole('link',{name:/^Cursor/}).click({noWaitAfter:true});await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const create=mode.includes('create');
    if(create)await page.getByRole('button',{name:'新建渠道',exact:true}).click();
    else await page.getByRole('button',{name:/^Synthetic route channel ·/}).locator('..').locator('..').getByRole('button',{name:'编辑渠道',exact:true}).click();
    const editor=page.getByRole('dialog',{name:create?'新建渠道':'编辑渠道',exact:true});
    const name=editor.getByRole('textbox',{name:'渠道名称',exact:true});
    const key=editor.getByRole('textbox',{name:/^API Key(?: 显示敏感内容)?$/});
    const save=editor.getByRole('button',{name:'保存',exact:true});
    const cancel=editor.getByRole('button',{name:'取消',exact:true});
    await name.fill(expected);await editor.getByRole('textbox',{name:'服务器地址',exact:true}).fill('https://fixture.invalid/draft');await key.fill(secret);
    const headerText='{ synthetic route header';
    const headerMarker='synthetic route header';
    const headers=editor.locator('.monaco-editor .view-lines');
    const hasHeaderMarker=async()=>String(await headers.textContent()).replaceAll('\u00a0',' ').includes(headerMarker);
    let headersUndoControl=null;
    if(mode==='unsaved-headers'){
      await editor.getByRole('checkbox',{name:'自定义 Headers',exact:true}).press('Space');
      await headers.waitFor();
      await headers.click();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.insertText(headerText);await frame();
      check(await hasHeaderMarker(),'fictional header draft setup failed');
      await page.keyboard.press('ControlOrMeta+z');await frame();const undoControl=!await hasHeaderMarker();
      await page.keyboard.press('ControlOrMeta+Shift+z');await frame();let redoControl=await hasHeaderMarker();
      if(!redoControl){await page.keyboard.press('ControlOrMeta+y');await frame();redoControl=await hasHeaderMarker();}
      headersUndoControl=undoControl&&redoControl;
      // Ensure the same actual typed draft is present before history even if the
      // local keyboard environment did not provide a usable Undo control.
      if(!redoControl){await headers.click();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.insertText(headerText);await frame();}
      check(await hasHeaderMarker(),'header text not present before navigation');
    }
    const draftExists=()=>page.evaluate(async marker=>{
      const {hasDraft}=await import('/__byok-api__/tests/browser/model-json-undo-inspect.ts');
      return hasDraft(marker);
    },headerMarker);
    if(mode==='pending-create-hidden'){
      await editor.getByRole('checkbox',{name:'自定义 Headers',exact:true}).press('Space');
      await headers.waitFor();await headers.click();await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText(JSON.stringify({'x-fixture':headerMarker}));await frame();
      await name.focus();await frame();
      check(await draftExists(),'synthetic header model missing before hidden save');
    }
    if(mode.startsWith('pending')){await save.press('Enter');await page.waitForFunction(()=>typeof window.channelEditorActiveProbe.release==='function');}
    const inactive=await back(editor);
    if(mode==='unsaved-headers'||mode==='pending-create-hidden'){
      // Activity disconnects the editor effects after a 200 ms transition.
      await page.waitForTimeout(500);
      check(await draftExists(),'hiding the editor disposed the pending draft');
    }
    let pendingProgress=false,headersUndoPreserved=null;
    if(mode==='pending-edit-failure'){await page.evaluate(()=>window.channelEditorActiveProbe.release());await page.waitForFunction(()=>window.channelEditorActiveProbe.settled.length===1);await frame();}
    if(mode==='pending-create-hidden'){
      await page.evaluate(()=>window.channelEditorActiveProbe.release());
      await page.waitForFunction(async()=>{
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
        return window.channelEditorActiveProbe.settled.length===1&&!appStore.getSnapshot().cursorBusy;
      });await frame();
      check(!await draftExists(),'a save completed while hidden leaked its header model');
    }
    await forward();
    if(mode==='pending-create-hidden'){
      check(await editor.count()===0,'completed hidden save reopened its dialog');
    }else if(mode==='pending-create-success'){
      pendingProgress=await editor.isVisible()&&await cancel.isDisabled();
      await page.evaluate(()=>window.channelEditorActiveProbe.release());await editor.waitFor({state:'hidden'});
    }else{
      await editor.waitFor();
      check(await name.inputValue()===expected&&await key.inputValue()===secret,'return discarded channel draft/fictional key');
      if(mode==='unsaved-headers'){
        await headers.waitFor();
        check(await hasHeaderMarker(),'return lost the unconfirmed header text');
        await headers.click();await page.keyboard.press('ControlOrMeta+z');await frame();
        const undone=!await hasHeaderMarker();
        await page.keyboard.press('ControlOrMeta+Shift+z');await frame();let redone=await hasHeaderMarker();
        if(!redone){await page.keyboard.press('ControlOrMeta+y');await frame();redone=await hasHeaderMarker();}
        headersUndoPreserved=undone&&redone;
      }
      if(mode==='pending-edit-failure'){await save.press('Enter');await editor.waitFor({state:'hidden'});}
      else{await cancel.click();await editor.waitFor({state:'hidden'});}
    }
    if(mode==='unsaved-headers')check(!await draftExists(),'cancel leaked the channel header model');
    const final=await state();
    check(!final.forbidden.length&&final.writes.length===(mode.startsWith('unsaved')?0:mode.startsWith('pending-create')?1:2),'unexpected synthetic write: '+JSON.stringify(final));
    if(mode==='pending-edit-failure')check(final.settled.join()==='503,200'&&final.channels.includes(expected),'fresh explicit retry did not save channel draft');
    if(mode.startsWith('pending-create'))check(final.settled.join()==='201'&&final.channels.includes(expected),'confirmed fake channel create did not settle');
    cases.push({mode,inactive,pendingProgress,headersUndoControl,headersUndoPreserved,final});
  }
  check(cases.every(c=>!c.inactive.visible&&c.inactive.raw===0&&!c.inactive.secretInDom&&!c.inactive.saveEnabled&&!c.inactive.trapped)&&cases.find(c=>c.mode.startsWith('pending-create')).pendingProgress&&cases.find(c=>c.mode==='unsaved-headers').headersUndoControl&&cases.find(c=>c.mode==='unsaved-headers').headersUndoPreserved,'Inactive channel editor leaked on model-groups route: '+JSON.stringify(cases));
  return {passed:true,cases,scope:'Real channel editing UI/history with fully synthetic channel settings and fake secret; no real provider/discovery/save'};
}
