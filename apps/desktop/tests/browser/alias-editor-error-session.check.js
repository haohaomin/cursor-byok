// Synthetic rejected saves only. The current editor must own its receipt;
// an unrelated editor session must not announce a page-level error.
async page => {
  const errors=['Synthetic edit A refused','Synthetic retry A refused','Synthetic settings refused','Synthetic route save refused'];
  let network=0;
  const f=new URL('/__byok-api__/tests/browser/aliases.html?locale=zh-CN#/settings',page.url());
  await page.route(url=>url.pathname.startsWith('/__byok-api__/api/'),r=>{network++;return r.abort();});
  await page.setViewportSize({width:1000,height:760});
  await page.goto(f.href,{waitUntil:'domcontentloaded'});
  await page.getByRole('heading',{name:'设置',exact:true}).waitFor();
  await page.evaluate(errors=>{
    window.aliasFixture.aliases=['A','B'].map((letter,i)=>({id:'alias:editor-feedback-'+letter,display_name:'Inert feedback '+letter,description:'',enabled:false,sticky:true,return_mode:'new_sessions',sort_order:i,created_at_ms:1,updated_at_ms:1,targets:[]}));
    const original=window.fetch;
    const audit=window.editFeedbackAudit={writes:[],denied:0,consumed:0,reads:0,release:null};
    window.fetch=async(input,init)=>{
      const pathname=decodeURIComponent(new URL(input instanceof Request?input.url:input,location.href).pathname);
      const method=init?.method||(input instanceof Request?input.method:'GET');
      const prefix='/__byok-api__/api/aliases';
      if(method==='GET'){
        const res=await original(input,init);
        if(pathname===prefix)audit.reads++;
        return res;
      }
      const ix=audit.writes.length;
      const expected=ix===2?['PATCH',prefix+'/settings']:['PUT',prefix+'/alias:editor-feedback-A'];
      if(ix>=errors.length||method!==expected[0]||pathname!==expected[1]){
        audit.denied++;return Response.json({message:'Unexpected write blocked'},{status:405});
      }
      const status=[503,409,503,503][ix];
      audit.writes.push({method,pathname,status,body:JSON.parse(String(init.body))});
      if(ix===1)await new Promise(resolve=>{audit.release=()=>{audit.release=null;resolve();};});
      const res=Response.json({message:errors[ix]},{status});
      const read=res.text.bind(res);
      res.text=async()=>{const body=await read();audit.consumed++;return body;};
      return res;
    };
    location.hash='/model-groups';
  },errors);
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const group=name=>page.locator('main strong').filter({hasText:new RegExp('^Inert feedback '+name+'$')}).locator('..');
  const edit=page.getByRole('dialog',{name:'编辑模型组',exact:true});
  const settings=page.getByRole('dialog',{name:'模型组设置',exact:true});
  const open=async kind=>{
    if(kind==='new'||kind==='settings')await page.getByRole('button',{name:kind==='new'?'新建模型组':'模型组设置',exact:true}).click();
    else await group(kind).getByRole('button',{name:'编辑',exact:true}).click();
    const d=kind==='settings'?settings:edit;await d.waitFor();return d;
  };
  const field=edit.getByRole('textbox',{name:'模型组名称',exact:true});
  const timing=settings.getByRole('spinbutton',{name:'授权失败冷却（秒）',exact:false});
  const close=async d=>{await d.getByRole('button',{name:'取消',exact:true}).click();await d.waitFor({state:'hidden'});};
  const local=d=>d.getByRole('alert').allTextContents();
  const one=(xs,s)=>xs.length===1&&xs[0].includes(s);
  const button=d=>d.getByRole('button',{name:'保存',exact:true});
  const settled=async(d,n)=>{await page.waitForFunction(n=>window.editFeedbackAudit.consumed===n,n);await button(d).locator('xpath=self::button[not(@disabled)]').waitFor();await frame();};
  const observations={},checks={};
  await open('A');await field.fill('Unsaved synthetic A');await button(edit).click();await settled(edit,1);
  observations.failed=await local(edit);
  checks.ownFailedSaveVisible=one(observations.failed,errors[0])&&await field.inputValue()==='Unsaved synthetic A';
  await button(edit).click();await page.waitForFunction(()=>!!window.editFeedbackAudit.release);await frame();
  observations.pending=await local(edit);
  checks.retryRetiresOldReceipt=observations.pending.length===0&&await field.isDisabled();
  await page.evaluate(()=>window.editFeedbackAudit.release());await settled(edit,2);
  observations.retried=await local(edit);
  checks.retryReportsNewFailure=one(observations.retried,errors[1])&&await field.inputValue()==='Unsaved synthetic A';
  await close(edit);
  checks.pageRetainsLatestFeedbackOnClose=await page.locator('main [role=alert]').filter({hasText:errors[1]}).isVisible();
  for(const kind of ['B','new','settings','A']){
    const d=await open(kind);observations['fresh'+kind]=await local(d);
    checks['fresh'+kind+'DoesNotInheritFailedSave']=observations['fresh'+kind].length===0;
    if(kind==='B')checks.otherDraftNotChanged=await field.inputValue()==='Inert feedback B';
    await close(d);
  }
  await open('settings');await timing.fill('901');await button(settings).click();await settled(settings,3);
  observations.failedSettings=await local(settings);
  checks.ownSettingsFailureVisible=one(observations.failedSettings,errors[2])&&await timing.inputValue()==='901';
  await close(settings);await open('A');observations.afterSettings=await local(edit);
  checks.editDoesNotDisplaySettingsError=observations.afterSettings.length===0;await close(edit);
  await open('settings');observations.freshSettingsAgain=await local(settings);
  checks.newSettingsSessionHasNoOldReceipt=observations.freshSettingsAgain.length===0&&await timing.inputValue()==='600';await close(settings);
  // Separate route control: avoid mixing page refresh (which can clear its own
  // notice) with tests for fresh editor sessions above.
  await open('A');await field.fill('Unsaved route draft');await button(edit).click();await settled(edit,4);
  checks.routePrecondition=one(await local(edit),errors[3])&&await field.inputValue()==='Unsaved route draft';
  const reads=await page.evaluate(()=>window.editFeedbackAudit.reads);
  await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await edit.waitFor({state:'hidden'});await page.waitForTimeout(630);
  await page.goForward();await edit.waitFor();await page.waitForFunction(n=>window.editFeedbackAudit.reads>n,reads);await frame();
  observations.returned=await local(edit);
  checks.sameDraftRetainsOwnErrorAfterRefresh=one(observations.returned,errors[3])&&await field.inputValue()==='Unsaved route draft';await close(edit);
  const audit=await page.evaluate(()=>({writes:window.editFeedbackAudit.writes,consumed:window.editFeedbackAudit.consumed,denied:window.editFeedbackAudit.denied,held:!!window.editFeedbackAudit.release,groups:window.aliasFixture.aliases.map(a=>a.display_name),setting:window.aliasFixture.settings.authorization_seconds}));
  checks.onlyFourRejectedWritesNoMutation=audit.writes.map(w=>w.status).join(',')==='503,409,503,503'&&audit.consumed===4&&!audit.denied&&!audit.held&&!network&&audit.groups.join(',')==='Inert feedback A,Inert feedback B'&&audit.setting===600;
  return {passed:Object.values(checks).every(Boolean),checks,observations,audit,network,boundary:'Actual model-group component; all mutation receipts synthetic and rejected'};
}
