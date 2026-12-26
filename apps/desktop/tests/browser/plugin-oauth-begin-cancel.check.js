async page => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const outcomes=[];
  for(const mode of ['cancel','cancel-reopen','temporary-route','ordinary']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&beginCase='+mode+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(()=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      fixture.plugin.resources[0].add=[{id:'synthetic-begin',type:'oauth2.authorization-code',displayName:'Synthetic authorization',description:null}];
      const probe=window.beginCancelFixture={begins:[],opens:[],polls:[],pending:{},forbidden:[],background:0};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='POST'&&path.endsWith('/resources/account/add/synthetic-begin/begin')){
          const n=probe.begins.length+1;
          probe.begins.push(n);
          return new Promise(resolve=>{probe.pending[n]=()=>{delete probe.pending[n];resolve(Response.json({sessionId:'synthetic-begin-'+n,userCode:null,
            verificationUrl:'http://127.0.0.1:9/synthetic-'+n,verificationUrlComplete:null,expiresAtMs:Date.now()+120000,pollIntervalMs:3000}));};});
        }
        if(method==='POST'&&path.endsWith('/desktop/open-external-url')){
          probe.opens.push(JSON.parse(init.body).url);
          return Promise.resolve(new Response(null,{status:204}));
        }
        if(method==='POST'&&/\/api\/plugins\/oauth\/synthetic-begin-\d+\/poll$/.test(path)){
          probe.polls.push(path.split('/').at(-2));
          return Promise.resolve(Response.json({status:'pending',pollIntervalMs:3000}));
        }
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          probe.background++;
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
        }
        if(method!=='GET'){
          probe.forbidden.push([method,path]);
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked all other operations'},{status:403}));
        }
        return original(input,init);
      };
      location.hash='/plugins';
    });
    const add=page.getByRole('button',{name:'添加账号',exact:true});
    await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    await add.waitFor();
    const dialog=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
    const start=dialog.getByRole('button',{name:'开始登录',exact:true});
    const cancel=dialog.getByRole('button',{name:'取消',exact:true});
    const waiting=dialog.getByRole('button',{name:'等待网页端确认授权中…',exact:true});
    const snapshot=()=>page.evaluate(()=>({begins:window.beginCancelFixture.begins,opens:window.beginCancelFixture.opens,polls:window.beginCancelFixture.polls,forbidden:window.beginCancelFixture.forbidden}));
    const launch=async n=>{
      await add.click();await start.click();
      await page.waitForFunction(n=>typeof window.beginCancelFixture.pending[n]==='function',n);
    };
    const release=n=>page.evaluate(n=>window.beginCancelFixture.pending[n](),n);
    await launch(1);
    if(mode==='cancel'||mode==='cancel-reopen'){
      await cancel.click();await dialog.waitFor({state:'hidden'});
      if(mode==='cancel-reopen')await launch(2);
      await release(1);await frames();await page.waitForTimeout(300);
      const afterOld=await snapshot();
      if(mode==='cancel-reopen'){
        await release(2);await waiting.waitFor();await page.waitForFunction(()=>window.beginCancelFixture.opens.some(url=>url.endsWith('synthetic-2')));
      }
      const after=await snapshot();
      outcomes.push({mode,afterOld,after,dialogVisible:await dialog.isVisible()});
      if(await dialog.isVisible())await cancel.click();
    }else{
      if(mode==='temporary-route'){
        await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await frames();
        await release(1);await frames();
        await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');
      }else await release(1);
      await waiting.waitFor();
      await page.waitForFunction(()=>window.beginCancelFixture.opens.length===1);
      const after=await snapshot();
      outcomes.push({mode,after,dialogVisible:await dialog.isVisible()});
      await cancel.click();await dialog.waitFor({state:'hidden'});
    }
  }
  console.log('SYNTHETIC BEGIN CANCEL',JSON.stringify(outcomes));
  const expected=['http://127.0.0.1:9/synthetic-1'];
  const invalid=outcomes.filter(r=>r.after.forbidden.length||(
    r.mode==='cancel'?(r.after.opens.length!==0||r.dialogVisible):
    r.mode==='cancel-reopen'?(r.afterOld.opens.length!==0||JSON.stringify(r.after.opens)!==JSON.stringify(['http://127.0.0.1:9/synthetic-2'])||r.after.begins.length!==2):
    JSON.stringify(r.after.opens)!==JSON.stringify(expected)||r.after.begins.length!==1||!r.dialogVisible
  ));
  // A device-code clipboard write may already be legitimately in flight
  // when the user closes the visit. Its completion must not open the browser.
  await page.addInitScript(()=>{
    if(new URLSearchParams(location.search).get('beginCase')!=='copy-cancel')return;
    Object.defineProperty(navigator,'userAgent',{configurable:true,get:()=> 'Macintosh'});
    Object.defineProperty(window,'isTauri',{configurable:true,value:true});
    const probe=window.nativeCopyCancel={clipboard:0,release:null,unexpected:[]};
    Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,value:{
      async invoke(command){
        if(command==='plugin:clipboard-manager|write_text'){
          probe.clipboard++;
          return new Promise(resolve=>{probe.release=resolve;});
        }
        if(command==='plugin:updater|check'||command==='check_portable_update')return null;
        probe.unexpected.push(command);
        throw new Error('Synthetic native fixture blocked external command');
      }
    }});
  });
  await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&beginCase=copy-cancel#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
  await page.evaluate(async()=>{
    const fixture=window.managerFixture;
    fixture.plugin.resources[0].canRefresh=false;
    fixture.plugin.resources[0].add=[{id:'synthetic-copy-cancel',type:'oauth2.0',displayName:'Synthetic device authorization',description:null}];
    const probe=window.copyCancelAudit={begins:0,opens:0,polls:0,forbidden:[]};
    const original=window.fetch;
    window.fetch=(input,init)=>{
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      const method=init?.method||(input instanceof Request?input.method:'GET');
      if(method==='POST'&&path.endsWith('/resources/account/add/synthetic-copy-cancel/begin')){
        probe.begins++;
        return Promise.resolve(Response.json({sessionId:'synthetic-copy-cancel',userCode:'FAKE-CANCEL-CODE',verificationUrl:'http://127.0.0.1:9/synthetic-copy-cancel',verificationUrlComplete:null,expiresAtMs:Date.now()+120000,pollIntervalMs:6000}));
      }
      if(method==='POST'&&path.endsWith('/desktop/open-external-url')){probe.opens++;return Promise.resolve(new Response(null,{status:204}));}
      if(method==='POST'&&path.endsWith('/oauth/synthetic-copy-cancel/poll')){probe.polls++;return Promise.resolve(Response.json({status:'pending',pollIntervalMs:6000}));}
      if(method!=='GET'){probe.forbidden.push([method,path]);return Promise.resolve(Response.json({message:'Synthetic device fixture blocked writes'},{status:403}));}
      return original(input,init);
    };
    const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
  });
  await page.getByRole('button',{name:'添加账号',exact:true}).click();
  const device=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
  await device.getByRole('button',{name:'开始登录',exact:true}).click();
  await page.waitForFunction(()=>typeof window.nativeCopyCancel.release==='function');
  await device.getByRole('button',{name:'取消',exact:true}).click();await device.waitFor({state:'hidden'});
  await page.evaluate(()=>window.nativeCopyCancel.release());await frames();await page.waitForTimeout(300);
  const copy=await page.evaluate(()=>({...window.copyCancelAudit,clipboard:window.nativeCopyCancel.clipboard,unexpected:window.nativeCopyCancel.unexpected}));
  console.log('SYNTHETIC COPY CANCEL',JSON.stringify(copy));
  check(invalid.length===0,'Late synthetic Begin opened authorization after explicitly abandoned visit: '+JSON.stringify(invalid));
  check(copy.begins===1&&copy.opens===0&&copy.clipboard===1&&copy.forbidden.length===0&&copy.unexpected.length===0,
    'Late synthetic clipboard response opened an abandoned visit: '+JSON.stringify(copy));
  return {passed:true,cases:outcomes.length+1,outcomes,copy,realOAuth:0};
}
