async page => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Use only loopback synthetic runner");
  const endpoint = "/__byok-api__/api/settings/app-api";
  const label = "应用 API 密钥";
  const errorText = "密钥只能包含可见的 ASCII 字符，不能包含空格。";
  const normalize = x => String(x ?? "").replace(/\s+/g," ").trim();
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.goto(origin + "/__byok-api__/tests/browser/model-json-drafts.html?appApiKeyValidationAX=1#/harness/cursor");
  await page.getByText("Synthetic JSON fixture model", {exact:true}).waitFor();
  await page.evaluate(({endpoint}) => {
    const original = window.fetch;
    const f = window.appApiKeyValidationAX = {reads:0,forwardedGets:0,denied:[]};
    window.fetch = async (input,init) => {
      const url = new URL(input instanceof Request ? input.url : input,location.href);
      const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.origin !== location.origin || method !== "GET") {
        // Never log bodies or credentials, and never allow an unintended write.
        f.denied.push({method,path:url.pathname});
        return Response.json({message:"Synthetic blocked operation"},{status:400});
      }
      if (url.pathname === endpoint && !url.search) {
        f.reads++;
        return Response.json({enabled:false, auth_required:false, auth_method:"bearer", has_api_key:false});
      }
      f.forwardedGets++;
      // Existing model JSON demo supplies other synthetic GETs; the outer
      // runner must also deny any actual network API transport and external URL.
      const response=await original(input,init);
      // Match the synthetic locale so the unrelated Commit card has no reason
      // to attempt its automatic language-only update.
      if (url.pathname === "/__byok-api__/api/settings/commit" && response.ok) {
        return Response.json({...await response.json(),prompt_locale:"zh-CN"});
      }
      return response;
    };
  },{endpoint});
  await page.getByRole("link",{name:"系统设置",exact:true}).click();
  await page.waitForURL(url => url.hash === "#/settings");
  const card = page.getByText("应用 API",{exact:true}).locator("xpath=ancestor::section[1]");
  await card.waitFor();
  // Password fields do not need to be assumed implicit Playwright textboxes.
  const selector = "input[aria-label=" + JSON.stringify(label) + "]";
  const input = card.locator(selector);
  const save = card.getByRole("button",{name:"保存",exact:true});
  const alert = card.getByRole("alert");
  await page.waitForFunction(sel => {
    const node = document.querySelector(sel);
    return Boolean(node && !node.disabled && window.appApiKeyValidationAX.reads >= 1);
  },selector);
  for (const name of ["开启应用 API","要求密钥验证"]) {
    check(await card.getByRole("switch",{name,exact:true}).getAttribute("aria-checked")==="false",
      "The synthetic settings must stay closed");
  }
  check(await input.getAttribute("type")==="password", "Never reveal the fixture input");
  check(await input.evaluate((el, expected) => el.value === expected, "") && await save.isDisabled() && await alert.count()===0,
    "Expected the confirmed empty unchanged field");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  async function fieldAX(stage, expectsError) {
    await frames();
    check(await input.evaluate(el => document.activeElement===el), stage+": actual focus must be on the field");
    const root = (await cdp.send("DOM.getDocument",{depth:0})).root.nodeId;
    const {nodeIds} = await cdp.send("DOM.querySelectorAll",{nodeId:root,selector});
    check(nodeIds.length===1, stage+": exact one input DOM identity");
    const {node} = await cdp.send("DOM.describeNode",{nodeId:nodeIds[0]});
    const {nodes} = await cdp.send("Accessibility.getPartialAXTree",{
      backendNodeId:node.backendNodeId,fetchRelatives:false
    });
    const ax = nodes.find(x=>x.backendDOMNodeId===node.backendNodeId);
    check(ax && !ax.ignored, stage+": input must have a real AX node");
    const dom = await input.evaluate(el => {
      const desc = (el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
      return {ariaInvalid:el.getAttribute("aria-invalid"),describedBy:desc,
        linked:desc.map(id=>{
          const found=document.getElementById(id);
          return {id,role:found?.getAttribute("role")??null,text:found?.textContent??null};
        }),focused:document.activeElement===el,type:el.type};
    });
    const props = Object.fromEntries((ax.properties??[]).filter(x=>
      ["invalid","focusable","focused","editable","settable"].includes(x.name)).map(x=>[x.name,x.value?.value??null]));
    const evidence = {stage,expectsError,role:ax.role?.value??null,name:ax.name?.value??"",
      description:ax.description?.value??"",invalid:props.invalid??null,props,dom,
      visibleError:await alert.count() ? normalize(await alert.innerText()) : null,
      saveDisabled:await save.isDisabled()};
    // The actual Chromium AX semantics decide the result, not attrs alone.
    const invalid = String(evidence.invalid)==="true";
    const explainsError = normalize(evidence.description).includes(errorText);
    const linkedAlert = dom.linked.some(x=>x.role==="alert" && normalize(x.text)===errorText);
    const linkedMissing = dom.linked.some(x=>x.text===null);
    const stableName = normalize(evidence.name)===label;
    evidence.invalidState = invalid;
    evidence.describesVisibleError = explainsError;
    evidence.linkedVisibleAlert = linkedAlert;
    evidence.stableName = stableName;
    // If baseline has actual invalid + description but no DOM idref, don't
    // invent absence. Record this distinction and do not justify a new fix
    // without the real AX omission. For the proposed useId implementation the
    // candidate should additionally link its existing role=alert directly.
    evidence.semanticPass = stableName && dom.focused && dom.type==="password"
      && (expectsError ? invalid && explainsError : !invalid && !explainsError);
    evidence.relationPass = expectsError ? linkedAlert && !linkedMissing : !linkedAlert && !linkedMissing;
    return evidence;
  }
  const result=[];
  try {
    await input.scrollIntoViewIfNeeded();
    await input.click();
    result.push(await fieldAX("initial-empty",false));
    // Real user input; literal deliberately includes a space. Do not click Save.
    await input.fill("fixture bad");
    await alert.waitFor({state:"visible"});
    check(normalize(await alert.innerText())===errorText && await save.isDisabled(),
      "Visible existing validation and Save prevention must work");
    check(await input.evaluate((el, expected) => el.value === expected, "fixture bad"), "Synthetic draft not retained");
    // Keyboard leave/re-enter the field: Tab focuses adjacent reveal button
    // but MUST NOT activate it; reverse Tab truly returns focus to the field.
    const reveal=card.getByRole("button",{name:"显示敏感内容",exact:true});
    await input.press("Tab");
    check(await reveal.evaluate(el=>document.activeElement===el)
      && await input.getAttribute("type")==="password","Tab must leave, not reveal");
    await page.keyboard.press("Shift+Tab");
    check(await input.evaluate(el=>document.activeElement===el),"Keyboard refocus must actually occur");
    result.push(await fieldAX("invalid-keyboard-refocus",true));
    // A visible ASCII-only synthetic draft removes the error and enables Save.
    // We verify enablement ONLY, never execute the save.
    await input.fill("fixture-good");
    await alert.waitFor({state:"hidden"});
    check(await input.evaluate((el, expected) => el.value === expected, "fixture-good") && !await save.isDisabled(),
      "Valid draft should clear the error and make ordinary Save available");
    result.push(await fieldAX("corrected-unsaved",false));
    await input.fill("");
    check(await input.evaluate((el, expected) => el.value === expected, "") && await save.isDisabled() && await alert.count()===0,
      "Clear returns to the unchanged confirmed state");
    result.push(await fieldAX("cleared-unsaved",false));
    for (const name of ["开启应用 API","要求密钥验证"]) {
      check(await card.getByRole("switch",{name,exact:true}).getAttribute("aria-checked")==="false",
        "The fixture must remain closed throughout");
    }
  } finally { await cdp.detach(); }
  const audit=await page.evaluate(()=>({
    reads:window.appApiKeyValidationAX.reads,
    forwardedGets:window.appApiKeyValidationAX.forwardedGets,
    denied:window.appApiKeyValidationAX.denied,
    modelWrites:window.modelJsonDraftFixture.writes
  }));
  check(audit.reads>=1 && audit.denied.length===0 && audit.modelWrites===0,
    "No writes, unexpected operation or external transport in fixture: "+JSON.stringify(audit));
  const invalid=result.find(x=>x.expectsError);
  return {passed:result.every(x=>x.semanticPass && x.relationPass),result,
    functionalControlsPassed:true,
    actualAxOmission:!invalid.invalidState || !invalid.describesVisibleError,
    audit,syntheticOnly:true,actualSettingsWrites:0,actualProviderCalls:0};
}
