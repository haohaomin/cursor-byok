async page => {
  // Fake one manager session per case. Only the fixture's refresh POST may run.
  const results=[];
  const manager=page.getByRole('dialog',{name:'Account refresh fixture 账号管理',exact:true});
  const button=page.getByRole('button',{name:'账号管理',exact:true});
  const frames=()=>page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  for (const [count, mode, fail] of [[1,'away',false],[1,'away',true],[3,'away',false],[3,'away',true],[1,'active',false],[1,'active',true],[1,'reopen',false]]) {
    const ids=['a','b','c'].slice(0,count), id=ids.at(-1), tag=[count,mode,fail?'503':'204'].join('-');
    await page.goto(new URL('/__byok-api__/tests/browser/plugin-manager.html?refreshCase='+tag+'#/calls',page.url()).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async({count,id,fail})=>{
      const f=window.managerFixture, group=f.plugin.resources[0];
      group.resources=group.resources.slice(0,count); f.hold.add(id); if(fail)f.fail.add(id);
      const audit=window.refreshReceiptAudit={receipts:[],blocked:[]};
      const fake=window.fetch;
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=init?.method||(input instanceof Request?input.method:'GET');
        if(method==='GET')return fake(input,init);
        const m=u.pathname.match(/^\/__byok-api__\/api\/plugins\/fixture\.manager\/resources\/account\/([abc])\/refresh$/);
        if (method!=='POST'||u.origin!==location.origin||!m||!group.resources.some(x=>x.id===m[1])){
          audit.blocked.push([method,u.pathname]);return Response.json({error:'Blocked non-fixture write'},{status:403});
        }
        const res=await fake(input,init);audit.receipts.push([m[1],res.status]);return res;
      };
      const {appStore}=await import('/__byok-api__/src/shared/store/appStore.ts');await appStore.refreshPlugins();
      location.hash='/plugins';
    },{count,id,fail});
    await button.click(); await manager.waitFor();
    await page.waitForFunction(id=>window.managerFixture.held.has(id),id);
    if(mode==='away'){
      await page.goBack();await page.waitForFunction(()=>location.hash==='#/calls');
      await manager.waitFor({state:'hidden'});await page.waitForTimeout(700);
    } else if(mode==='reopen'){
      await manager.getByRole('button',{name:'取消',exact:true}).click();await manager.waitFor({state:'hidden'});
      await button.click();await manager.waitFor();
    }
    await page.evaluate(id=>{const f=window.managerFixture;f.hold.delete(id);f.held.get(id)();},id);
    await page.waitForFunction(({id,fail})=>window.refreshReceiptAudit.receipts.some(r=>r[0]===id&&r[1]===(fail?503:204)),{id,fail});
    await frames();
    if(mode==='away'){
      await page.goForward();await page.waitForFunction(()=>location.hash==='#/plugins');await manager.waitFor();
    }
    const row=manager.getByText('Account '+id,{exact:true}).locator('..').locator('..');
    await row.waitFor();
    if(!fail)await row.getByText('周额度 剩余 67%',{exact:true}).waitFor();
    await frames();
    const refresh=row.getByRole('button',{name:/^(正在刷新…|刷新)$/}), toggle=row.getByRole('switch',{name:'启用 Account '+id,exact:true}), del=row.getByRole('button',{name:'删除',exact:true});
    const enabled=(await refresh.isEnabled())&&(await toggle.isEnabled())&&(await del.isEnabled());
    const pending=await refresh.getAttribute('aria-busy')==='true';
    const err=manager.getByRole('alert').filter({hasText:'refresh '+id+' failed'});
    const hasError=await err.isVisible();
    let recovered=!fail;
    if(fail&&hasError&&enabled&&!pending){
      await page.evaluate(id=>window.managerFixture.fail.delete(id),id);await refresh.click();
      await row.getByText('周额度 剩余 67%',{exact:true}).waitFor();await err.waitFor({state:'hidden'});
      recovered=await page.evaluate(id=>window.refreshReceiptAudit.receipts.some(r=>r[0]===id&&r[1]===204),id);
    }
    const audit=await page.evaluate(()=>({receipts:window.refreshReceiptAudit.receipts,blocked:window.refreshReceiptAudit.blocked,starts:window.managerFixture.events.filter(x=>x.startsWith('refresh:')).map(x=>x.slice(8))}));
    const expected=fail&&recovered?[...ids,id]:ids;
    results.push({tag,passed:enabled&&!pending&&hasError===fail&&recovered&&audit.blocked.length===0&&JSON.stringify(audit.starts)===JSON.stringify(expected),enabled,pending,hasError,recovered,...audit});
  }
  return {passed:results.every(x=>x.passed),results};
}
