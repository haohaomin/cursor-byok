// Actual app/React/store, local web fixture only. Never click Move or any operation.
async page => {
  const origin = new URL(page.url()).origin;
  const check = (ok, why) => { if (!ok) throw Error(why); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback Vite fixture required");
  const transport = [], pageErrors = [], consoleErrors = [], httpErrors = [], popups = [], downloads = [];
  page.on("pageerror", error => pageErrors.push(String(error)));
  page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("response", r => { if (r.status() >= 400) httpErrors.push([r.status(), new URL(r.url()).pathname]); });
  page.on("popup", p => { popups.push(true); void p.close().catch(() => {}); });
  page.on("download", d => { downloads.push(true); void d.cancel().catch(() => {}); });
  await page.route("**/*", route => {
    const req = route.request(), u = new URL(req.url());
    if (!["data:", "blob:"].includes(u.protocol) &&
        (u.origin !== origin || !["GET","HEAD"].includes(req.method()) ||
          u.pathname.startsWith("/__byok-api__/api/") || u.pathname.startsWith("/api/"))) {
      transport.push([req.method(), u.pathname]); return route.abort();
    }
    return route.continue();
  });
  const cases = [
    { tag: "ordinary-renamed", kind: "rename", recovery: null },
    { tag: "failed-read-only", kind: "failed", recovery: null },
    { tag: "removed-visible", kind: "remove", recovery: null },
    { tag: "removed-explicit-C", kind: "remove", recovery: "C" },
    { tag: "removed-explicit-unassigned", kind: "remove", recovery: "unassigned" },
    { tag: "removed-hidden-return", kind: "hidden", recovery: "C" },
    { tag: "removed-readded-explicit-B", kind: "remove", recovery: "readded-B" },
    { tag: "removed-hidden-readded-B", kind: "hidden", recovery: "hidden-readded-B" },
  ];
  const B = "channel_00000000-0000-4000-8000-0000000000b1";
  const C = "channel_00000000-0000-4000-8000-0000000000c1";
  const M = "d7e0000000000001";
  const BN = "Fictional destination B";
  const CN = "Fictional destination C";
  const MN = "Fictional standalone source";
  const RENAMED = "Fictional destination B renamed";
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hintText="移入渠道时使用该渠道的连接设置；移出后保留现有连接设置。";
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
  const readAX=async()=>{
    const sel='[role="dialog"] button[aria-label="目标渠道"]';
    const {result}=await cdp.send("Runtime.evaluate",{expression:"document.querySelector("+JSON.stringify(sel)+")",returnByValue:false});
    check(!!result.objectId,"No actual destination button for AX");
    const {node}=await cdp.send("DOM.describeNode",{objectId:result.objectId});
    const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:true});
    const self=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);
    check(self&&!self.ignored&&self.role?.value==="button"&&self.name?.value==="目标渠道","Actual target AX name/role invalid");
    return {name:self.name.value,description:self.description?.value??""};
  };
  const records = [];
  try { for (const test of cases) {
    const entry = new URL("/__byok-api__/tests/browser/channels.html", origin);
    entry.searchParams.set("locale", "zh-CN");
    entry.searchParams.set("moveDestinationProbe", test.tag);
    entry.hash = "/model-groups";
    await page.setViewportSize({width: 1100, height: 860});
    await page.goto(entry.href, {waitUntil: "domcontentloaded", timeout: 90000});
    const nav = page.getByRole("navigation").getByRole("link", {name: /^Cursor/});
    await nav.waitFor();
    await page.evaluate(async ({B,C,M,BN,CN,MN,RENAMED}) => {
      if ("__TAURI_INTERNALS__" in window || !window.channelFixture) throw Error("Local synthetic web fixture only");
      const f = window.channelFixture, seed = f.models[0], underlying = window.fetch;
      f.models = [{ ...seed, model_hash: M, model_id: "fixture-standalone-model", display_name: MN,
        base_url: "http://127.0.0.1:9", api_key: "fictional-no-credential", group_name: null,
        custom_headers_enabled: false, custom_headers: {}, sort_order: 0, created_at_ms: 1, updated_at_ms: 1 }];
      const channel = (id,name,order) => ({
        id, name, sort_order: order, type: "openai", base_url: "http://127.0.0.1:9",
        api_key: "fictional-no-credential", use_full_url: false, openai_endpoint: "/v1/responses",
        custom_headers_enabled: false, custom_headers: {}, model_hashes: [], created_at_ms: 1, updated_at_ms: 1,
      });
      const b = channel(B,BN,0), c = channel(C,CN,1);
      const catalog = rows => ({selection:{mode:"all"}, channels: rows.map(x=>({...x,model_hashes:[...x.model_hashes]}))});
      f.catalog = catalog([b,c]);
      const p = window.moveDestinationProbe = { blocked: [], reads: [], failRead: false };
      window.fetch = (input,init) => {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (u.origin !== location.origin || method !== "GET") {
          p.blocked.push([method,u.pathname]); return Promise.resolve(Response.json({message:"Pure GET fixture blocked operation"},{status:403}));
        }
        if (u.pathname === "/__byok-api__/api/channels") {
          p.reads.push({status:p.failRead?503:200, ids:f.catalog.channels.map(x=>x.id)});
          if (p.failRead) return Promise.resolve(Response.json({message:"Fictional channel read unavailable"},{status:503}));
        }
        return underlying(input, init);
      };
      const {appStore} = await import("/__byok-api__/src/shared/store/appStore.ts");
      const projection = () => {
        const s = appStore.getSnapshot();
        return {
          channels: s.modelChannels.channels.map(x=>({id:x.id,name:x.name,members:x.model_hashes,createdAtMs:x.created_at_ms})),
          modelHashes: s.models.map(x=>x.model_hash),
          selection: s.modelChannels.selection,
          busy: s.busy, cursorBusy: s.cursorBusy,
        };
      };
      p.snapshot = projection;
      p.audit = () => ({ snapshot:projection(), writes:f.events.slice(), blocked:p.blocked.slice(), reads:p.reads.slice(),
        mockModels:f.models.map(x=>x.model_hash), mockMembership:f.catalog.channels.map(x=>({id:x.id,members:x.model_hashes})) });
      p.publish = async kind => {
        f.catalog = kind==="rename" ? catalog([{...b,name:RENAMED,updated_at_ms:2}, c]) : kind==="readd" ? catalog([c,{...b,name:RENAMED,sort_order:2,created_at_ms:901,updated_at_ms:901}]) : catalog([c]);
        p.failRead = kind==="failed";
        await appStore.refresh();
        p.failRead = false;
        return projection();
      };
      await appStore.refresh();
    }, {B,C,M,BN,CN,MN,RENAMED});
    const getAudit = () => page.evaluate(() => window.moveDestinationProbe.audit());
    const initial = await getAudit();
    check(initial.snapshot.channels.map(x=>x.id).join(",")===B+","+C &&
      initial.snapshot.modelHashes.join(",")===M && initial.snapshot.selection.mode==="all" &&
      !initial.snapshot.busy && !initial.snapshot.cursorBusy && !initial.writes.length && !initial.blocked.length,
      "Fixture catalog did not publish cleanly: "+JSON.stringify(initial));
    await nav.click();
    await page.waitForURL(u => u.hash==="#/harness/cursor");
    await page.getByRole("button", {name: BN+" · 0", exact:true}).waitFor();
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.getByRole("menuitem", {name:"移动模型",exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"移动模型", exact:true});
    const submit = dialog.getByRole("button", {name:"移动",exact:true});
    const source = dialog.getByRole("button", {name:/^筛选项：选择模型/});
    const scope = dialog.getByRole("button", {name:"目标渠道",exact:true});
    const option = name => page.getByRole("option", {name,exact:true});
    await dialog.waitFor();
    check(await submit.isDisabled(), "Empty draft must not be submittable");
    await source.click();
    await option(MN).click();
    await page.keyboard.press("Escape");
    await scope.click();
    await option(BN).click();
    const observe = async () => {
      await frames();
      const visible = await dialog.isVisible();
      if (!visible) return {visible:false,enabled:false,target:null,draft:null,feedback:[],focus:null};
      return {visible:true, enabled:await submit.isEnabled(), target:(await scope.innerText()).trim(),
        draft:await source.getAttribute("aria-label"),
        feedback:[...await dialog.getByRole("status").allTextContents(),...await dialog.getByRole("alert").allTextContents()],
        text:(await dialog.innerText()).trim(), focus:await page.evaluate(()=>document.activeElement?.textContent?.trim()??null),
        targetEnabled:await scope.isEnabled(), ariaInvalid:await scope.getAttribute("aria-invalid"),
        describedText:await scope.evaluate(el=>(el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent??"").join(" ")),
        descriptionIdsUnique:await scope.evaluate(el=>{const ids=(el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);return ids.length===new Set(ids).size&&ids.every(id=>document.getElementById(id))}),actualAX:await readAX()};
    };
    const validDraft = o => o.visible && (o.draft||"").includes("已选 1 项");
    const invalidWarning = o => (o.feedback||[]).some(t=>/渠道.*(?:不可用|不存在|已删除|已移除|已失效|已发生变化)|(?:重新选择|重新选取).*(?:渠道|目标)|(?:目标|渠道).*(?:重新选择|重新选取)|来源不可用/.test(t));
    const preservedHint = o=>o.descriptionIdsUnique&&o.describedText.includes(hintText)&&o.actualAX.description.includes(hintText);
    const expectedTarget = (o,name) => validDraft(o) && o.enabled && o.target===name && o.ariaInvalid!=="true" && preservedHint(o);
    const invalidTarget = o => validDraft(o) && !o.enabled && o.target==="来源不可用" && o.targetEnabled &&
      o.ariaInvalid==="true" && preservedHint(o) && o.describedText.includes("来源不可用") && o.actualAX.description.includes("来源不可用") && !o.text.includes(B) && invalidWarning(o);
    const opened = await observe();
    check(expectedTarget(opened,BN), "B was not actually chosen in move draft: "+JSON.stringify(opened));
    let away = null;
    if(test.kind==="hidden"){
      await page.goBack({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/model-groups");
      await frames();
      away=await observe();
      check(!away.visible,"Already-merged route guard must hide Move while inactive");
    }
    const published = await page.evaluate(kind=>window.moveDestinationProbe.publish(kind), test.kind);
    let accepted = (test.kind==="rename" || test.kind==="failed") ? [B,C] : [C];
    check(published.channels.map(x=>x.id).join(",")===accepted.join(",") &&
          published.modelHashes.join(",")===M && published.selection.mode==="all" &&
          published.channels.every(x=>x.members.length===0) && !published.busy && !published.cursorBusy,
      "Authority check failed; result not a valid UI comparison: "+JSON.stringify({test,published}));
    if(test.kind==="rename") check(published.channels[0].name===RENAMED&&published.channels[0].createdAtMs===1,"Metadata rename not accepted or changed generation");
    if(test.kind==="failed") check(published.channels[0].name===BN,"Failed GET unexpectedly changed last-known catalog");
    const publicationAudit = await getAudit();
    check(publicationAudit.reads.some(x=>x.ids.join(",")===(test.kind==="rename"?B+","+C:C) &&
       x.status===(test.kind==="failed"?503:200)), "Synthetic GET was not consumed");
    let restoredWhileAway=null;
    if(test.recovery==="hidden-readded-B"){
      restoredWhileAway=await page.evaluate(()=>window.moveDestinationProbe.publish("readd"));
      check(restoredWhileAway.channels.map(x=>x.id).join(",")===C+","+B&&restoredWhileAway.channels[1].createdAtMs===901&&restoredWhileAway.channels[1].name===RENAMED,"Recreated hidden target not actually accepted");
      accepted=[C,B];
    }
    if(test.kind==="hidden"){
      await page.goForward({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await dialog.waitFor();
    }
    const retired = await observe();
    let pass = test.kind==="rename" ? expectedTarget(retired,RENAMED) && !invalidWarning(retired)
      : test.kind==="failed" ? expectedTarget(retired,BN) && !invalidWarning(retired)
      : invalidTarget(retired);
    let available = null, recovery = null, reappeared = null;
    if(test.recovery==="readded-B"){
      const latest=await page.evaluate(()=>window.moveDestinationProbe.publish("readd"));
      check(latest.channels.map(x=>x.id).join(",")===C+","+B&&latest.channels[1].name===RENAMED&&latest.channels[1].createdAtMs===901,"Recreated visible target was not actually accepted");
      await frames();reappeared=await observe();
      pass=pass&&invalidTarget(reappeared);
      accepted=[C,B];
    }
    if(test.kind==="remove" || test.kind==="hidden"){
      check(retired.visible,"Unrelated source draft should be retained for explicit recovery");
      await scope.click();
      const openTarget=await observe();
      pass=pass&&invalidTarget(openTarget);
      const controlled = await scope.getAttribute("aria-controls");
      check(!!controlled,"Actual target picker does not expose a controlled popup");
      const menu = page.locator("[id="+JSON.stringify(controlled)+"]");
      await menu.waitFor();
      check(await menu.getAttribute("role")==="listbox","Target control did not open its real listbox");
      const shown = await menu.getByRole("option").allTextContents();
      available = shown.map(x=>x.trim());
      const staleAbsent=available.includes(CN)&&!available.includes(BN) && !available.includes(B);
      if(test.recovery==="readded-B" || test.recovery==="hidden-readded-B") {
        check(available.includes(RENAMED)&&available.includes(CN),"Explicit reappearing target not available");
        await option(RENAMED).click();recovery=await observe();
        pass=pass&&expectedTarget(recovery,RENAMED)&&!invalidWarning(recovery);
      } else if(test.recovery==="C") {
        await option(CN).click(); recovery=await observe();
        pass=pass&&staleAbsent&&expectedTarget(recovery,CN)&&!invalidWarning(recovery);
      } else if(test.recovery==="unassigned") {
        await option("未分配渠道").click(); recovery=await observe();
        pass=pass&&staleAbsent&&expectedTarget(recovery,"未分配渠道")&&!invalidWarning(recovery);
      } else {
        await page.keyboard.press("Escape");
        const afterInspect=await observe();
        pass=pass&&staleAbsent&&invalidTarget(afterInspect);
      }
    }
    // Only cancel the unsubmitted dialog. No click/Enter on actual Move.
    await dialog.getByRole("button", {name:"取消",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    const final = await getAudit();
    const clean=final.writes.length===0&&final.blocked.length===0&&final.mockModels.join(",")===M&&
      final.mockMembership.every(x=>x.members.length===0)&&final.snapshot.modelHashes.join(",")===M&&
      final.snapshot.channels.map(x=>x.id).join(",")===accepted.join(",")&&final.snapshot.selection.mode==="all";
    records.push({tag:test.tag,opened,away,published,retired,available,reappeared,restoredWhileAway,recovery,final,pass:pass&&clean});
  } } finally { await cdp.detach(); }
  const summary={passed:records.every(r=>r.pass)&&[transport,pageErrors,consoleErrors,httpErrors,popups,downloads].every(x=>x.length===0),
    tests:records.length,accepted:records.filter(r=>r.pass).length,records,
    transport,pageErrors,consoleErrors,httpErrors,popups,downloads,realOperations:0};
  console.log("SYNTHETIC MOVE DESTINATION AUTHORITY",JSON.stringify(summary));
  // The runner records both failing and passing samples as JSON and asserts passed.
  return summary;
}
