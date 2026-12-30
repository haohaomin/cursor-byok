async page => {
  // Actual model editor + existing localized in-memory prompt fixture.
  // Exercise closed Select semantics in the browser AX tree, not mere DOM attrs.
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const loops = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(loops), "The fixture must be loopback only");
  const normalize = text => String(text ?? "").replace(/\s+/g, " ").trim();
  const nextFrame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const occurrences = (haystack, needle) => needle ? String(haystack ?? "").split(needle).length - 1 : 0;
  const results = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  const protocolHint = (locale, field) => field === (locale === "zh-CN" ? "请求协议" : "Request protocol")
    ? (locale === "zh-CN" ? "只决定请求与响应的格式，不会改变请求地址。" : "Only determines the request and response format; it does not change the request URL.") : "";
  async function snapshotAX(button, field, expected, stage, locale, expanded = false) {
    await nextFrame();
    check(await button.getAttribute("aria-expanded") === String(expanded), stage + ": unexpected expanded state");
    check(normalize(await button.innerText()) === expected, stage + ": visible committed value differs");
    const root = (await cdp.send("DOM.getDocument", { depth: 0 })).root.nodeId;
    // Source uses explicit aria-label. Within the sole visible editor each field is unique.
    const selector = '[role="dialog"] button[aria-label=' + JSON.stringify(field) + ']';
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root, selector });
    check(nodeIds.length === 1, stage + ": expected exact DOM identity for " + field);
    const { node } = await cdp.send("DOM.describeNode", {nodeId: nodeIds[0]});
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
      backendNodeId: node.backendNodeId, fetchRelatives: false
    });
    const ax = nodes.find(x => x.backendDOMNodeId === node.backendNodeId);
    check(ax && !ax.ignored, stage + ": current control is absent from AX");
    const evidence = { locale, field, stage, expected,
      role: ax.role?.value ?? null, name: ax.name?.value ?? "",
      description: ax.description?.value ?? "", value: ax.value?.value ?? "",
      ariaLabel: await button.getAttribute("aria-label"),
      describedBy: await button.getAttribute("aria-describedby"),
      focused: await button.evaluate(el => document.activeElement === el),
      properties: (ax.properties ?? []).filter(x => ["expanded","hasPopup","focusable","focused"].includes(x.name)),
    };
    // If the existing AX name/value already communicates the option, record that;
    // do not assume absence from missing aria-describedby alone.
    const represented = [evidence.name, evidence.description, evidence.value]
      .reduce((n,text) => n + occurrences(text, expected), 0);
    evidence.present = represented > 0;
    evidence.stableName = normalize(evidence.name) === field;
    evidence.singleAnnouncement = represented === 1;
    const hint = protocolHint(locale, field);
    const refs = await button.evaluate(el => {
      const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      return ids.map(id => {
        const targets = [...document.querySelectorAll("[id]")].filter(target => target.id === id);
        return {id, count: targets.length, text: targets[0]?.textContent?.replace(/\s+/g, " ").trim() ?? null};
      });
    });
    const expectedRefs = [...(expanded ? [] : [expected]), ...(hint ? [hint] : [])];
    evidence.refs = refs;
    evidence.hint = hint;
    evidence.hintPresent = hint ? occurrences(evidence.description, hint) === 1 : true;
    evidence.refPass = refs.length === expectedRefs.length && new Set(refs.map(ref=>ref.id)).size === refs.length
      && refs.every((ref, i) => ref.count === 1 && ref.text === expectedRefs[i]);
    evidence.passed = evidence.role === "button" && evidence.stableName
      && (expanded ? represented === 0 : evidence.present && evidence.singleAnnouncement)
      && evidence.hintPresent && evidence.refPass;
    return evidence;
  }
  async function exercise(dialog, locale, field, before, after, pendingFeedback) {
    const button = dialog.getByRole("button", {name: field, exact: true});
    await button.scrollIntoViewIfNeeded(); await button.focus();
    const initial = await snapshotAX(button, field, before, "initial", locale);
    await button.press("ArrowDown");
    await nextFrame();
    const oldChoice = page.getByRole("option", {name: before, exact: true});
    const nextChoice = page.getByRole("option", {name: after, exact: true});
    await nextChoice.waitFor({state: "visible"});
    const feedback = await button.evaluate(el => {
      const n = el.nextElementSibling;
      return n?.getAttribute("aria-live") === "polite" ? n.textContent : null;
    });
    // Arrow navigation moves the pending option, not the visible/committed value.
    check(await button.getAttribute("aria-expanded") === "true"
      && normalize(await button.innerText()) === before
      && await oldChoice.getAttribute("aria-selected") === "true"
      && await nextChoice.getAttribute("aria-selected") === "false"
      && await nextChoice.getAttribute("data-active") === "true"
      && feedback === pendingFeedback, field + ": keyboard pending control changed");
    const opened = await snapshotAX(button, field, before, "open", locale, true);
    await button.press("Escape");
    await dialog.waitFor({state:"visible"}); await nextFrame();
    check(await button.evaluate(el => document.activeElement === el), field + ": Escape lost focus");
    check(await page.getByRole("listbox").count() === 0, field + ": Escape left transient popup");
    const escaped = await snapshotAX(button, field, before, "escape", locale);
    async function refocus(expected, stage) {
      await page.keyboard.press("Tab");
      check(!(await button.evaluate(el => document.activeElement === el)), field + ": Tab did not leave trigger");
      await page.keyboard.press("Shift+Tab");
      check(await button.evaluate(el => document.activeElement === el), field + ": Shift+Tab did not return to trigger");
      return snapshotAX(button, field, expected, stage, locale);
    }
    const escapedRefocus = protocolHint(locale, field) ? await refocus(before, "escape-refocus") : null;
    await button.press("ArrowDown");
    await nextChoice.waitFor({state:"visible"});
    check(await nextChoice.getAttribute("data-active") === "true", field + ": next pending choice changed");
    await button.press("Enter");
    await nextFrame();
    check(await button.evaluate(el => document.activeElement === el), field + ": commit lost trigger focus");
    check(await page.getByRole("listbox").count() === 0, field + ": Enter left transient popup");
    const committed = await snapshotAX(button, field, after, "commit", locale);
    const commitRefocus = protocolHint(locale, field) ? await refocus(after, "commit-refocus") : null;
    results.push({locale, field, pending: {before, after, feedback}, initial, opened, escaped, escapedRefocus, committed, commitRefocus,
      passed: [initial, opened, escaped, escapedRefocus, committed, commitRefocus].filter(Boolean).every(snapshot => snapshot.passed)});
  }
  try {
    for (const locale of ["zh-CN","en-US"]) {
      const zh = locale === "zh-CN";
      const labels = zh ?
        {edit:"编辑", dialog:"编辑模型", cancel:"取消", type:"模型类型", protocol:"请求协议",
         effort:"推理强度", thinking:"思考强度", toggle:"自定义系统提示词", placement:"插入位置",
         before:"内置提示词之前", after:"内置提示词之后"}
        : {edit:"Edit", dialog:"Edit model", cancel:"Cancel", type:"Model type", protocol:"Request protocol",
         effort:"Reasoning effort", thinking:"Reasoning effort", toggle:"Custom system instructions",
         placement:"Placement", before:"Before built-in instructions", after:"After built-in instructions"};
      await page.setViewportSize(zh ? {width:1120,height:800} : {width:820,height:558});
      await page.goto(loops + "/__byok-api__/tests/browser/model-system-prompt.html?locale=" + locale + "#/harness/cursor");
      await page.getByText("Prompt fixture", {exact:true}).waitFor();
      await page.evaluate(async () => {
        const f = window.modelPromptFixture;
        const seed = f.models[0];
        f.models = [{...seed, model_hash:"prompt-fixture", model_id:"fixture-select-ax",
          display_name:"Prompt fixture", type:"openai", base_url:"https://fixture.invalid/models",
          api_key:"synthetic-unused-select-ax", openai_endpoint:"/v1/responses",
          reasoning_effort:"low", anthropic_thinking_effort:null,
          system_prompt_enabled:false, system_prompt:"", system_prompt_position:"after"}];
        const previous = window.fetch;
        const audit = window.modelSelectAXAudit = {
          denied: [], original: JSON.stringify(f.models), forwardedGets: 0
        };
        window.fetch = (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input, location.href);
          const m = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (u.origin !== location.origin || m !== "GET") {
            audit.denied.push([m,u.pathname]); return Promise.resolve(Response.json({message:"Synthetic blocked write"}, {status:400}));
          }
          audit.forwardedGets++;
          return previous(input,init);
        };
        const {appStore} = await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();
      });
      const open = () => page.getByRole("button", {name:labels.edit, exact:true}).click();
      await open();
      const dialog = page.getByRole("dialog", {name:labels.dialog, exact:true});
      await dialog.waitFor();
      // Responses API -> Chat; Low -> Medium; placement after -> before; provider changes last.
      await exercise(dialog,locale,labels.protocol,"Responses API","Chat Completions API","Chat Completions API (2/2)");
      await exercise(dialog,locale,labels.effort,"Low","Medium","Medium (4/7)");
      await dialog.getByRole("switch",{name:labels.toggle,exact:true}).click();
      await exercise(dialog,locale,labels.placement,labels.after,labels.before,labels.before+" (1/2)");
      await exercise(dialog,locale,labels.type,"OpenAI","Anthropic","Anthropic (2/2)");
      // setType() restores default extra-high because the seed's Anthropic effort was null.
      await exercise(dialog,locale,labels.thinking,"Extra High","Max","Max (5/5)");
      await dialog.getByRole("button",{name:labels.cancel,exact:true}).click();
      await dialog.waitFor({state:"hidden"});
      await open();await dialog.waitFor();
      const restored = {
        type: normalize(await dialog.getByRole("button",{name:labels.type,exact:true}).innerText()),
        protocol: normalize(await dialog.getByRole("button",{name:labels.protocol,exact:true}).innerText()),
        effort: normalize(await dialog.getByRole("button",{name:labels.effort,exact:true}).innerText()),
        prompt: await dialog.getByRole("switch",{name:labels.toggle,exact:true}).getAttribute("aria-checked"),
      };
      check(restored.type === "OpenAI" && restored.protocol === "Responses API"
        && restored.effort === "Low" && restored.prompt === "false", locale + ": cancel retained mutated draft");
      await dialog.getByRole("button",{name:labels.cancel,exact:true}).click();
      const audit = await page.evaluate(() => {
        const a = window.modelSelectAXAudit; const f = window.modelPromptFixture;
        return {denied:a.denied, forwardedGets:a.forwardedGets,
          unchanged:JSON.stringify(f.models)===a.original, successfulWrites:f.saves.length};
      });
      check(audit.denied.length === 0 && audit.unchanged && audit.successfulWrites === 0,
        locale + ": fixture observed unexpected transport or save");
      results.push({locale,control:"cancel and fresh reopen",restored,audit,passed:true});
    }
  } finally { await cdp.detach(); }
  const fields=results.filter(x=>x.field);
  return {passed:results.every(x=>x.passed),fieldCount:fields.length,
    axSnapshots:fields.length*3,additionalSnapshots:fields.reduce((n,x)=>n+1+Number(!!x.escapedRefocus)+Number(!!x.commitRefocus),0),missing:fields.flatMap(x=>[x.initial,x.escaped,x.committed]).filter(x=>!x.present).length,
    results,syntheticOnly:true,actualProviderCalls:0};
}
