// Real built-demo Calls and Settings. The pending keyboard highlight must be
// visually distinguishable and expose its label through a local live region
// without changing the button's focus/name or committing the selected value.
async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const url = new URL(page.url());
  check(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.pathname.endsWith("/product-demo/demo/index.html"), "Open the local built demo first");
  const waitFrames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const feedback = trigger => trigger.locator('xpath=following-sibling::*[1][@aria-live="polite"]');
  const feedbackText = async trigger => await feedback(trigger).count() ? (await feedback(trigger).textContent()) ?? "" : "";
  const observations = [];
  const cases = [];
  const cmp = async (trigger, label, location) => {
    await waitFrames();
    const menu = page.getByRole("listbox");
    const active = menu.locator('[role="option"][data-active]');
    const selected = menu.locator('[role="option"][aria-selected="true"]');
    const pending = (await active.innerText()).trim();
    const committed = (await selected.innerText()).trim();
    check(pending !== committed, "Fixture should highlight a different option before selection");
    const dom = await trigger.evaluate(el => {
      const list = document.getElementById(el.getAttribute("aria-controls"));
      const rows = [...list.querySelectorAll('[role="option"]')];
      const active = rows.find(o => o.hasAttribute("data-active"));
      const selected = rows.find(o => o.getAttribute("aria-selected") === "true");
      const status = el.nextElementSibling?.matches('[aria-live="polite"]') ? el.nextElementSibling : null;
      const style = node => {
        const s = getComputedStyle(node);
        return { outline: s.outlineStyle, width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), color: s.outlineColor,
          background: s.backgroundColor, textColor: s.color, fontWeight: s.fontWeight };
      };
      const bg = getComputedStyle(list).backgroundColor;
      const rgb = v => v.match(/[\d.]+/g).map(Number);
      const blend = (fg, bg) => fg.slice(0,3).map((v,i) => v*(fg[3]??1)+bg[i]*(1-(fg[3]??1)));
      const lum = vals => vals.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const a = style(active), b = style(selected);
      const x=lum(blend(rgb(a.color),blend(rgb(a.background),rgb(bg))));
      const y=lum(blend(rgb(a.background),rgb(bg)));
      return { name: el.getAttribute("aria-label"), focused: document.activeElement===el, invalidReference:el.getAttribute("aria-activedescendant"),
        active:a, selected:b, contrast:(Math.max(x,y)+.05)/(Math.min(x,y)+.05),
        status:status?{text:status.textContent,atomic:status.getAttribute("aria-atomic"),display:getComputedStyle(status).display,
          visibility:getComputedStyle(status).visibility,ariaHidden:status.getAttribute("aria-hidden"),tabIndex:status.tabIndex,rect:{width:status.offsetWidth,height:status.offsetHeight}}:null,
        index:rows.indexOf(active)+1,total:rows.length };
    });
    // Chromium's actual accessibility tree, not just the authored attribute.
    const cdp = await page.context().newCDPSession(page);
    let ax = { live:false, text:false, atomic:false };
    try {
      await cdp.send("Accessibility.enable");
      const root = (await cdp.send("DOM.getDocument")).root.nodeId;
      const {nodeId} = await cdp.send("DOM.querySelector", {nodeId:root,selector:`button[aria-haspopup="listbox"][aria-label=${JSON.stringify(label)}]+[aria-live="polite"]`});
      if (nodeId) {
        const backend = (await cdp.send("DOM.describeNode", {nodeId})).node.backendNodeId;
        const {nodes} = await cdp.send("Accessibility.getFullAXTree");
        const rootAx = nodes.find(n=>n.backendDOMNodeId===backend);
        const byId = new Map(nodes.map(n=>[n.nodeId,n]));
        const descendants = [];
        const visit = n => { if (!n) return; descendants.push(n); for (const child of n.childIds??[]) visit(byId.get(child)); };
        visit(rootAx);
        ax = { live:descendants.some(n=>n.properties?.some(p=>p.name==="live"&&p.value?.value==="polite")),
          atomic:descendants.some(n=>n.properties?.some(p=>p.name==="atomic"&&p.value?.value===true)),
          text:descendants.some(n=>!n.ignored&&(n.name?.value===dom.status?.text||n.value?.value===dom.status?.text)),
          nodes:descendants.map(n=>({role:n.role?.value,name:n.name?.value,ignored:n.ignored,properties:n.properties?.filter(p=>["live","atomic","relevant"].includes(p.name))})) };
      }
    } finally { await cdp.detach(); }
    observations.push({location,pending,committed,dom,ax});
    cases.push({location,visual:dom.active.outline==="solid"&&dom.active.width>=2&&dom.active.offset<0&&dom.selected.outline!=="solid"&&dom.contrast>=3,
      live:dom.status?.text===`${pending} (${dom.index}/${dom.total})`&&dom.status?.atomic==="true"&&dom.status?.display!=="none"&&dom.status?.visibility!=="hidden"&&dom.status?.ariaHidden!=="true"&&dom.status?.tabIndex<0&&dom.status?.rect.width<=1&&dom.status?.rect.height<=1&&ax.live&&ax.atomic&&ax.text,
      noCommit:dom.focused&&dom.name===label&&!dom.invalidReference&&(await trigger.innerText()).trim()===committed});
  };
  for (const [viewport, theme, forcedColors] of [
    [{width:1100,height:900},"default-light","none"],
    [{width:820,height:558},"default-dark","none"],
    [{width:820,height:558},"default-light","active"],
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({colorScheme:theme==="default-light"?"light":"dark",forcedColors,reducedMotion:"reduce"});
    url.search=`?locale=en-US&theme=${theme}`;url.hash="/calls";
    await page.goto(url.href);await page.reload();
    const pager=page.getByRole("button",{name:"Items per page",exact:true});
    const list=page.getByRole("listbox");
    const rows=page.locator("tbody tr");
    const waitRows=n=>page.waitForFunction(n=>document.querySelectorAll("tbody tr").length===n,n);
    await pager.waitFor();await waitRows(20);
    const prefix=`${theme}/${forcedColors}`;
    const emptyBefore = await feedbackText(pager) === "";
    await pager.click();await list.waitFor();
    const noMouseSpeech = await feedbackText(pager) === "";
    await page.keyboard.press("ArrowDown");
    await cmp(pager,"Items per page",prefix+" Calls");
    check(await rows.count()===20,"Highlighting 50 must not change page size");
    // Pointer highlighting remains an existing behavior; it must not trigger a
    // stale keyboard announcement when the user moves to another option.
    await list.getByRole("option",{name:"100 per page",exact:true}).hover();await waitFrames();
    const pointerClears=await feedbackText(pager)==="";
    await page.keyboard.press("ArrowUp");
    const keyboardRestores=await feedbackText(pager)==="50 per page (2/3)";
    await page.keyboard.press("Enter");await list.waitFor({state:"detached"});await waitRows(24);
    const commitClears=await feedbackText(pager)===""&&(await pager.innerText()).trim()==="50 per page";
    await pager.focus();await page.keyboard.press("ArrowUp");await list.waitFor();
    await page.keyboard.press("Escape");await list.waitFor({state:"detached"});
    const cancelClears=await feedbackText(pager)===""&&(await pager.innerText()).trim()==="50 per page";
    cases.push({location:prefix+" Calls lifecycle",emptyBefore,noMouseSpeech,pointerClears,keyboardRestores,commitClears,cancelClears});
    await page.getByRole("link",{name:"System settings",exact:true}).click();await page.waitForURL(u=>u.hash==="#/settings");
    const language=page.getByRole("button",{name:"Display language",exact:true});await language.waitFor();
    const original=(await language.innerText()).trim();const originalLocale=await page.evaluate(()=>document.documentElement.lang);
    await language.click();await list.waitFor();
    const settingsMouseSilent=await feedbackText(language)==="";
    await page.keyboard.press("ArrowDown");await cmp(language,"Display language",prefix+" Settings");
    await page.keyboard.press("ArrowDown");
    const activeText=(await list.locator('[role="option"][data-active]').innerText()).trim();
    const moved= (await feedbackText(language)).startsWith(activeText+" (");
    await page.keyboard.press("Escape");await list.waitFor({state:"detached"});
    const clear=await feedbackText(language)==="";
    const noLanguageCommit=(await language.innerText()).trim()===original&&await page.evaluate(()=>document.documentElement.lang)===originalLocale;
    cases.push({location:prefix+" Settings lifecycle",settingsMouseSilent,moved,clear,noLanguageCommit});
  }
  const passed=cases.every(c=>Object.entries(c).filter(([k])=>k!=="location").every(([,v])=>v===true));
  return {passed,cases,observations,scope:"Two real ordinary Select controls, light/dark/forced-colors emulation; actual Chromium AX live semantics, not screen-reader speech."};
}
