// Actual cached Cursor page and browser history. All management traffic is a
// repository fixture; additionally refuse even synthetic destructive calls.
// Never click the destructive confirm button.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const root=new URL('/__byok-api__/tests/browser/channels.html?locale=zh-CN#/settings',page.url());
  const results=[];
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  for(const [kind,title,confirmName] of [['takeover','关闭接管Cursor？','关闭接管'],['model','删除模型','删除'],['channel','删除渠道','删除']]){
    const entry=new URL(root);entry.searchParams.set('cursorDangerRoute',kind);
    await page.goto(entry.href);await page.setViewportSize({width:1100,height:860});
    await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).waitFor();
    await page.evaluate(()=>{
      const original=window.fetch;
      window.cursorDangerRouteAudit={forbidden:[],setup:[]};
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method=(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
        if(method==='DELETE'||(method==='PUT'&&path.endsWith('/harness/cursor/enabled'))||
          (method==='POST'&&path.includes('/desktop/'))){
          window.cursorDangerRouteAudit.forbidden.push([method,path]);
          return Promise.resolve(Response.json({message:'Forbidden synthetic route test'}, {status:418}));
        }
        if(method!=='GET')window.cursorDangerRouteAudit.setup.push([method,path]);
        return original(input,init);
      };
    });
    await page.getByRole('navigation').getByRole('link',{name:/^Cursor/}).click();
    await page.waitForURL(url=>url.hash==='#/harness/cursor');
    await page.getByText('Standalone',{exact:true}).waitFor();
    if(kind==='channel'){
      await page.getByRole('button',{name:'新建渠道',exact:true}).click();
      const editor=page.getByRole('dialog',{name:'新建渠道',exact:true});
      await editor.getByRole('textbox',{name:'渠道名称',exact:true}).fill('Route fixture');
      await editor.getByRole('textbox',{name:'服务器地址',exact:true}).fill('http://127.0.0.1:9');
      await editor.getByRole('textbox',{name:/^API Key(?: 显示敏感内容)?$/}).fill('synthetic-only');
      await editor.getByRole('button',{name:'保存',exact:true}).click();
      await editor.waitFor({state:'hidden'});
    }
    const open=async()=>{
      if(kind==='takeover')await page.getByRole('switch',{name:'关闭接管Cursor',exact:true}).click();
      else if(kind==='model')await page.getByText('Standalone',{exact:true}).locator('xpath=..').getByRole('button',{name:'删除',exact:true}).click();
      else await page.getByRole('button',{name:'Route fixture · 0',exact:true}).locator('../..').getByRole('button',{name:'删除渠道',exact:true}).click();
    };
    const dialog=page.getByRole('alertdialog',{name:title,exact:true});
    await open();await dialog.waitFor();
    const before=await dialog.getByRole('button',{name:confirmName,exact:true}).isEnabled();
    await page.goBack({waitUntil:'commit'});await page.waitForURL(url=>url.hash==='#/settings');await frames();await page.waitForTimeout(150);
    const audit=async()=>page.evaluate(({title,confirmName})=>{
      const dialogs=[...document.querySelectorAll('[role="alertdialog"]')];
      const raw=dialogs.filter(el=>el.textContent.includes(title)||el.getAttribute('aria-label')===title);
      const visible=raw.filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');
      const enabledConfirm=visible.some(el=>[...el.querySelectorAll('button')].some(b=>b.innerText.trim()===confirmName&&!b.disabled));
      return {route:location.hash,raw:raw.length,visible:visible.length,enabledConfirm,focusTrapped:!!document.activeElement?.closest('[role="alertdialog"]'),audit:structuredClone(window.cursorDangerRouteAudit)};
    },{title,confirmName});
    // Explicit role/name measurement supplements raw portal DOM inspection.
    const inactive={...await audit(),roleVisible:await dialog.isVisible()};
    await page.goForward({waitUntil:'commit'});await page.waitForURL(url=>url.hash==='#/harness/cursor');await frames();await page.waitForTimeout(150);
    const revisited=await dialog.isVisible();
    if(revisited)await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await open();await dialog.waitFor();
    const fresh=await dialog.getByRole('button',{name:confirmName,exact:true}).isEnabled();
    await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'});
    const final=await audit();
    results.push({kind,before,inactive,revisited,fresh,final});
  }
  check(results.every(r=>r.before&&r.inactive.raw===0&&!r.inactive.roleVisible&&!r.inactive.focusTrapped&&!r.inactive.enabledConfirm&&!r.revisited&&r.fresh&&
    r.inactive.audit.forbidden.length===0&&r.final.audit.forbidden.length===0),
    'Abandoned Cursor confirmation survived route exit: '+JSON.stringify(results));
  return {passed:true,results,destructiveConfirmations:0};
}
