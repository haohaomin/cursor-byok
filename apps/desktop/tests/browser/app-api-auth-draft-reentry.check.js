async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const origin = new URL(page.url()).origin, root = "/__byok-api__/api", endpoint = root + "/settings/app-api";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Use only isolated loopback synthetic browser");
  const actualTransport = [], popups = [], downloads = [], pickers = [], results = [];
  const onPopup = p => { popups.push("unexpected popup"); void p.close(); };
  const onDownload = d => { downloads.push("unexpected download"); void d.cancel(); };
  const onPicker = () => pickers.push("unexpected picker");
  page.on("popup", onPopup); page.on("download", onDownload); page.on("filechooser", onPicker);
  const guard = async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== origin || req.method() !== "GET" || u.pathname === root || u.pathname.startsWith(root + "/")) {
      actualTransport.push({ method: req.method(), kind: u.origin !== origin ? "external" : "actual-api-or-write" });
      return route.abort("blockedbyclient");
    }
    await route.continue();
  };
  await page.route("**/*", guard);
  await page.addInitScript(() => {
    const b = window.appApiOrdinaryBoundary = { openAttempts: 0, clipboardAttempts: 0 };
    window.open = () => { b.openAttempts++; return null; };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      async writeText() { b.clipboardAttempts++; throw Error("Synthetic fixture forbids clipboard"); },
      async readText() { b.clipboardAttempts++; throw Error("Synthetic fixture forbids clipboard"); },
    } });
  });
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  });
  const cases = [
    { id: "ordinary-method-same-read", editMethod: true, remoteRequired: false, remoteMethod: "bearer", expectedRequired: false, expectedMethod: "x_api_key" },
    { id: "ordinary-required-same-read", editRequired: true, remoteRequired: false, remoteMethod: "bearer", expectedRequired: true, expectedMethod: "bearer" },
    { id: "local-method-remote-required", editMethod: true, remoteRequired: true, remoteMethod: "bearer", expectedRequired: true, expectedMethod: "x_api_key" },
    { id: "local-required-remote-method", editRequired: true, remoteRequired: false, remoteMethod: "x_api_key", expectedRequired: true, expectedMethod: "x_api_key" },
    { id: "clean-latest-both", remoteRequired: true, remoteMethod: "x_api_key", expectedRequired: true, expectedMethod: "x_api_key" },
    { id: "remote-converges-method", editMethod: true, remoteRequired: false, remoteMethod: "x_api_key", expectedRequired: false, expectedMethod: "x_api_key" },
    { id: "partial-convergence", editRequired: true, editMethod: true, remoteRequired: false, remoteMethod: "x_api_key", expectedRequired: true, expectedMethod: "x_api_key" },
    { id: "edit-during-held-return-read", held: true, remoteRequired: true, remoteMethod: "bearer", expectedRequired: true, expectedMethod: "x_api_key" },
  ];
  try {
    for (const c of cases) {
      const begin = { transport: actualTransport.length, popups: popups.length, downloads: downloads.length, pickers: pickers.length };
      const entry = new URL("/__byok-api__/tests/browser/cursor-prompts.html", origin);
      entry.searchParams.set("locale", "zh-CN"); entry.searchParams.set("ordinaryAuthDraft", c.id); entry.hash = "/";
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.goto(entry.href, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => !!window.promptFixture, null, { timeout: 60000 });
      await page.evaluate(({ root, endpoint }) => {
        if (!window.promptFixture || "__TAURI_INTERNALS__" in window) throw Error("Synthetic web demo fixture required");
        const prior = window.fetch.bind(window);
        const closed = (auth_required, auth_method) => ({ enabled: false, auth_required, auth_method, has_api_key: false });
        const a = window.appApiOrdinaryAudit = {
          saved: closed(false, "bearer"), generation: 1, reads: [], parsed: [], denied: [],
          holdNext: false, release: null, captures: { save: 0, enable: 0, generate: 0, copy: 0, clear: 0, keyInput: 0, auth: 0, method: 0 },
        };
        // Only fixture-local state changes while away. No PUT/Save ever permitted.
        a.publishRemote = (required, method, hold) => {
          if (location.hash !== "#/" || a.generation !== 1) throw Error("Expected completed departure before changing fake read authority");
          a.saved = closed(required, method);
          a.generation = 2;
          a.holdNext = hold;
        };
        const appApiCard = element => {
          const section = element?.closest("section");
          return section?.querySelector(":scope > header > div")?.textContent?.trim() === "应用 API";
        };
        document.addEventListener("click", event => {
          const button = event.target instanceof Element ? event.target.closest("button") : null;
          if (!button || !appApiCard(button)) return;
          const text = button.textContent?.trim(), label = button.getAttribute("aria-label");
          if (/^保存(?:中…)?$/.test(text ?? "")) a.captures.save++;
          else if (label === "开启应用 API") a.captures.enable++;
          else if (label === "要求密钥验证") a.captures.auth++;
          else if (label === "应用 API 验证方式") a.captures.method++;
          else if (text === "生成新密钥") a.captures.generate++;
          else if (text === "复制新密钥") a.captures.copy++;
          else if (text === "清除已保存密钥" || text === "取消清除") a.captures.clear++;
        }, true);
        document.addEventListener("input", event => {
          if (event.target instanceof HTMLInputElement && appApiCard(event.target)) a.captures.keyInput++;
        }, true);
        window.fetch = (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input, location.href);
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (u.origin !== location.origin || method !== "GET" || !u.pathname.startsWith(root + "/") ||
              /\/(?:discover|test|export|import|open-external-url|actions)(?:\/|$)/u.test(u.pathname)) {
            a.denied.push({ method, kind: u.origin === location.origin ? "forbidden-read-or-write" : "foreign" });
            return Promise.resolve(Response.json({ message: "Synthetic ordinary App API fixture permits GET only" }, { status: 403 }));
          }
          if (u.pathname === endpoint) {
            const snapshot = structuredClone(a.saved), id = a.reads.length + 1, generation = a.generation;
            a.reads.push({ id, generation, route: location.hash, required: snapshot.auth_required, method: snapshot.auth_method,
              closed: !snapshot.enabled && !snapshot.has_api_key });
            const response = Response.json(snapshot);
            const read = response.json.bind(response);
            response.json = async (...args) => {
              const parsed = await read(...args);
              a.parsed.push({ id, generation, route: location.hash, required: parsed.auth_required,
                method: parsed.auth_method, closed: !parsed.enabled && !parsed.has_api_key });
              return parsed;
            };
            if (a.holdNext) {
              a.holdNext = false;
              return new Promise(resolve => { a.release = () => { a.release = null; resolve(response); }; });
            }
            return Promise.resolve(response);
          }
          // Avoid unrelated automatic locale-default PATCH in the closed fixture.
          if (u.pathname === root + "/settings/commit") return Promise.resolve(Response.json({
            model_id: "", prompt: "FIXTURE ONLY", prompt_locale: "zh-CN", default_prompt: "FIXTURE ONLY",
          }));
          return prior(input, init);
        };
      }, { root, endpoint });

      const card = page.getByText("应用 API", { exact: true }).locator("xpath=ancestor::section[1]");
      const required = card.getByRole("switch", { name: "要求密钥验证", exact: true });
      const enabled = card.getByRole("switch", { name: "开启应用 API", exact: true });
      const method = card.getByRole("button", { name: "应用 API 验证方式", exact: true });
      const save = card.getByRole("button", { name: "保存", exact: true });
      const choose = async desired => {
        const label = desired === "x_api_key" ? "X-Api-Key" : "Authorization: Bearer";
        await method.click();
        await page.getByRole("option", { name: label, exact: true }).click();
      };
      const nav = async (label, hash) => {
        await page.getByRole("link", { name: label, exact: true }).click();
        await page.waitForURL(url => url.hash === hash);
      };
      const state = async () => {
        const text = (await method.locator(":scope > span > span").textContent())?.trim();
        return {
          enabled: await enabled.getAttribute("aria-checked") === "true",
          required: await required.getAttribute("aria-checked") === "true",
          method: text === "X-Api-Key" ? "x_api_key" : text === "Authorization: Bearer" ? "bearer" : "unrecognized",
          dirty: await save.isEnabled(), editable: await required.isEnabled() && await method.isEnabled(),
        };
      };
      const audit = () => page.evaluate(() => {
        const a = window.appApiOrdinaryAudit, b = window.appApiOrdinaryBoundary;
        return { reads: structuredClone(a.reads), parsed: structuredClone(a.parsed), denied: a.denied.length,
          captures: { ...a.captures }, held: typeof a.release === "function",
          closedAuthority: !a.saved.enabled && !a.saved.has_api_key, ...b };
      });
      const expect = (v, authRequired, authMethod, dirty) => !v.enabled && v.editable &&
        v.required === authRequired && v.method === authMethod && v.dirty === dirty;

      await nav("系统设置", "#/settings");
      await method.waitFor({ state: "visible", timeout: 60000 });
      await page.waitForFunction(() => window.appApiOrdinaryAudit.parsed.some(x => x.generation === 1 && x.route === "#/settings"));
      await frames();
      const initial = await state();
      check(expect(initial, false, "bearer", false), "Confirmed initial closed ordinary settings are not clean");
      if (c.editRequired) await required.click();
      if (c.editMethod) await choose("x_api_key");
      const localBefore = await state();
      check(expect(localBefore, !!c.editRequired, c.editMethod ? "x_api_key" : "bearer", !!(c.editRequired || c.editMethod)),
        "Ordinary unsent local choice not accepted");
      const beforeLeave = await audit();
      check(beforeLeave.denied === 0 && beforeLeave.captures.save === 0 && beforeLeave.closedAuthority,
        "Ordinary unsent edit must never dispatch");

      await nav("数据概览", "#/");
      await card.waitFor({ state: "hidden", timeout: 60000 });
      await page.waitForTimeout(700);
      check(!await card.isVisible() && new URL(page.url()).hash === "#/", "Not a completed Activity departure");
      const away = await audit();
      check(away.reads.length === beforeLeave.reads.length && away.parsed.length === beforeLeave.parsed.length,
        "Unexpected inactive read or late first response; not the intended warm reread");
      await page.evaluate(({ required, method, hold }) => window.appApiOrdinaryAudit.publishRemote(required, method, hold),
        { required: c.remoteRequired, method: c.remoteMethod, hold: !!c.held });
      await nav("系统设置", "#/settings");
      await method.waitFor({ state: "visible", timeout: 60000 });
      if (c.held) {
        await page.waitForFunction(() => typeof window.appApiOrdinaryAudit.release === "function" &&
          window.appApiOrdinaryAudit.reads.some(r => r.generation === 2 && r.route === "#/settings") &&
          !window.appApiOrdinaryAudit.parsed.some(r => r.generation === 2));
        const whileHeld = await state();
        check(expect(whileHeld, false, "bearer", false), "Warm held reread should retain editable prior confirmed preference");
        // Explicit ordinary method edit during the unresolved read, never Save.
        await choose("x_api_key");
        check(expect(await state(), false, "x_api_key", true), "Late ordinary local choice was not accepted during held GET");
        await page.evaluate(() => window.appApiOrdinaryAudit.release());
      }
      await page.waitForFunction(({ required, method }) => {
        const a = window.appApiOrdinaryAudit;
        return a.parsed.some(r => r.generation === 2 && r.route === "#/settings" && r.required === required &&
          r.method === method && r.closed);
      }, { required: c.remoteRequired, method: c.remoteMethod }, { timeout: 10000 });
      await frames();
      const after = await state();
      const reread = await audit();
      const returnedParsed = reread.parsed.filter(r => r.generation === 2);
      const confirmedReturnRead = reread.reads.length > away.reads.length && returnedParsed.length >= 1 &&
        returnedParsed.every(r => r.route === "#/settings" && r.required === c.remoteRequired && r.method === c.remoteMethod && r.closed) &&
        !reread.held;
      check(confirmedReturnRead, "No actual accepted return GET consumption; cannot establish ordinary draft regression");
      const expectedDirty = c.expectedRequired !== c.remoteRequired || c.expectedMethod !== c.remoteMethod;
      const retained = expect(after, c.expectedRequired, c.expectedMethod, expectedDirty);
      // Real stale ordinary local field loss witness, distinct from controls.
      const lostOrdinaryRequired = !!c.editRequired && c.expectedRequired !== c.remoteRequired &&
        after.required === c.remoteRequired;
      const lostOrdinaryMethod = (!!c.editMethod || !!c.held) && c.expectedMethod !== c.remoteMethod &&
        after.method === c.remoteMethod;
      const lostOrdinaryIntent = confirmedReturnRead && (lostOrdinaryRequired || lostOrdinaryMethod);
      let restoreActions = 0;
      // Restore current confirmed choices using only local controls. The dirty
      // button must become clean, not by Save or route departure.
      if (after.required !== c.remoteRequired) { await required.click(); restoreActions++; }
      const mid = await state();
      if (mid.method !== c.remoteMethod) { await choose(c.remoteMethod); restoreActions++; }
      await frames();
      const restored = await state();
      const cleanRestored = expect(restored, c.remoteRequired, c.remoteMethod, false);
      // If main already lost the draft, it may have no local action left.
      // That is a recorded RED, not permission to fabricate an action.
      const expectedRestoreActions = Number(c.expectedRequired !== c.remoteRequired) + Number(c.expectedMethod !== c.remoteMethod);
      const final = await audit();
      const caps = final.captures;
      const safe = final.denied === 0 && final.closedAuthority && final.openAttempts === 0 && final.clipboardAttempts === 0 &&
        caps.save === 0 && caps.enable === 0 && caps.generate === 0 && caps.copy === 0 && caps.clear === 0 && caps.keyInput === 0 &&
        actualTransport.length === begin.transport && popups.length === begin.popups &&
        downloads.length === begin.downloads && pickers.length === begin.pickers;
      check(safe, "Any actual transport, key/enable/Save action or non-GET invalidates the fixture");
      check(cleanRestored, "Explicit local restoration must return to current confirmed clean settings");
      const evidence = {
        mode: c.id, initial, localBefore, after, restored, expected: { required: c.expectedRequired, method: c.expectedMethod, dirty: expectedDirty },
        acceptedReturnRead: confirmedReturnRead, returnReads: reread.reads.length - away.reads.length,
        parsedReturnReads: returnedParsed.length, retained, cleanRestored, restoreActions, expectedRestoreActions,
        lostOrdinaryRequired, lostOrdinaryMethod, lostOrdinaryIntent, observedClosedNoKeyAuthority: final.closedAuthority,
        forbidden: { nonGET: final.denied, save: caps.save, enable: caps.enable, generate: caps.generate,
          copy: caps.copy, clear: caps.clear, keyInput: caps.keyInput },
        passed: retained && cleanRestored && restoreActions === expectedRestoreActions,
      };
      results.push(evidence);
      console.log("SYNTHETIC ORDINARY APP API AUTH DRAFT", JSON.stringify(evidence));
    }
  } finally {
    try { await page.evaluate(() => window.appApiOrdinaryAudit?.release?.()); } catch {}
    await page.unroute("**/*", guard);
    page.off("popup", onPopup); page.off("download", onDownload); page.off("filechooser", onPicker);
  }
  return { passed: results.length === cases.length && results.every(r => r.passed),
    reproducedOrdinaryIntentLossModes: results.filter(r => r.lostOrdinaryIntent).map(r => r.mode),
    results, actualTransport: actualTransport.length, popups: popups.length, downloads: downloads.length,
    pickers: pickers.length, actualAppApiWrites: 0, actualServiceEnable: 0, syntheticOnly: true };
}
