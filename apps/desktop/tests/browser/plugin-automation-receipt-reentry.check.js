async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message)};
  const manager=page.getByRole('dialog',{name:'CodeBuddy action fixture 账号管理',exact:true});
  const opener=page.getByRole('button',{name:'账号管理',exact:true});
  const toggle=manager.getByRole('switch',{name:'每日自动执行 测试操作',exact:true});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const mode of ['visible','away-after-receipt','settle-away','put-rejected','later-authoritative-read']){
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-automation.html?receiptCase='+mode+'#/calls',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture?.plugin?.resources[0]?.actions.some(a=>a.id==='visible')));
    // All mutating requests in this fixture are rejected except the exact fake
    // automation PUT below. Even that PUT is completed in this page's memory.
    await page.evaluate(async mode=>{
      const fixture=window.managerFixture,group=fixture.plugin.resources[0];
      group.resources=group.resources.slice(0,1);
      const account=group.resources[0];
      if(account.id!=='a')throw new Error('unexpected fixture account');
      const old={enabled:false,lastSuccessDate:null,nextAttemptAtMs:null,lastRunAtMs:null,lastRunSucceeded:null};
      account.automations.visible={...old};
      const audit=window.automationReceiptAudit={writes:[],blocked:[],failedGets:0,successfulGets:0,putStatus:null,failReads:false,release:null};
      const fake=window.fetch;
      window.fetch=async (input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        const path=url.pathname;
        if(url.origin!==location.origin){audit.blocked.push([method,path]);return Response.json({message:'External blocked'},{status:403})}
        if(method==='GET'){
          if(path==='/__byok-api__/api/plugins'){
            if(audit.failReads){audit.failedGets++;return Response.json({message:'Synthetic descriptor read rejected'},{status:503})}
            audit.successfulGets++;
          }
          return fake(input,init);
        }
        if(path!=='/__byok-api__/api/plugins/fixture.manager/resources/account/a/actions/visible/automation'||method!=='PUT'){
          audit.blocked.push([method,path]);return Response.json({message:'Nonfixture write rejected'},{status:403});
        }
        const data=JSON.parse(String(init?.body)),enabled=data.enabled;
        audit.writes.push({enabled});
        if(typeof enabled!=='boolean') {audit.putStatus=400;return Response.json({message:'Invalid fake toggle'},{status:400})}
        if(mode==='settle-away') await new Promise(resolve=>{audit.release=resolve});
        if(mode==='put-rejected') {audit.putStatus=503;return Response.json({message:'Synthetic toggle rejected'},{status:503})}
        // A successful authoritative mutation followed by a failed read.
        const receipt={...old,enabled};
        account.automations.visible=receipt;
        audit.failReads=true;audit.putStatus=200;
        return Response.json(receipt);
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      await appStore.refreshPlugins();
      location.hash='/plugins';
    },mode);
    await opener.click();await manager.waitFor();await toggle.waitFor();
    check(await toggle.getAttribute('aria-checked')==='false','initial stale fixture value must be false');
    const observe=async()=>{
      return {checked:await toggle.getAttribute('aria-checked')==='true',enabled:await toggle.isEnabled(),error:await manager.getByRole('alert').filter({hasText:'Synthetic toggle rejected'}).isVisible()};
    };
    const away=async()=>{await page.goBack();await page.waitForFunction(()=>location.hash==='#/calls');await manager.waitFor({state:'hidden'});await page.waitForTimeout(650)};
    const comeBack=async()=>{await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');await manager.waitFor();await toggle.waitFor();await frames()};
    const settle=async()=>{
      await page.waitForFunction(async()=>{const a=window.automationReceiptAudit;const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');return a.putStatus===200&&a.failedGets>0&&appStore.getSnapshot().pluginListRead.status==='unavailable'});
      await frames();
    };
    await toggle.click();
    let beforeResume=null;
    if(mode==='settle-away'){
      await page.waitForFunction(()=>typeof window.automationReceiptAudit.release==='function');
      await away();await page.evaluate(()=>window.automationReceiptAudit.release());
      await settle();await comeBack();
    }else if(mode==='put-rejected'){
      await manager.getByRole('alert').filter({hasText:'Synthetic toggle rejected'}).waitFor();
      await frames();
    }else{
      await settle();beforeResume=await observe();
      if(mode==='away-after-receipt'){await away();await comeBack()}
    }
    await frames();
    const observed=await observe();
    let authoritative=null;
    if(mode==='later-authoritative-read'){
      // A newer valid server descriptor overrides earlier successful receipt.
      await page.evaluate(async()=>{
        const f=window.managerFixture;
        f.plugin.resources[0].resources[0].automations.visible={...f.plugin.resources[0].resources[0].automations.visible,enabled:false};
        window.automationReceiptAudit.failReads=false;
        const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      });
      await page.waitForFunction(()=>document.querySelector('[role="switch"][aria-label="每日自动执行 测试操作"]')?.getAttribute('aria-checked')==='false');
      authoritative=await observe();
    }
    const receipt=await page.evaluate(async()=>{
      const audit=window.automationReceiptAudit,{appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');
      return {writes:audit.writes,blocked:audit.blocked,putStatus:audit.putStatus,failedGets:audit.failedGets,successfulGets:audit.successfulGets,lastRead:appStore.getSnapshot().pluginListRead.status}
    });
    const rejected=mode==='put-rejected';const passed=observed.enabled&&observed.checked===!rejected&&observed.error===rejected&&receipt.blocked.length===0&&receipt.writes.length===1&&receipt.writes[0].enabled===true&&receipt.putStatus===(rejected?503:200)&&(rejected||receipt.failedGets>0)&&(!beforeResume||(beforeResume.checked&&beforeResume.enabled&&!beforeResume.error))&&(!authoritative||!authoritative.checked&&authoritative.enabled&&receipt.lastRead==='ready');
    results.push({mode,passed,beforeResume,observed,authoritative,receipt});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0};
}
