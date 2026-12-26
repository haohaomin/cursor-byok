// Pure local React props, no confirmation click, no API or simulated write.
async page => {
  const entry=new URL("/__byok-api__/tests/browser/destructive-confirm-busy.html",page.url());
  const cases={},records=[];const title="Inert destructive confirmation";
  const dialog=page.getByRole("alertdialog",{name:title,exact:true});
  const target=page.getByRole("heading",{name:"Inert destination page",exact:true});
  const opener=page.getByRole("button",{name:"Open inert confirmation",exact:true});
  const confirm=dialog.getByRole("button",{name:"确认",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
  const route=key=>page.evaluate(key=>window.syntheticConfirmLifecycle.navigate(key),key);
  const open=busy=>page.evaluate(busy=>window.syntheticConfirmLifecycle.open(busy),busy);
  const settle=success=>page.evaluate(success=>window.syntheticConfirmLifecycle.settle(success),success);
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const snap=()=>page.evaluate(()=>{
    const a=window.syntheticConfirmLifecycle.audit;
    const d=[...document.querySelectorAll('[role="alertdialog"]')].filter(d=>d.querySelector("header")?.textContent.trim()==="Inert destructive confirmation");
    return {raw:d.length,visible:d.filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=="hidden").length,
      focus:d.some(el=>el.contains(document.activeElement)),controls:d.flatMap(el=>[...el.querySelectorAll("footer button")].map(b=>({text:b.textContent,disabled:b.disabled}))),
      cancellations:a.cancellations,confirmations:a.confirmations};
  });
  const hidden=s=>s.raw===0&&s.visible===0&&!s.focus;
  // Abandon an idle review during a quick return. A submitted request stays
  // locked through that same transition, without a second confirmation.
  await page.goto(entry.href);
  await opener.waitFor();await open(false);await dialog.waitFor();
  await route("other");await target.waitFor();await frames();
  const idleAway=await snap();
  await route("source");await opener.waitFor();await frames();
  const idleReturn=await snap();
  await open(true);await pending.waitFor();
  await route("other");await target.waitFor();await frames();
  const busyAway=await snap();
  await route("source");await opener.waitFor();await pending.waitFor();await frames();
  const busyReturn=await snap();
  cases.quickReturn=hidden(idleAway)&&hidden(idleReturn)&&idleReturn.cancellations===1&&hidden(busyAway)&&
    busyReturn.cancellations===1&&busyReturn.confirmations===0&&busyReturn.controls.length===2&&
    busyReturn.controls.every(b=>b.disabled);
  for(const mode of ["failed-hidden","failed-after-return-pending","failed-never-left","succeeded-hidden"]){
    entry.searchParams.set("settlement",mode);await page.goto(entry.href);
    await opener.waitFor();await open(true);await dialog.waitFor();await frames();
    const before=await snap();
    let away=null,returnedPending=null;
    if(mode!=="failed-never-left"){
      await route("other");await target.waitFor();await frames();await page.waitForTimeout(450);
      away=await snap();
      if(await opener.count()!==0)throw Error("Source route must be detached before settlement");
      if(mode==="failed-after-return-pending"){
        await route("source");await opener.waitFor();await pending.waitFor();await frames();returnedPending=await snap();
      }
    }
    // Synchronous fixture setter only; wait for the hidden Activity beyond
    // its normal transition and give React time to accept the local result.
    await settle(mode==="succeeded-hidden");await frames();await page.waitForTimeout(100);
    if(mode==="failed-hidden"||mode==="succeeded-hidden"){
      await route("source");await opener.waitFor();await frames();
    }
    const after=await snap();
    let fresh=false,closed=false;
    if(mode==="failed-never-left"){
      if(after.raw===1&&await confirm.isEnabled()){await cancel.click();await dialog.waitFor({state:"hidden"});closed=true;}
    }else{
      // Capture stale controls as red evidence; never press confirm.
      if(after.raw===1&&await dialog.isVisible()){await cancel.click();await dialog.waitFor({state:"hidden"});}
      if(await dialog.count()===0){await open(false);await dialog.waitFor();fresh=await confirm.isEnabled();await cancel.click();await dialog.waitFor({state:"hidden"});closed=true;}
    }
    const final=await snap();const expectedRetire=mode.startsWith("failed-")&&mode!=="failed-never-left";
    const beforeLocked=before.raw===1&&before.controls.length===2&&before.controls.every(b=>b.disabled);
    const pendingLocked=!returnedPending||(returnedPending.raw===1&&returnedPending.controls.length===2&&returnedPending.controls.every(b=>b.disabled));
    cases[mode]=beforeLocked&&(!away||hidden(away))&&pendingLocked&&
      (mode==="failed-never-left"?(after.raw===1&&after.controls.length===2&&after.controls.every(b=>!b.disabled)&&after.cancellations===0):
        (hidden(after)&&after.cancellations===(expectedRetire?1:0)&&fresh))&&closed&&hidden(final)&&final.confirmations===0;
    records.push({mode,before,away,returnedPending,after,fresh,closed,final});
  }
  return {passed:Object.values(cases).every(Boolean),cases,records,boundary:"Local React props only; no confirm clicks or API"};
}
