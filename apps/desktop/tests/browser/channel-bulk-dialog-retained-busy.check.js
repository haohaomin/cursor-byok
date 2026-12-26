// Pure local pending/settlement props for retained dialogs, never invoking a
// submit handler or any management/provider API.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  for(const kind of ['move','reasoning']) for(const outcome of ['failure','success']){
    const fixture=new URL('/__byok-api__/tests/browser/channel-bulk-dialog-retained-busy.html',page.url());
    fixture.searchParams.set('kind',kind);fixture.searchParams.set('outcome',outcome);
    await page.goto(fixture.href,{waitUntil:'domcontentloaded'});
    const dialog=page.getByRole('dialog',{name:kind==='move'?'Inert move draft':'Inert reasoning draft',exact:true});
    const field=dialog.getByRole('textbox',{name:'Inert controlled draft',exact:true});
    const pending=dialog.getByRole('button',{name:'处理中…',exact:true});
    const cancel=dialog.getByRole('button',{name:'取消',exact:true});
    const value='Unsubmitted inert '+kind+' '+outcome;
    const route=key=>page.evaluate(key=>window.syntheticBulkDialog.navigate(key),key);
    const busy=v=>page.evaluate(v=>window.syntheticBulkDialog.busy(v),v);
    const audit=()=>page.evaluate(()=>({...window.syntheticBulkDialog.audit}));
    const locked=async()=>await pending.isDisabled()&&await cancel.isDisabled()&&await field.isDisabled();
    await field.waitFor();await field.fill(value);
    await busy(true);await pending.waitFor();await frames();
    const initial={value:await field.inputValue(),locked:await locked(),...await audit()};
    await route('other');await page.getByRole('heading',{name:'Inert destination',exact:true}).waitFor();await frames();
    const away={dialogs:await page.locator('[role="dialog"]').count(),...await audit()};
    await route('editor');await pending.waitFor();await frames();
    const resumed={value:await field.inputValue(),locked:await locked(),...await audit()};
    await route('other');await page.getByRole('heading',{name:'Inert destination',exact:true}).waitFor();await frames();
    // Also settle after Activity disconnects the cached page's effects.
    await page.waitForTimeout(450);
    check(await page.locator('[role="dialog"]').count()===0,'Hidden bulk controls remained in the document');
    if(outcome==='success')await page.evaluate(()=>window.syntheticBulkDialog.settleSuccess());
    else await busy(false);
    await frames();await route('editor');
    let settled;
    if(outcome==='success'){
      await page.getByRole('heading',{name:'Inert operation settled',exact:true}).waitFor();await frames();
      settled={dialogs:await page.locator('[role="dialog"]').count(),...await audit()};
    }else{
      await field.waitFor();await frames();
      settled={value:await field.inputValue(),unlocked:await field.isEnabled()&&await cancel.isEnabled(),...await audit()};
      await cancel.click();await dialog.waitFor({state:'hidden'});
    }
    const closed=await audit();
    check(initial.value===value&&initial.locked&&away.dialogs===0&&resumed.value===value&&resumed.locked&&
      [initial,away,resumed,settled].every(x=>x.submits===0&&x.closes===0)&&
      (outcome==='success'?settled.dialogs===0&&closed.closes===0:settled.value===value&&settled.unlocked&&closed.closes===1)&&closed.submits===0,
      'Retained bulk pending lifecycle mismatch: '+JSON.stringify({kind,outcome,initial,away,resumed,settled,closed}));
    results.push({kind,outcome,initial,away,resumed,settled,closed});
  }
  return {passed:true,results,pureLocalProps:true,submits:0};
}
