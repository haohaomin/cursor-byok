// Actual plugin-card More menu with 32 non-destructive synthetic actions
// and three legal exportable resource types. Pure GET; never activate a menu item.
async page => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const normalize = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback fixture only");
  const results = [], downloads = [], popups = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  page.on("popup", popup => popups.push("unexpected popup"));
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  });
  const locales = [
    { locale: "en-US", more: "More", export: "Bulk export", batch: "Batch Synthetic action ",
      normalizedGroup: "Synthetic accounts" },
    { locale: "zh-CN", more: "更多", export: "批量导出", batch: "批量 合成动作 ",
      normalizedGroup: "合成账号" },
  ];
  const types = ["alpha", "beta", "gamma"];
  const groupDisplay = {
    alpha: { "en-US": "Synthetic accounts", "zh-CN": "合成账号" },
    // English whitespace differs in source, but the real normalized menu name
    // collides. Chinese is an exact duplicate.
    beta: { "en-US": "  Synthetic    accounts  ", "zh-CN": "合成账号" },
    gamma: { "en-US": "Synthetic accounts (alpha)", "zh-CN": "合成账号 (alpha)" },
  };
  function expectedLabels(language) {
    return [
      language.export + ": " + language.normalizedGroup + " (alpha)",
      language.export + ": " + language.normalizedGroup + " (beta)",
      language.export + ": " + language.normalizedGroup + " (alpha) (gamma)",
    ];
  }

  for (const language of locales) {
    const entry = new URL("/__byok-api__/tests/browser/plugin-manager.html", origin);
    entry.searchParams.set("locale", language.locale);
    entry.hash = "/plugins";
    await page.setViewportSize({ width: 820, height: 558 });
    await page.goto(entry.href, { timeout: 60000 });
    await page.locator('html[lang="' + language.locale + '"]').waitFor({ state: "attached", timeout: 60000 });
    const more = page.getByRole("button", { name: language.more, exact: true });
    const menu = page.getByRole("menu");
    await more.waitFor({ state: "visible", timeout: 60000 });
    await page.evaluate(async ({ types, groupDisplay }) => {
      const fixture = window.managerFixture;
      const plugin = fixture.plugin;
      const base = structuredClone(plugin.resources[0]);
      const seedAccount = structuredClone(base.resources[0]);
      const prior = window.fetch;
      const make = (type, displayName, canExport, empty = false) => ({
        ...structuredClone(base), type, displayName,
        add: [], import: null, actions: [], canRefresh: false, canRemove: false,
        canExport, selection: null,
        resources: empty ? [] : [{
          ...structuredClone(seedAccount), id: "fixture-" + type + "-resource",
          displayName: "Synthetic " + type + " resource",
          metrics: [], automations: {}, description: null,
        }],
      });
      plugin.name = "Synthetic multi-resource export plugin";
      plugin.resources = [
        ...types.map(type => make(type, groupDisplay[type], true)),
        make("no-export", { "en-US": "Forbidden export group", "zh-CN": "不可导出组" }, false),
        make("empty", { "en-US": "Empty export group", "zh-CN": "空导出组" }, true, true),
      ];
      // Valid custom descriptor shape: at least one provider, and each
      // referencing its declared resource type. No actual provider or model.
      plugin.providers = types.map(type => ({
        id: type + "-provider", pluginId: plugin.id, displayName: "Synthetic " + type + " provider",
        description: null, providerType: "openai", resourceType: type,
        hasModels: false, configured: true, models: [],
      }));
      plugin.resources[0].actions = Array.from({ length: 32 }, (_, i) => ({
        id: "synthetic-" + i, displayName: { "en-US": "Synthetic action " + (i + 1), "zh-CN": "合成动作 " + (i + 1) },
        description: null, target: "resource", destructive: false, automation: null,
      }));
      const audit = window.multiExportMenuAudit = {
        gets: [], denied: [], menuActivations: [], original: JSON.stringify(plugin),
      };
      document.addEventListener("click", event => {
        const button = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null;
        if (button) audit.menuActivations.push({ text: button.textContent?.trim(), trusted: event.isTrusted });
      }, true);
      window.fetch = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        // Export GET is deliberately blocked as well: this fixture does not
        // select, download, invoke a desktop bridge, or run a batch action.
        if (url.origin !== location.origin || method !== "GET" ||
            !url.pathname.startsWith("/__byok-api__/api/") ||
            /\/(?:export|actions|refresh|discover|test|open-external-url)(?:\/|$)/.test(url.pathname)) {
          audit.denied.push({ method, path: url.pathname, origin: url.origin });
          return Promise.resolve(Response.json({ message: "Blocked synthetic operation" }, { status: 403 }));
        }
        audit.gets.push(url.pathname);
        return prior(input, init);
      };
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refreshPlugins();
      const snapshot = appStore.getSnapshot();
      const actual = snapshot.plugins.find(p => p.id === plugin.id);
      audit.store = {
        name: actual?.name,
        resources: actual?.resources.map(r => ({
          type: r.type, canExport: r.canExport, count: r.resources.length, actions: r.actions.length,
        })),
        batchCount: snapshot.pluginBatches.get(plugin.id)?.length ?? -1,
      };
    }, { types, groupDisplay });
    await page.getByText("Synthetic multi-resource export plugin", { exact: true }).waitFor({ state: "visible", timeout: 60000 });
    check(await more.count() === 1, "Fixture should show exactly one real plugin More control");
    const before = await page.evaluate(() => window.multiExportMenuAudit.store);
    check(before?.name === "Synthetic multi-resource export plugin" && before.batchCount === 32 &&
      JSON.stringify(before.resources) === JSON.stringify([
        { type: "alpha", canExport: true, count: 1, actions: 32 },
        { type: "beta", canExport: true, count: 1, actions: 0 },
        { type: "gamma", canExport: true, count: 1, actions: 0 },
        { type: "no-export", canExport: false, count: 1, actions: 0 },
        { type: "empty", canExport: true, count: 0, actions: 0 },
      ]), "Actual synthetic store does not contain the three legitimate eligible groups " + JSON.stringify(before));

    const cdp = await page.context().newCDPSession(page);
    const visited = [];
    let setSize, last, wrappedFirst, wrappedLast, restored;
    async function waitPosition(index) {
      await page.waitForFunction(index => {
        const el = document.activeElement;
        return el?.getAttribute("role") === "menuitem" &&
          el.getAttribute("aria-posinset") === String(index) &&
          !!el.closest('[role="menu"]');
      }, index, { timeout: 60000 });
      await frames();
    }
    async function focusedAX() {
      const geometry = await menu.evaluate(root => {
        const action = document.activeElement;
        if (!(action instanceof HTMLButtonElement) || !root.contains(action)) throw Error("No real focused menu button");
        const scroll = [...root.querySelectorAll("div")].find(node =>
          getComputedStyle(node).overflowY === "auto" && node.scrollHeight > node.clientHeight);
        if (!scroll) throw Error("No actual scrollable long-menu viewport");
        const r = scroll.getBoundingClientRect(), a = action.getBoundingClientRect();
        const top = r.top + scroll.clientTop, bottom = top + scroll.clientHeight;
        const hit = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
        const visible = a.top >= Math.max(top, 0) - 1 && a.bottom <= Math.min(bottom, innerHeight) + 1;
        return {
          text: action.textContent.trim(), role: action.getAttribute("role"), disabled: action.disabled,
          position: Number(action.getAttribute("aria-posinset")), size: Number(action.getAttribute("aria-setsize")),
          mountCount: root.querySelectorAll('[role="menuitem"]').length,
          fitsViewport: r.top >= 0 && r.bottom <= innerHeight + 1,
          menuFitsX: root.getBoundingClientRect().left >= -1 && root.getBoundingClientRect().right <= innerWidth + 1,
          visible, hit: action === hit || action.contains(hit),
          scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
        };
      });
      const { result } = await cdp.send("Runtime.evaluate", {
        expression: "document.activeElement", returnByValue: false,
      });
      check(!!result.objectId, "Missing actual focused menu node");
      const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
      const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
        backendNodeId: node.backendNodeId, fetchRelatives: false,
      });
      const self = nodes.find(n => n.backendDOMNodeId === node.backendNodeId);
      check(self && !self.ignored, "Focused menuitem absent from computed AX");
      const witness = { ...geometry, text: normalize(geometry.text),
        axName: normalize(self.name?.value), axRole: self.role?.value, ignored: self.ignored,
        properties: (self.properties ?? []).filter(p => ["focused", "focusable", "disabled", "posInSet", "setSize"].includes(p.name)),
      };
      check(witness.role === "menuitem" && witness.axRole === "menuitem" && !witness.disabled &&
        witness.axName === witness.text && witness.fitsViewport && witness.menuFitsX &&
        witness.visible && witness.hit && witness.mountCount < witness.size && witness.scrollHeight > witness.clientHeight,
        "Actual long-menu keyboard/AX/geometry control failed " + JSON.stringify(witness));
      return witness;
    }
    try {
      await cdp.send("DOM.enable");
      await cdp.send("Accessibility.enable");
      await more.focus();
      await page.keyboard.press("ArrowUp"); // native keyboard opens on last enabled action
      await menu.waitFor({ state: "visible", timeout: 60000 });
      // Baseline and green may have different actual sizes. Discover it from the
      // actual last focused menuitem, and traverse exactly that many positions.
      await page.waitForFunction(() => {
        const e = document.activeElement;
        return e?.getAttribute("role") === "menuitem" &&
          e.getAttribute("aria-posinset") === e.getAttribute("aria-setsize") &&
          Number(e.getAttribute("aria-setsize")) >= 33;
      }, null, { timeout: 60000 });
      await frames();
      last = await focusedAX();
      setSize = last.size;
      check(Number.isInteger(setSize) && setSize >= 33 && setSize <= 35 && last.position === setSize,
        "Unexpected real action count " + JSON.stringify(last));

      // Wrap to first batch item and reach every actual action via arrows.
      // We never activate any item. CDP observes every focused actual menuitem.
      for (let n = 1; n <= setSize; n++) {
        await page.keyboard.press("ArrowDown");
        await waitPosition(n);
        const witness = await focusedAX();
        check(witness.position === n && witness.size === setSize,
          "Logical virtual action position/count changed");
        if (n <= 32) check(witness.axName === language.batch + n,
          "Existing batch action omitted/reordered " + JSON.stringify(witness));
        visited.push(witness);
      }
      check(visited.length === setSize && visited.at(-1).axName === last.axName,
        "Complete traversal did not return to the same last action");
      await page.keyboard.press("ArrowDown");
      await waitPosition(1);
      wrappedFirst = await focusedAX();
      await page.keyboard.press("ArrowUp");
      await waitPosition(setSize);
      wrappedLast = await focusedAX();
      check(wrappedFirst.axName === language.batch + "1" && wrappedLast.axName === last.axName,
        "Keyboard wrap changed");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden", timeout: 60000 });
      restored = await more.evaluate(el => el === document.activeElement);
      check(restored, "Escape failed to restore More trigger focus");
    } finally {
      await cdp.detach();
    }

    const audit = await page.evaluate(() => {
      const f = window.managerFixture, a = window.multiExportMenuAudit;
      return {
        snapshots: f.events.filter(e => e === "snapshot").length,
        otherEvents: f.events.filter(e => e !== "snapshot"),
        unchanged: JSON.stringify(f.plugin) === a.original, gets: a.gets, denied: a.denied,
        menuActivations: a.menuActivations, store: a.store,
      };
    });
    check(audit.unchanged && audit.snapshots >= 1 && audit.otherEvents.length === 0 &&
      audit.gets.includes("/__byok-api__/api/plugins") &&
      audit.denied.length === 0 && audit.menuActivations.length === 0 &&
      downloads.length === 0 && popups.length === 0,
      "Synthetic GET-only/no activation/no download boundary failed " + JSON.stringify({ audit, downloads, popups }));
    const actualExports = visited.slice(32).map(row => ({
      name: row.axName, visibleText: row.text, pos: row.position, size: row.size,
    }));
    const expected = expectedLabels(language);
    const expectedCount = types.length;
    const names = actualExports.map(x => x.name);
    const entryDeficit = expectedCount - actualExports.length;
    const unique = new Set(names).size === names.length;
    const labelsMatch = JSON.stringify(names) === JSON.stringify(expected);
    const exactPositions = actualExports.every((x, i) => x.pos === i + 33 && x.size === 35);
    const excluded = names.every(name => !name.includes("Forbidden export group") &&
      !name.includes("Empty export group") && !name.includes("不可导出组") && !name.includes("空导出组"));
    results.push({
      locale: language.locale, expectedEligibleTypes: types, expected, actualExports,
      actualActionCount: setSize, existingBatchCount: visited.slice(0, 32).length,
      entryDeficit, unique, labelsMatch, exactPositions, excluded, restored,
      first: visited[0], last, wrappedFirst, wrappedLast, visited, audit,
      passed: entryDeficit === 0 && unique && labelsMatch && exactPositions && excluded && restored,
    });
  }
  // Baseline evidence is the actual entry count deficit after the preserved
  // 32 actions, not just mismatch against new label formatting.
  return { passed: results.every(r => r.passed), results,
    entryDeficits: results.map(r => ({ locale: r.locale, count: r.entryDeficit, actualExports: r.actualExports })),
    downloads: downloads.length, popups: popups.length, menuActivations: 0, actualExportsInvoked: 0, syntheticOnly: true };
}
