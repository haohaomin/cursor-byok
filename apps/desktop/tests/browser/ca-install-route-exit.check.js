// Existing inert CA fixture; Web clipboard implementation refuses native access.
// No real API, CA generation/import, certificate command, clipboard or terminal.
async page => {
  let transportAttempts = 0;
  await page.route(url => url.pathname.startsWith("/__byok-api__/api/"), route => {
    transportAttempts += 1;
    return route.abort();
  });
  const records = [];
  const dialog = page.getByRole("alertdialog", {name:"安装本地 CA", exact:true});
  const initial = page.getByRole("button",{name:"初始化 CA",exact:true});
  const reopen = page.getByRole("button",{name:"打开终端安装 CA",exact:true});
  const close = dialog.getByRole("button",{name:"关闭",exact:true});
  const frames = () => page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const snapshot = () => page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('[role="alertdialog"]')]
      .filter(d => d.querySelector("header")?.textContent.trim() === "安装本地 CA");
    const fixture = window.caCopyHonestyFixture;
    const a = window.caExitAudit;
    return {hash:location.hash, dialogs:dialogs.length,
      visible:dialogs.filter(d=>d.getClientRects().length && getComputedStyle(d).visibility!=="hidden").length,
      maskHit:dialogs.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
      focus:dialogs.some(d=>d.contains(document.activeElement)),
      enabledTerminal:dialogs.some(d=>[...d.querySelectorAll("button")].some(b=>b.textContent.trim()==="打开终端" && !b.disabled)),
      markerOnly:dialogs.every(d=>d.querySelector("pre")?.textContent === "[INERT DISPLAY PLACEHOLDER]"),
      nativeBridge:"__TAURI_INTERNALS__" in window,
      audit:{init:fixture.fakeInit, copies:fixture.copies, terminals:fixture.terminals, rejections:fixture.rejections.length, attempted:a.attempted, blocked:a.blocked, held:Boolean(a.release)}};
  });
  for(const scenario of ["open","late","reentered"]){
    const url = new URL("/__byok-api__/tests/browser/ca-copy-status.html",page.url());
    url.searchParams.set("mode","web-fail");
    url.searchParams.set("scenario",scenario);
    url.hash="/settings";
    await page.setViewportSize({width:1024,height:720});
    await page.goto(url.href,{waitUntil:"domcontentloaded"});
    await page.getByRole("heading",{name:"设置",exact:true}).waitFor();
    await page.evaluate(scenario=>{
      if ("__TAURI_INTERNALS__" in window) throw Error("This test must not run in a native context");
      const previous = window.fetch;
      const audit = window.caExitAudit = {attempted:0,blocked:0,release:null,hold:scenario!=="open"};
      window.fetch = async (input,init) => {
        const path = new URL(input instanceof Request?input.url:input,location.href).pathname;
        const method = init?.method || (input instanceof Request?input.method:"GET");
        if (path==="/__byok-api__/api/harness/cursor/ca/initialize" && method==="POST"){
          audit.attempted++;
          if (audit.hold) {
            audit.hold=false;
            return new Promise((resolve,reject)=>{audit.release=()=>{
              audit.release=null;
              previous(input,init).then(resolve,reject);
            };});
          }
          return previous(input,init); // already intercepted in ca-copy-status-fixture.ts
        }
        if(method!=="GET"){audit.blocked++;return Response.json({message:"Unexpected fixture mutation blocked"},{status:405});}
        return previous(input,init);
      };
      location.hash="/harness/cursor";
    },scenario);
    await initial.waitFor();
    await initial.click();
    if(scenario==="open"){
      await dialog.waitFor();
      await dialog.getByText("请手动复制下方文本。",{exact:true}).waitFor();
    } else {
      await page.waitForFunction(()=>Boolean(window.caExitAudit.release));
    }
    await frames();
    const before=await snapshot();
    await page.goBack();
    await page.waitForFunction(()=>location.hash==="#/settings");
    await frames();
    const awayBefore=await snapshot();
    if(scenario==="late"){
      await page.evaluate(()=>window.caExitAudit.release());
      await page.waitForFunction(()=>window.caCopyHonestyFixture.fakeInit===1);
      await frames(); await frames();
    }
    const away=await snapshot();
    await page.goForward();
    await page.waitForFunction(()=>location.hash==="#/harness/cursor");
    await frames();
    const returnedBeforeRelease=await snapshot();
    if(scenario==="reentered"){
      await page.evaluate(()=>window.caExitAudit.release());
      await page.waitForFunction(()=>window.caCopyHonestyFixture.fakeInit===1);
      await frames(); await frames();
    }
    await reopen.waitFor();
    await frames();
    const returned=await snapshot();
    const globalStatusUpdated=await reopen.isVisible() && !await initial.isVisible();
    let fresh=false,closed=false,afterFresh=null;
    if(returned.dialogs===0){
      await reopen.click();
      await dialog.waitFor();
      await dialog.getByText("请手动复制下方文本。",{exact:true}).waitFor();
      await frames();
      afterFresh=await snapshot();fresh=afterFresh.dialogs===1 && afterFresh.markerOnly && afterFresh.audit.init===2;
      await close.click();
      await dialog.waitFor({state:"hidden"});closed=true;
    }
    records.push({scenario,before,awayBefore,away,returnedBeforeRelease,returned,globalStatusUpdated,fresh,closed,afterFresh,final:await snapshot()});
  }
  const hidden = s=>s.dialogs===0 && !s.visible && !s.maskHit && !s.focus && !s.enabledTerminal;
  const safe = s=>!s.nativeBridge && s.markerOnly && !s.audit.blocked && !s.audit.copies && !s.audit.terminals && !s.audit.rejections;
  const cases=Object.fromEntries(records.map(r=>[r.scenario,
    r.before.audit.attempted===1 &&
    (r.scenario==="open" ? r.before.visible===1 && r.before.enabledTerminal && r.before.audit.init===1 : r.before.audit.held && hidden(r.before) && r.before.audit.init===0) &&
    hidden(r.awayBefore) && hidden(r.away) && hidden(r.returnedBeforeRelease) && hidden(r.returned) &&
    r.globalStatusUpdated && r.fresh && r.closed && hidden(r.final) &&
    r.final.audit.attempted===2 && r.final.audit.init===2 && !r.final.audit.held && [r.before,r.awayBefore,r.away,r.returnedBeforeRelease,r.returned,r.final,...(r.afterFresh?[r.afterFresh]:[])].every(safe)]));
  return {passed:Object.values(cases).every(Boolean) && transportAttempts===0,cases,records,transportAttempts,
    boundary:"existing inert fixture; no native bridge, no real API, no clipboard, no terminal, no certificate or executable command"};
}
