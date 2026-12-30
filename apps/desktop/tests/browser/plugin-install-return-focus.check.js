// Only a fake picker and initial preview response; never confirm replacement.
async page => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await page.addInitScript(()=>{
    const audit=window.installFocusAudit={pickerCalls:0,previewCalls:[],blocked:[],nativeBlocked:[],pending:null};
    Object.defineProperty(window,"__TAURI_INTERNALS__",{configurable:true,value:{
      async invoke(command){
        if(command==="pick_plugin_directory"){
          const n=++audit.pickerCalls;
          if(new URLSearchParams(location.search).get("installFocus")==="picker-cancel")return null;
          return {path:"/fixture-inert-not-a-real-directory-"+n,ticket:"fixture-only-"+n};
        }
        if(command==="check_portable_update")return null;
        audit.nativeBlocked.push(command);throw new Error("Fixture blocked native command");
      },
    }});
  });
  const outcomes=[];
  for(const mode of ['keyboard-escape','pointer-cancel','picker-cancel','abandoned-route']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&installFocus='+mode+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    const add=page.getByRole('button',{name:'添加插件',exact:true});
    const busy=page.getByRole('button',{name:'正在安装插件…',exact:true});
    const reset=page.getByRole('button',{name:'恢复未初始化状态',exact:true});
    const dialog=page.getByRole('alertdialog',{name:'替换插件',exact:true});
    await add.waitFor();
    await page.evaluate(()=>{
      const audit=window.installFocusAudit,fake=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        if(u.origin===location.origin&&method==='POST'&&u.pathname==='/__byok-api__/api/plugins/install'){
          const b=JSON.parse(String(init?.body??'{}')),n=audit.pickerCalls;
          if(b.path==='/fixture-inert-not-a-real-directory-'+n&&b.ticket==='fixture-only-'+n&&!Object.hasOwn(b,'replacePluginId')&&!audit.pending){
            audit.previewCalls.push(n);
            return new Promise(resolve=>{audit.pending=()=>{
              audit.pending=null;
              resolve(Response.json({status:'exists',id:'fixture.synthetic-choice',name:'Fixture inert plugin',ticket:'inert-confirmation-'+n}));
            };});
          }
        }
        if(u.origin!==location.origin||method!=='GET'){
          audit.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Fixture blocked all non-preview operations'},{status:403}));
        }
        return fake(input,init);
      };
    });
    const remember=async()=>{
      await add.focus();
      const focused=await add.evaluate(el=>{window.installFocusOpener=el;return document.activeElement===el;});
      check(focused,'Adding plugin button was not focused before activation');
    };
    const activate=async keyboard=>{
      await remember();
      if(keyboard)await add.press('Enter');
      else await add.click();
    };
    const awaitPreview=async(n)=>{
      await page.waitForFunction(n=>window.installFocusAudit.previewCalls.at(-1)===n&&typeof window.installFocusAudit.pending==='function',n);
      await busy.waitFor();
      const status=await busy.evaluate(el=>({same:window.installFocusOpener===el,disabled:el.disabled,focused:document.activeElement===el}));
      check(status.same&&status.disabled,'Preview lost same DOM busy opener');
      check(await reset.isDisabled(),'Reset was not locked during preview');
      return status;
    };
    const release=()=>page.evaluate(()=>window.installFocusAudit.pending());
    const snapshot=()=>page.evaluate(()=>({pickerCalls:window.installFocusAudit.pickerCalls,previewCalls:window.installFocusAudit.previewCalls,blocked:window.installFocusAudit.blocked,nativeBlocked:window.installFocusAudit.nativeBlocked,pending:Boolean(window.installFocusAudit.pending)}));
    let before=null,closedFocus=null,routeGuard=null,pickerCancel=null;
    if(mode==='picker-cancel'){
      await activate(false);
      await page.waitForFunction(()=>window.installFocusAudit.pickerCalls===1);
      await add.waitFor();await frames();
      pickerCancel=await add.isEnabled()&&await reset.isEnabled()&&!(await dialog.isVisible());
    }else{
      await activate(mode==='keyboard-escape');
      before=await awaitPreview(1);
      if(mode==='abandoned-route'){
        await page.evaluate(()=>location.hash='/calls');
        await page.getByRole('heading',{name:'调用',exact:true}).waitFor();
        await release();await frames();
        const hidden=!(await dialog.isVisible());
        await page.evaluate(()=>location.hash='/plugins');
        await add.waitFor();await frames();
        const fresh=!await dialog.isVisible()&&await add.isEnabled()&&await reset.isEnabled();
        routeGuard={hidden,fresh};
        check(hidden&&fresh,'Stale replacement preview crossed routes');
        // Explicit fresh preview on the reentered route, new exact DOM opener.
        await activate(false);before=await awaitPreview(2);
      }
      await release();
      await dialog.waitFor();await frames();
      // The primary replacement control is NEVER clicked or activated.
      if(mode==='keyboard-escape')await page.keyboard.press('Escape');
      else await dialog.getByRole('button',{name:'取消',exact:true}).click();
      await dialog.waitFor({state:'hidden'});await frames();
      closedFocus=await add.evaluate(el=>({same:window.installFocusOpener===el,focused:document.activeElement===el,enabled:!el.disabled,visible:el.getClientRects().length>0,activeTag:document.activeElement?.tagName??null}));
    }
    const audit=await snapshot();
    const expectedCount=mode==='abandoned-route'?2:1;
    const auditSafe=audit.pickerCalls===expectedCount&&audit.previewCalls.join(',')===(mode==='picker-cancel'?'':mode==='abandoned-route'?'1,2':'1')&&audit.blocked.length===0&&audit.nativeBlocked.length===0&&!audit.pending;
    const passed=auditSafe&&(mode==='picker-cancel'?pickerCancel:Boolean(closedFocus?.same&&closedFocus.focused&&closedFocus.enabled&&closedFocus.visible))&&(!routeGuard||routeGuard.hidden&&routeGuard.fresh);
    outcomes.push({mode,passed,before,closedFocus,routeGuard,pickerCancel,audit});
  }
  return {passed:outcomes.every(v=>v.passed),results:outcomes,realInstalls:0,realReplacements:0,realPickers:0};
}
