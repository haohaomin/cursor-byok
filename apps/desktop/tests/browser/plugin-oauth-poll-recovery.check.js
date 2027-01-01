async page => {
  const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const outcomes=[];
  for(const mode of ['healthy','recover','consecutive-failures','recover-twice','terminal-denied']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&oauthRecovery='+mode+'#/plugins',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture,group=f.plugin.resources[0];
      group.canRefresh=false;
      group.add=[{id:'synthetic-poll-recovery',type:'oauth2.authorization-code',displayName:'Synthetic polling',description:null}];
      const fakeUrl='http://127.0.0.1:9/synthetic-poll-recovery';
      const fakeSession='synthetic-poll-recovery-session';
      const audit=window.pollRecoveryAudit={begins:0,opens:0,polls:0,receipts:[],blocked:[],release:null};
      const fake=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        if(u.origin===location.origin&&method==='POST'&&u.pathname==='/__byok-api__/api/plugins/fixture.manager/resources/account/add/synthetic-poll-recovery/begin'){
          audit.begins++;
          return Promise.resolve(Response.json({sessionId:fakeSession,userCode:null,verificationUrl:fakeUrl,verificationUrlComplete:null,expiresAtMs:Date.now()+120000,pollIntervalMs:1000}));
        }
        if(u.origin===location.origin&&method==='POST'&&u.pathname==='/__byok-api__/api/desktop/open-external-url'&&JSON.parse(String(init?.body??'{}')).url===fakeUrl){
          audit.opens++;return Promise.resolve(new Response(null,{status:204}));
        }
        if(u.origin===location.origin&&method==='POST'&&u.pathname==='/__byok-api__/api/plugins/oauth/'+fakeSession+'/poll'){
          const n=++audit.polls;
          return new Promise(resolve=>{
            if(audit.release)throw new Error('Synthetic duplicate poll');
            audit.release=kind=>{
              audit.release=null;audit.receipts.push({n,kind});
              if(kind==='transport')resolve(Response.json({message:'Synthetic polling transport failure '+n},{status:503}));
              else if(kind==='denied')resolve(Response.json({status:'denied',message:'Synthetic terminal denial'}));
              else if(kind==='pending')resolve(Response.json({status:'pending',pollIntervalMs:1000}));
              else throw new Error('Unexpected synthetic receipt kind');
            };
          });
        }
        if(u.origin!==location.origin||method!=='GET'){
          audit.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:'Synthetic fixture blocked unrelated traffic'},{status:403}));
        }
        return fake(input,init);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
    });
    const add=page.getByRole('button',{name:'添加账号',exact:true});
    await add.click();
    const dialog=page.getByRole('dialog',{name:'添加 Account refresh fixture 账号',exact:true});
    await dialog.getByRole('button',{name:'开始登录',exact:true}).click();
    const wait=dialog.getByRole('button',{name:'等待网页端确认授权中…',exact:true});
    const opener=dialog.getByRole('button',{name:'打开授权网页',exact:true});
    const transport=dialog.getByRole('alert').filter({hasText:'Synthetic polling transport failure'});
    const denial=dialog.getByRole('alert').filter({hasText:'Synthetic terminal denial'});
    const release=async(kind,n)=>{
      await page.waitForFunction(n=>window.pollRecoveryAudit.polls===n&&typeof window.pollRecoveryAudit.release==='function',n);
      await page.evaluate(kind=>window.pollRecoveryAudit.release(kind),kind);
      await frames();
    };
    await page.waitForFunction(()=>window.pollRecoveryAudit.begins===1&&window.pollRecoveryAudit.opens===1);
    let n=0;
    const evidence=[];
    const reject=async()=>{
      await release('transport',++n);
      const currentError=dialog.getByRole('alert').filter({hasText:'Synthetic polling transport failure '+n});
      await currentError.waitFor();
      const errorColor=await currentError.evaluate(element=>{
        const reference=document.createElement('span');
        reference.style.color='var(--vscode-errorForeground, #f48771)';
        element.parentElement.append(reference);
        const matches=getComputedStyle(element).color===getComputedStyle(reference).color;
        reference.remove();
        return matches;
      });
      check(errorColor,'Login error inherited the description color');
      evidence.push({receipt:'transport',n,errorVisible:await currentError.isVisible(),waitDisabled:await wait.isDisabled()});
    };
    const pending=async()=>{
      await release('pending',++n);
      // A new held poll proves the prior pending reply has been consumed
      // and another retry scheduled, without racing the component render.
      await page.waitForFunction(n=>window.pollRecoveryAudit.polls===n+1&&typeof window.pollRecoveryAudit.release==='function',n);
      await frames();
      evidence.push({receipt:'pending',n,transportVisible:await transport.isVisible(),waitDisabled:await wait.isDisabled(),openerEnabled:await opener.isEnabled()});
    };
    if(mode==='healthy')await pending();
    else if(mode==='recover'){
      await reject();await pending();
    }else if(mode==='consecutive-failures'){
      await reject();await reject();await pending();
    }else if(mode==='recover-twice'){
      await reject();await pending();await reject();await pending();
    }else{
      await reject();
      await release('denied',++n);
      await denial.waitFor();
      evidence.push({receipt:'denied',n,terminalVisible:await denial.isVisible(),transportVisible:await transport.isVisible(),startEnabled:await dialog.getByRole('button',{name:'开始登录',exact:true}).isEnabled()});
    }
    const audit=await page.evaluate(()=>({begins:window.pollRecoveryAudit.begins,opens:window.pollRecoveryAudit.opens,polls:window.pollRecoveryAudit.polls,receipts:window.pollRecoveryAudit.receipts,blocked:window.pollRecoveryAudit.blocked}));
    check(audit.begins===1&&audit.opens===1&&audit.blocked.length===0,'Unexpected synthetic operation');
    const passed=evidence.every(v=>v.receipt==='transport'?v.errorVisible&&v.waitDisabled:
      v.receipt==='pending'?!v.transportVisible&&v.waitDisabled&&v.openerEnabled:
      v.terminalVisible&&!v.transportVisible&&v.startEnabled)
      &&audit.receipts.length===n&&audit.polls===n+(mode==='terminal-denied'?0:1);
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    // Settle any remaining entirely synthetic held reply after cancel.
    await page.evaluate(()=>window.pollRecoveryAudit.release?.('pending'));
    await frames();
    const remainsClosed=!(await dialog.isVisible());
    outcomes.push({mode,passed:passed&&remainsClosed,evidence,audit,remainsClosed});
  }
  return {passed:outcomes.every(v=>v.passed),results:outcomes,realOAuth:0};
}
