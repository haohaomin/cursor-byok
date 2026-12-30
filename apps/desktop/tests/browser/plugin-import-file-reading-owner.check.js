async page => {
  const assert = (ok, m, v) => { if (!ok) throw Error(m + (v === undefined ? "" : ": " + JSON.stringify(v))); };
  const origin = new URL(page.url()).origin;
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback only");
  const aType = "fixture-import-read-a", bType = "fixture-import-read-b";
  const aName = "Synthetic reading A", bName = "Synthetic reading B";
  const fileName = "synthetic-held-a.json", fileContent = '{"fixture":"held A","fictional":true}';
  const results = [], realTransport = [], pageErrors = [], consoleErrors = [];
  const onPageError = e => pageErrors.push(String(e));
  const onConsole = m => { if (m.type() === "error") consoleErrors.push(m.text()); };
  page.on("pageerror", onPageError); page.on("console", onConsole);
  const networkGuard = route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== origin || req.method() !== "GET") {
      realTransport.push([req.method(), u.origin, u.pathname]);
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*", networkGuard);
  const more = page.getByRole("button", {name:"更多", exact:true});
  const idlePrimary = page.getByRole("button", {name:/^批量导入/});
  const busyPrimary = page.getByRole("button", {name:/^正在导入/});
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const snapshot = () => page.evaluate(() => {
    const p = window.importReadingOwner, f = window.managerFixture;
    const s = p.store.getSnapshot(), plugin = s.plugins.find(x => x.id === f.plugin.id);
    const possible = [...document.querySelectorAll('input[type="file"]')].filter(x => x.isConnected && x.accept === ".json" && x.multiple);
    const old = p.originalInput;
    return {
      status:s.pluginListRead.status, groups:plugin?.resources.map(r => ({type:r.type, importable:!!r.import})) ?? [],
      aNodes:possible.length, oldConnected:!!old?.isConnected, originalIsCurrent:possible.length === 1 && possible[0] === old,
      oldValueEmpty:old?.value === "", oldFilesEmpty:old?.files?.length === 0,
      changes:p.changes, reads:p.reads, sourceReads:p.sourceReads, released:p.released,
      requests:p.requests, blocked:p.blocked, latchErrors:p.latchErrors,
      permit:p.permit, hash:location.hash, zeroAccounts:f.plugin.resources.every(r => r.resources.length === 0)
    };
  });
  const safe = s => {
    assert(s.blocked.length === 0 && s.latchErrors.length === 0 && s.zeroAccounts &&
      s.requests.length <= 1 && realTransport.length === 0 && pageErrors.length === 0 && consoleErrors.length === 0,
      "Unsafe or invalid synthetic fixture; not a product RED", {s,realTransport,pageErrors,consoleErrors});
  };
  async function start(mode) {
    await page.setViewportSize({width:1100,height:720});
    await page.goto(origin + "/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&readingOwner=" + mode + "#/plugins", {waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => !!window.managerFixture);
    await more.waitFor();
    await page.evaluate(async ({aType,bType,aName,bName,fileName,fileContent}) => {
      const f = window.managerFixture;
      const base = structuredClone(f.plugin.resources[0]);
      const make = (type,name,accept,multiple) => ({...structuredClone(base),type,displayName:name,
        add:[],actions:[],canRefresh:false,canExport:false,canRemove:false,selection:null,
        import:{displayName:name,description:null,accept:[accept],multiple},resources:[]});
      f.plugin.resources = [make(aType,aName,".json",true),make(bType,bName,".txt",false)];
      f.plugin.providers=[{id:"fixture-provider",pluginId:f.plugin.id,displayName:"Synthetic provider",description:null,providerType:"openai",resourceType:bType,hasModels:false,configured:false,models:[]}];
      const {appStore} = await import("/__byok-api__/src/shared/store/appStore.ts");
      const root = "/__byok-api__/api", oldFetch = window.fetch;
      const aPath = root + "/plugins/" + encodeURIComponent(f.plugin.id) + "/resources/" + encodeURIComponent(aType) + "/import";
      const gets = new Set(["/models","/aliases","/aliases/settings","/aliases/metrics","/overview","/settings/observability",
        "/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins/runtime","/plugins","/channels","/llm-calls"]);
      const p = window.importReadingOwner = {
        store:appStore, originalInput:null, selectedFile:null, originalA:null, release:null, released:false,
        changes:[],reads:[],sourceReads:[],requests:[],blocked:[],latchErrors:[],permit:false
      };
      document.addEventListener("change", e => {
        const el = e.target;
        if (!(el instanceof HTMLInputElement) || el.type !== "file") return;
        const file = el.files?.[0];
        p.changes.push({original:el === p.originalInput, connected:el.isConnected, count:el.files?.length ?? 0,
          name:file?.name, trusted:e.isTrusted});
        if (el === p.originalInput && file?.name === fileName) p.selectedFile = file;
      }, true);
      const nativeText = File.prototype.text;
      File.prototype.text = async function() {
        // Delegate all unrelated reads. Only the single precise fictional File from the actual original chooser is latched.
        if (this.name !== fileName) return nativeText.call(this);
        if (this !== p.selectedFile || p.reads.length !== 0 || !p.originalInput?.isConnected) {
          p.latchErrors.push("Unexpected File identity or duplicate latch");
          throw Error("Synthetic File identity mismatch");
        }
        const raw = await nativeText.call(this);
        if (raw !== fileContent) { p.latchErrors.push("Wrong fictional bytes"); throw Error("Synthetic bytes mismatch"); }
        p.reads.push({name:this.name,size:this.size,originalFile:this === p.selectedFile,raw,
          originalNodeConnected:p.originalInput.isConnected,hash:location.hash});
        return new Promise(resolve => {
          p.release = () => {
            if (p.released) throw Error("Duplicate latch release");
            p.released = true; p.release = null; resolve(raw);
          };
        });
      };
      window.fetch = async (input,init) => {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (u.origin === location.origin && method === "GET" && u.pathname.startsWith(root + "/") &&
            gets.has(u.pathname.slice(root.length))) {
          const response = await oldFetch(input,init);
          if (u.pathname === root + "/plugins") {
            const json = await response.clone().json();
            const groupTypes = json.find(x => x.id === f.plugin.id)?.resources.map(x => x.type) ?? [];
            p.sourceReads.push({status:response.status,groupTypes});
          }
          return response;
        }
        let body = null;
        try { if (init?.body) body = JSON.parse(String(init.body)); } catch {}
        const expected = [{name:fileName,content:fileContent}];
        if (u.origin !== location.origin || method !== "POST" || u.pathname !== aPath || u.search ||
            !p.permit || !p.released || p.requests.length || JSON.stringify(body) !== JSON.stringify(expected)) {
          p.blocked.push({method,path:u.pathname,body}); throw Error("Unexpected fictional import operation");
        }
        p.permit = false;
        const receipt = {path:u.pathname,body,status:200,consumed:false};
        p.requests.push(receipt);
        const response = Response.json({added:1,updated:0,warnings:[],modelSyncError:null});
        for (const name of ["json","text"]) {
          const consume = response[name].bind(response);
          response[name] = async () => {
            const data = await consume(); receipt.consumed = true; return data;
          };
        }
        return response;
      };
      await appStore.refreshPlugins();
    }, {aType,bType,aName,bName,fileName,fileContent});
    await frames();
  }
  async function publish(kind, expectedTypes) {
    const readsBefore = (await snapshot()).sourceReads.length;
    await page.evaluate(async ({kind,aType,bType}) => {
      const p = window.importReadingOwner, f = window.managerFixture;
      const a = f.plugin.resources.find(g => g.type === aType);
      const b = f.plugin.resources.find(g => g.type === bType);
      if (!b) throw Error("Missing B control group");
      if (kind === "remove") {
        if (!a) throw Error("Missing original A to remove");
        p.originalA = structuredClone(a); f.plugin.resources = [b];
      } else if (kind === "readd") {
        if (a || !p.originalA) throw Error("No accepted removal before reappearance");
        // Identical descriptor fields with same stable type; the React node must be a fresh instance.
        f.plugin.resources = [structuredClone(p.originalA),b];
      } else if (kind === "reorder") {
        if (!a) throw Error("Missing A for reorder");
        f.plugin.resources = [b,a];
      } else throw Error("Unexpected publication mode");
      await p.store.refreshPlugins();
    }, {kind,aType,bType});
    await page.waitForFunction(({expectedTypes,readsBefore}) => {
      const p = window.importReadingOwner, s = p.store.getSnapshot();
      const plugin = s.plugins.find(x => x.id === window.managerFixture.plugin.id);
      const latest = p.sourceReads.slice(readsBefore).at(-1);
      return s.pluginListRead.status === "ready" && plugin?.resources.every(r => !!r.import) &&
        JSON.stringify(plugin.resources.map(r => r.type)) === JSON.stringify(expectedTypes) &&
        latest?.status === 200 && JSON.stringify(latest.groupTypes) === JSON.stringify(expectedTypes);
    }, {expectedTypes,readsBefore}, {timeout:4000});
    await frames(); await frames();
    await page.waitForTimeout(700);
    const s = await snapshot(); safe(s);
    assert(s.requests.length === 0 && s.reads.length === 1 && !s.released, "No dispatch while the File.text latch is held", s);
    return s;
  }
  async function openExactA() {
    await more.click();
    const menu = page.getByRole("menu"); await menu.waitFor();
    const item = menu.getByRole("menuitem").filter({hasText:aName});
    assert(await item.count() === 1, "Need per-type A import entry on candidate");
    const opened = page.waitForEvent("filechooser");
    await item.click();
    const chooser = await opened;
    const el = chooser.element();
    await el.evaluate(node => {
      if (!(node instanceof HTMLInputElement) || !node.isConnected || node.accept !== ".json" || !node.multiple)
        throw Error("Wrong original fictional chooser node");
      // FileChooser.element() may evaluate in Playwright's isolated world. Mark
      // the same physical node, then acquire that exact node in the app world.
      node.setAttribute("data-synthetic-reading-owner", "original");
    });
    await page.evaluate(() => {
      const nodes=document.querySelectorAll('input[data-synthetic-reading-owner="original"]');
      if(nodes.length!==1||!nodes[0].isConnected||nodes[0].accept!==".json"||!nodes[0].multiple)throw Error("Cannot map unique original chooser node to application world");
      window.importReadingOwner.originalInput=nodes[0];
    });
    await chooser.setFiles({name:fileName,mimeType:"application/json",buffer:Buffer.from(fileContent)});
    await page.waitForFunction(() => {
      const p = window.importReadingOwner;
      return p.reads.length === 1 && typeof p.release === "function" && p.changes.length === 1;
    },null,{timeout:4000});
    await frames();
    return el;
  }
  try {
    for (const mode of ["control","reorder","remove-readd"]) {
      let el = null, held = null, removed = null, current = null, phase = "start";
      try {
        await start(mode);
        phase = "latch";
        el = await openExactA();
        held = await snapshot(); safe(held);
        assert(held.status === "ready" && held.hash === "#/plugins" &&
          JSON.stringify(held.groups.map(x => x.type)) === JSON.stringify([aType,bType]) &&
          held.groups.every(x => x.importable) && held.oldConnected && held.aNodes === 1 && held.originalIsCurrent &&
          held.reads.length === 1 && held.reads[0].originalFile && held.reads[0].raw === fileContent &&
          held.changes.length === 1 && held.changes[0].original && held.changes[0].connected &&
          held.changes[0].count === 1 && held.changes[0].name === fileName &&
          !held.oldFilesEmpty && !held.released && !held.requests.length && await busyPrimary.count() === 1 && await busyPrimary.isDisabled(),
          "Actual selected original File has not entered and held the import read", held);
        phase = "publication";
        if (mode === "reorder") {
          current = await publish("reorder",[bType,aType]);
          assert(current.oldConnected && current.aNodes === 1 && current.originalIsCurrent,
            "Reorder did not preserve exact A input; incomplete", current);
        } else if (mode === "remove-readd") {
          removed = await publish("remove",[bType]);
          assert(!removed.oldConnected && removed.aNodes === 0,
            "Actual accepted A absence did not remove old DOM input; incomplete", removed);
          current = await publish("readd",[aType,bType]);
          assert(!current.oldConnected && current.aNodes === 1 && !current.originalIsCurrent,
            "Same-type A did not acquire distinct current node; incomplete", current);
        } else current = await snapshot();
        safe(current);
        assert(await busyPrimary.count() === 1 && await busyPrimary.isDisabled() && !current.requests.length && !current.released,
          "Import should remain held before release",current);
      } catch (e) {
        // A failed precondition is retained evidence, NEVER a qualified RED.
        const observed = await snapshot().catch(() => null);
        results.push({mode,eligible:false,phase,reason:String(e),held,removed,current,observed});
        if (el) await el.dispose();
        continue;
      }
      // The only permitted fake request may happen after this qualified release.
      await page.evaluate(() => {
        const p = window.importReadingOwner;
        if (p.requests.length || p.released || p.permit || typeof p.release !== "function")
          throw Error("Invalid release boundary");
        p.permit = true;
        p.release();
      });
      let settled = true;
      try {
        await page.waitForFunction(() => {
          const p = window.importReadingOwner;
          return p.released && p.originalInput.value === "" && p.originalInput.files.length === 0;
        }, null, {timeout:4000});
        await idlePrimary.waitFor({state:"visible",timeout:4000});
      } catch (e) { settled = false; }
      await frames(); await page.waitForTimeout(700);
      const final = await snapshot(); safe(final);
      const req = final.requests[0] ?? null;
      const receiptOK = !req || (req.consumed && req.status === 200 &&
        JSON.stringify(req.body) === JSON.stringify([{name:fileName,content:fileContent}]));
      const idle = await idlePrimary.count() === 1 && await idlePrimary.isEnabled();
      const complete = settled && final.released && final.oldValueEmpty && final.oldFilesEmpty &&
        receiptOK && idle && final.reads.length === 1 && final.changes.length === 1;
      const stale = mode === "remove-readd" && !!req && receiptOK;
      const correct = complete && (mode === "remove-readd" ? !req : !!req);
      // Mark receipt evidence separately from completeness, but qualify a RED only with healthy positive controls.
      results.push({mode,eligible:true,complete,correct,stale,held,removed,current,final,idle,receiptOK});
      await page.evaluate(() => { window.importReadingOwner.permit = false; });
      if (el) await el.dispose();
    }
  } finally {
    await page.unroute("**/*",networkGuard);
    page.off("pageerror",onPageError); page.off("console",onConsole);
  }
  const healthyControls = ["control","reorder"].every(mode => {
    const r = results.find(x => x.mode === mode); return r?.eligible && r.complete && r.correct;
  });
  const readd = results.find(x => x.mode === "remove-readd");
  const coverageComplete = healthyControls && !!readd?.eligible && !!readd?.complete;
  const qualifiedStaleDispatch = healthyControls && !!readd?.eligible && !!readd?.stale;
  const boundarySafe = realTransport.length === 0 && pageErrors.length === 0 && consoleErrors.length === 0 &&
    results.every(r => { const s = r.final ?? r.observed; return s && !s.blocked.length && !s.latchErrors.length && s.zeroAccounts; });
  return {passed:boundarySafe && coverageComplete && !qualifiedStaleDispatch && !!readd?.correct,
    healthyControls,coverageComplete,qualifiedStaleDispatch:boundarySafe && qualifiedStaleDispatch,
    inconclusive:!boundarySafe || !coverageComplete,results,realTransport,pageErrors,consoleErrors,
    boundary:"Only exact in-memory A import response; no real POST, credentials, files, service or native operations"};
}
