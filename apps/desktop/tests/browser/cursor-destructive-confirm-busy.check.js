// Local React state only; deliberately never click the confirmation.
async page => {
  const check=(value,message)=>{if(!value)throw new Error(message)};
  await page.goto(new URL("/__byok-api__/tests/browser/cursor-destructive-confirm-busy.html",page.url()).href,{waitUntil:"domcontentloaded",timeout:90000});
  const dialog=page.getByRole("alertdialog",{name:"Inert destructive confirmation",exact:true});
  const target=page.getByRole("heading",{name:"Inert destination page",exact:true});
  const opener=page.getByRole("button",{name:"Open inert confirmation",exact:true});
  const confirm=dialog.getByRole("button",{name:"确认",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
  const audit=()=>page.evaluate(()=>({...window.syntheticCursorConfirmLifecycle.audit}));
  const route=key=>page.evaluate(key=>window.syntheticCursorConfirmLifecycle.navigate(key),key);
  const open=busy=>page.evaluate(busy=>window.syntheticCursorConfirmLifecycle.open(busy),busy);
  const settle=success=>page.evaluate(success=>window.syntheticCursorConfirmLifecycle.settle(success),success);
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const situations={};
  await opener.waitFor();
  await open(false);await dialog.waitFor();
  await route("other");await target.waitFor();await frames();
  situations.unconfirmedAway={count:await dialog.count(),...await audit()};
  await route("cursor");await opener.waitFor();await frames();
  situations.unconfirmedReturn={count:await dialog.count(),...await audit()};

  await open(true);await dialog.waitFor();
  check(await pending.isDisabled()&&await cancel.isDisabled(),"Expected local busy controls");
  await route("other");await target.waitFor();await frames();
  situations.busyAway={count:await dialog.count(),...await audit()};
  await route("cursor");await opener.waitFor();await frames();
  situations.busyReturn={count:await dialog.count(),locked:await pending.isDisabled()&&await cancel.isDisabled(),...await audit()};
  await route("other");await target.waitFor();await page.waitForTimeout(500);
  check(await opener.count()===0&&await dialog.count()===0,"Cursor KeepAlive route must be detached before settling");
  // No API: after KeepAlive Activity's default 200ms hide delay, settle
  // only the local fixture props and leave enough time for hidden commit.
  await settle(false);await page.waitForTimeout(500);await frames();
  await route("cursor");await opener.waitFor();await frames();
  situations.settledAwayReturn={count:await dialog.count(),...await audit()};

  await open(true);await dialog.waitFor();
  await route("other");await target.waitFor();await page.waitForTimeout(500);
  check(await opener.count()===0&&await dialog.count()===0,"Cursor KeepAlive route must be detached before successful settling");
  await settle(true);await page.waitForTimeout(500);await frames();
  await route("cursor");await opener.waitFor();await frames();
  situations.successAwayReturn={count:await dialog.count(),...await audit()};
  // Active failure keeps explicit retry when user never left this visit.
  const start=await audit();
  await open(true);await dialog.waitFor();await settle(false);await frames();
  const activeFailure={count:await dialog.count(),retry:await confirm.isEnabled(),...await audit()};
  check(activeFailure.count===1&&activeFailure.retry&&activeFailure.cancellations===start.cancellations,
    "Never-left active failure must preserve retry: "+JSON.stringify(activeFailure));
  await cancel.click();await dialog.waitFor({state:"hidden"});
  // A previously pending confirmation may return while still locked, but a
  // later failure must retire the abandoned visit rather than enable retry.
  await open(true);await dialog.waitFor();
  await route("other");await target.waitFor();await page.waitForTimeout(500);
  check(await opener.count()===0&&await dialog.count()===0,"Cursor route detached while busy");
  await route("cursor");await opener.waitFor();await dialog.waitFor();
  const reopenedBusy={count:await dialog.count(),locked:await pending.isDisabled()&&await cancel.isDisabled(),...await audit()};
  await settle(false);await frames();
  const returnedFailure={count:await dialog.count(),...await audit()};
  console.log("SYNTHETIC CURSOR COMPLETE HIDDEN",JSON.stringify({situations,activeFailure,reopenedBusy,returnedFailure}));
  check(situations.unconfirmedAway.count===0&&situations.unconfirmedReturn.count===0
    && situations.unconfirmedReturn.cancellations===1&&situations.busyAway.count===0
    && situations.busyAway.cancellations===1&&situations.busyReturn.count===1&&situations.busyReturn.locked
    && situations.busyReturn.cancellations===1&&situations.settledAwayReturn.count===0
    && situations.settledAwayReturn.cancellations===2&&situations.successAwayReturn.count===0
    && situations.successAwayReturn.cancellations===2&&Object.values(situations).every(s=>s.confirmations===0),
    "Inactive confirmation lifecycle mismatch: "+JSON.stringify(situations));
  check(reopenedBusy.count===1&&reopenedBusy.locked&&returnedFailure.count===0&&
    returnedFailure.cancellations===reopenedBusy.cancellations+1&&returnedFailure.confirmations===0,
    "A departed visit must require fresh review after later failure: "+JSON.stringify({reopenedBusy,returnedFailure}));
  await open(false);await dialog.waitFor();check(await confirm.isEnabled(),"User may open a fresh review after abandoned visit");
  await cancel.click();await dialog.waitFor({state:"hidden"});
  return {passed:true,situations,activeFailure,reopenedBusy,returnedFailure};
}
