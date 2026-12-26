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
  await route("other");await target.waitFor();
  // This changes only a React fixture prop; no simulated server request exists.
  await settle(false);await frames();
  await route("cursor");await opener.waitFor();await frames();
  situations.settledAwayReturn={count:await dialog.count(),...await audit()};

  await open(true);await dialog.waitFor();
  await route("other");await target.waitFor();
  await settle(true);await frames();
  await route("cursor");await opener.waitFor();await frames();
  situations.successAwayReturn={count:await dialog.count(),...await audit()};
  check(situations.unconfirmedAway.count===0&&situations.unconfirmedReturn.count===0
    && situations.unconfirmedReturn.cancellations===1&&situations.busyAway.count===0
    && situations.busyAway.cancellations===1&&situations.busyReturn.count===1&&situations.busyReturn.locked
    && situations.busyReturn.cancellations===1&&situations.settledAwayReturn.count===0
    && situations.settledAwayReturn.cancellations===2&&situations.successAwayReturn.count===0
    && situations.successAwayReturn.cancellations===2&&Object.values(situations).every(s=>s.confirmations===0),
    "Inactive confirmation lifecycle mismatch: "+JSON.stringify(situations));
  return {passed:true,situations};
}
