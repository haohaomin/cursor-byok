async page => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const outcomes=[];
  for(const mode of ['idle-resume','inflight-pending','inflight-completed','closed-inflight']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&oauthRoute='+mode+'#/settings',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(mode=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      fixture.plugin.resources[0].add=[{id:'synthetic-resume',type:'oauth2.authorization-code',displayName:'Synthetic authorization',description:null}];
      const probe=window.oauthRouteFixture={begins:0,opens:0,polls:[],release:null,completed:false,completedIds:[],deny:false,forbidden:[],background:0};
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='POST'&&path.endsWith('/resources/account/add/synthetic-resume/begin')){
          probe.begins++;
          return Promise.resolve(Response.json({sessionId:'synthetic-route-session-'+probe.begins,userCode:null,verificationUrl:'http://127.0.0.1:9/synthetic',verificationUrlComplete:null,expiresAtMs:Date.now()+120000,pollIntervalMs:1000}));
        }
        if(method==='POST'&&path.endsWith('/desktop/open-external-url')){
          probe.opens++;
          return Promise.resolve(new Response(null,{status:204}));
        }
        if(method==='POST'&&/\/api\/plugins\/oauth\/synthetic-route-session-\d+\/poll$/.test(path)){
          const id=path.split('/').at(-2);
          probe.polls.push(id);
          const pending=()=>Response.json({status:'pending',pollIntervalMs:2500});
          if(probe.completedIds.includes(id))return Promise.resolve(Response.json({status:'failed',message:'Synthetic authorization session no longer exists'}));
          if(probe.polls.length===1&&mode!=='idle-resume'){
            return new Promise(resolve=>{probe.release=()=>{probe.release=null;
              if(mode==='inflight-completed'||mode==='closed-inflight'){probe.completed=true;probe.completedIds.push(id);fixture.add('synthetic-added');resolve(Response.json({status:'completed',added:1,updated:0,modelSyncError:null}));}
              else resolve(pending());
            };});
          }
          if(probe.deny)return Promise.resolve(Response.json({status:'denied',message:'Synthetic authorization denied'}));
          return Promise.resolve(pending());
        }
        if(method==='PATCH'&&path==='/__byok-api__/api/settings/commit'){
          probe.background++;
          return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated settings write'},{status:403}));
        }
        if(method!=='GET'){probe.forbidden.push([method,path]);return Promise.resolve(Response.json({message:'Synthetic fixture blocked all other writes'},{status:403}));}
        return original(input,init);
      };
      location.hash='/plugins';
    },mode);
    const add=page.getByRole('button',{name:'添加账号',exact:true});
    await page.getByRole('button',{name:'账号管理',exact:true}).waitFor();
    await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
    await add.waitFor(); await add.click();
    const dialog=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
    await dialog.getByRole('button',{name:'开始登录',exact:true}).click();
    await page.waitForFunction(()=>window.oauthRouteFixture.polls.length===1&&window.oauthRouteFixture.opens===1);
    await frames();
    const snapshot=()=>page.evaluate(()=>({begins:window.oauthRouteFixture.begins,opens:window.oauthRouteFixture.opens,polls:[...window.oauthRouteFixture.polls],completed:window.oauthRouteFixture.completed,forbidden:window.oauthRouteFixture.forbidden}));
    const before=await snapshot();
    if(mode==='closed-inflight'){
      // Closing the dialog, unlike route suspension, retires the old card
      // permanently. Its late one-shot completion cannot close a fresh card.
      await dialog.getByRole('button',{name:'取消',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      await add.click(); await dialog.getByRole('button',{name:'开始登录',exact:true}).click();
      await page.waitForFunction(()=>window.oauthRouteFixture.begins===2&&window.oauthRouteFixture.opens===2&&window.oauthRouteFixture.polls.length===2);
      await page.evaluate(()=>window.oauthRouteFixture.release());
      await frames();
      check(await dialog.isVisible()&&await dialog.getByRole('button',{name:'等待网页端确认授权中…',exact:true}).isDisabled(),'Late old terminal reply closed or changed the fresh dialog');
      await page.evaluate(()=>{window.oauthRouteFixture.deny=true;});
      await dialog.getByRole('alert').filter({hasText:'Synthetic authorization denied'}).waitFor();
      const after=await snapshot();
      check(after.begins===2&&after.opens===2&&after.completed&&JSON.stringify(after.polls)===JSON.stringify(['synthetic-route-session-1','synthetic-route-session-2','synthetic-route-session-2'])&&after.forbidden.length===0,
        'Closed-session reply crossed into the new authorization: '+JSON.stringify(after));
      outcomes.push({mode,before,after,passed:true,dialogVisible:true});
      await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'});
      continue;
    }
    await page.goBack();await page.waitForFunction(()=>location.hash==='#/settings');await frames();
    await page.waitForTimeout(1300);
    const away=await snapshot();
    if(mode==='inflight-completed'){
      await page.evaluate(()=>window.oauthRouteFixture.release());await frames();await page.waitForTimeout(200);
    }else{
      await page.evaluate(()=>{window.oauthRouteFixture.deny=true;});
    }
    await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');await frames();
    if(mode==='inflight-pending'){
      await page.evaluate(async()=>{const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();});
      await page.waitForTimeout(1300);
      const stillPending=await snapshot();
      check(stillPending.polls.length===1,'Re-entry duplicated an in-flight poll: '+JSON.stringify(stillPending));
      await page.evaluate(()=>window.oauthRouteFixture.release());
    }
    const deadline=performance.now()+8500;
    let passed=false;
    while(performance.now()<deadline){
      if(mode==='inflight-completed'){
        if(!await dialog.isVisible()&&await page.getByText(/4 个账号/).isVisible()){passed=true;break;}
      }else if(await dialog.getByRole('alert').filter({hasText:'Synthetic authorization denied'}).isVisible()){passed=true;break;}
      await page.waitForTimeout(100);
    }
    const after=await snapshot();
    outcomes.push({mode,before,away,after,passed,dialogVisible:await dialog.isVisible()});
    if(await dialog.isVisible())await dialog.getByRole('button',{name:'取消',exact:true}).click();
  }
  console.log('SYNTHETIC OAUTH ROUTE',JSON.stringify(outcomes));
  const invalid=outcomes.filter(r=>r.mode!=='closed-inflight'&&(!r.passed||r.before.begins!==1||r.away.polls.length!==1||r.after.begins!==1||r.after.opens!==1||
    r.after.forbidden.length!==0||r.after.polls.some(id=>id!=='synthetic-route-session-1')||
    r.after.polls.length!==(r.mode==='inflight-completed'?1:2)));
  check(invalid.length===0,'Existing synthetic authorization failed to resume or duplicated a poll: '+JSON.stringify(invalid));
  return {passed:true,cases:outcomes.length,outcomes,realOAuth:0};
}
