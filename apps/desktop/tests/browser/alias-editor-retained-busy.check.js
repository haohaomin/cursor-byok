// Busy values are local React props; neither editor ever calls onSave.
async page => {
  const results=[];
  for(const kind of ["group","settings"]){
    const fixture=new URL("/__byok-api__/tests/browser/alias-editor-retained-busy.html",page.url());
    fixture.searchParams.set("kind",kind);
    await page.goto(fixture.href,{waitUntil:"domcontentloaded",timeout:90000});
    const isSettings=kind==="settings";
    const dialog=page.getByRole("dialog",{name:isSettings?"模型组设置":"编辑模型组",exact:true});
    const field=isSettings?dialog.getByRole("spinbutton",{name:"授权失败冷却（秒）",exact:false})
      :dialog.getByRole("textbox",{name:"模型组名称",exact:true});
    const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
    const cancel=dialog.getByRole("button",{name:"取消",exact:true});
    const target=page.getByRole("heading",{name:"Inert destination",exact:true});
    const draft=isSettings?"900":"Retained unsaved synthetic group";
    const route=key=>page.evaluate(key=>window.syntheticAliasEditorBusy.navigate(key),key);
    const busy=value=>page.evaluate(value=>window.syntheticAliasEditorBusy.busy(value),value);
    const audit=()=>page.evaluate(()=>({...window.syntheticAliasEditorBusy.audit}));
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await field.waitFor({timeout:90000});
    await field.fill(draft);
    await busy(true);await pending.waitFor();await frames();
    const initial={draft:await field.inputValue(),locked:await pending.isDisabled()&&await cancel.isDisabled()&&await field.isDisabled(),...await audit()};
    await route("other");await target.waitFor();await frames();
    const away={dialogs:await dialog.count(),...await audit()};
    await route("editor");await dialog.waitFor();await frames();
    const returned={draft:await field.inputValue(),locked:await pending.isDisabled()&&await cancel.isDisabled()&&await field.isDisabled(),...await audit()};
    await route("other");await target.waitFor();await busy(false);await frames();
    await route("editor");await dialog.waitFor();await frames();
    const settled={draft:await field.inputValue(),enabled:await field.isEnabled()&&await cancel.isEnabled(),...await audit()};
    await cancel.click();await dialog.waitFor({state:"hidden"});
    const closed=await audit();
    results.push({kind,draft,initial,away,returned,settled,closed});
  }
  const invalid=results.filter(r=>r.initial.draft!==r.draft||!r.initial.locked||r.away.dialogs!==0
    ||r.returned.draft!==r.draft||!r.returned.locked||r.settled.draft!==r.draft||!r.settled.enabled
    ||[r.initial,r.away,r.returned,r.settled].some(s=>s.saves!==0||s.closes!==0)
    ||r.closed.saves!==0||r.closed.closes!==1);
  if(invalid.length)throw Error("Retained alias editor busy/draft lifecycle mismatch: "+JSON.stringify(invalid));
  return {passed:true,results};
}
