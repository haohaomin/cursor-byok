// Real product-demo Settings inline Commit model picker. All management state
// is synthetic; no draft is saved, no model is invoked, and non-GET is blocked.
async page => {
  const url = new URL(page.url());
  if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || !url.pathname.endsWith('/product-demo/demo/index.html')) throw Error('Use isolated product demo');
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const [width,height,method] of [[1100,900,'pointer'],[820,558,'keyboard']]){
    await page.setViewportSize({width,height});
    url.search='?locale=en-US';url.hash='/harness/cursor';await page.goto(url.href);await page.reload();
    const nav=page.getByRole('link',{name:'System settings',exact:true});await nav.waitFor();
    await page.evaluate(()=>{
      window.modelPickerRouteAudit={writes:[]};
      const original=window.fetch.bind(window);
      window.fetch=(input,init)=>{
        const target=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:'GET')).toUpperCase();
        if(method!=='GET'){
          window.modelPickerRouteAudit.writes.push([method,target.pathname]);
          return Promise.resolve(Response.json({message:'Read-only synthetic route probe blocked write'},{status:403}));
        }
        return original(input,init);
      };
    });
    const persisted=()=>page.evaluate(async()=>({model:(await (await window.fetch('/__byok-api__/api/settings/commit')).json()).model_id,writes:window.modelPickerRouteAudit.writes}));
    const before=await persisted();
    await nav.click();await page.waitForURL(u=>u.hash==='#/settings');
    const card=page.getByText('Commit Message Model Settings',{exact:true}).locator('xpath=ancestor::section[1]');
    const edit=card.getByRole('button',{name:'Edit',exact:true}),cancel=card.getByRole('button',{name:'Cancel',exact:true});
    const trigger=card.getByRole('button',{name:/^Filter: Generation model,/});
    await edit.click();await trigger.waitFor();
    const initial=await trigger.getAttribute('aria-label');
    const open=async(method='pointer')=>{if(method==='keyboard'){await trigger.focus();await trigger.press('ArrowDown');}else await trigger.click();await trigger.locator('xpath=self::button[@aria-expanded="true"]').waitFor();};
    await open();
    const list=page.getByRole('listbox',{name:'Generation model',exact:true});
    const other=list.getByRole('option',{selected:false}).first();await other.waitFor();
    await other.click();await list.waitFor({state:'hidden'});
    const wanted=await trigger.getAttribute('aria-label');
    check(wanted!==initial,'Fixture did not alter only the unsaved model choice');
    await open(method);
    await list.waitFor();await frames();
    const id=await trigger.getAttribute('aria-controls');check(id,'No menu ID on opened picker');
    const snapshot=async()=>{
      await frames();
      return page.evaluate(id=>{
        const node=document.getElementById(id),rect=node?.getBoundingClientRect();
        const point=rect&&rect.width>0&&rect.height>0?document.elementFromPoint(Math.max(0,Math.min(innerWidth-1,rect.left+rect.width/2)),Math.max(0,Math.min(innerHeight-1,rect.top+rect.height/2))):null;
        return {hash:location.hash,present:!!node,visible:!!rect&&rect.width>0&&rect.height>0&&getComputedStyle(node).visibility!=='hidden',hit:!!point&&!!node&&node.contains(point),focused:!!node?.contains(document.activeElement)};
      },id);
    };
    const opened=await snapshot();check(opened.present&&opened.visible&&opened.hit&&opened.focused,'Actual picker was not open/focused: '+JSON.stringify(opened));
    await page.goBack();await page.waitForURL(u=>u.hash==='#/harness/cursor');
    const away=await snapshot();
    await page.goForward();await page.waitForURL(u=>u.hash==='#/settings');await trigger.waitFor();
    const returned=await snapshot(),expanded=await trigger.getAttribute('aria-expanded'),retained=await trigger.getAttribute('aria-label');
    const menuRoles=await list.count();
    check(retained===wanted,'Route navigation lost the controlled unsaved model: '+JSON.stringify({wanted,retained}));
    // If the baseline resurrected the menu, retire it without selecting another
    // option so the explicit-reopen control still runs on the red tree.
    if(expanded==='true'){
      if(await list.isVisible()&&await list.evaluate(el=>el.contains(document.activeElement)))await page.keyboard.press('Escape');
      if(await trigger.getAttribute('aria-expanded')==='true')await trigger.click();
      await list.waitFor({state:'hidden'});
    }
    await open('keyboard');await list.waitFor();await frames();
    const explicitFocus=await list.evaluate(el=>el.contains(document.activeElement));
    await page.keyboard.press('Escape');await list.waitFor({state:'hidden'});await frames();
    const restored=await trigger.evaluate(el=>el===document.activeElement);
    await cancel.click();await edit.waitFor();
    const final=await persisted();
    check(before.model===final.model&&final.writes.length===0,'Unexpected synthetic persisted choice or write: '+JSON.stringify({before,final}));
    results.push({width,height,method,initial,wanted,opened,away,returned,expanded,menuRoles,retained,explicitFocus,restored,final});
  }
  const absent=s=>!s.present&&!s.visible&&!s.hit&&!s.focused;
  console.log('MODEL PICKER ROUTE', JSON.stringify(results));
  const invalid=results.filter(r=>!absent(r.away)||!absent(r.returned)||r.expanded!=='false'||r.menuRoles!==0||!r.explicitFocus||!r.restored);
  check(!invalid.length,'Stale ModelSelect portal on cached Settings route: '+JSON.stringify(invalid));
  return {passed:true,results,realProviders:0};
}
