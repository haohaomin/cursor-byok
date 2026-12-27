// Actual plugin-card More menu: 32 non-destructive actions + 3 legitimate
// import groups and 3 legitimate export groups. Pure GET; never activate an item.
// exportMode is an explicit frozen-tree control, never inferred for passing.
async (page, { exportMode = "legacy" } = {}) => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  check(exportMode === "legacy" || exportMode === "multi", "Specify frozen export contract: legacy or multi");
  const normalize = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback fixture only");
  const results = [], downloads = [], popups = [], fileChoosers = [];
  page.on("download", download => { downloads.push(download.suggestedFilename()); void download.cancel(); });
  page.on("popup", popup => { popups.push("unexpected popup"); void popup.close(); });
  // Never supply any file, even if an unexpected chooser event occurs.
  page.on("filechooser", () => fileChoosers.push("unexpected file chooser"));
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  });
  const locales = [
    { locale: "en-US", more: "More", import: "Bulk import", export: "Bulk export", batch: "Batch Synthetic action ",
      normalizedGroup: "Synthetic accounts" },
    { locale: "zh-CN", more: "更多", import: "批量导入", export: "批量导出", batch: "批量 合成动作 ",
      normalizedGroup: "合成账号" },
  ];
  const importTypes = ["alpha", "beta", "empty-import"];
  const exportTypes = ["alpha", "beta", "gamma"];
  const types = ["alpha", "beta", "gamma", "empty-import"];
  const groupDisplay = {
    alpha: { "en-US": "Synthetic accounts", "zh-CN": "合成账号" },
    // English whitespace differs in source, but the real normalized menu name
    // collides. Chinese is an exact duplicate.
    beta: { "en-US": "  Synthetic    accounts  ", "zh-CN": "合成账号" },
    gamma: { "en-US": "Synthetic accounts (alpha)", "zh-CN": "合成账号 (alpha)" },
    "empty-import": { "en-US": "Synthetic accounts (alpha)", "zh-CN": "合成账号 (alpha)" },
  };
  function expectedImportLabels(language) {
    return [
      language.import + ": " + language.normalizedGroup + " (alpha)",
      language.import + ": " + language.normalizedGroup + " (beta)",
      language.import + ": " + language.normalizedGroup + " (alpha) (empty-import)",
    ];
  }
  function expectedExportLabelsForMulti(language) {
    return [
      language.export + ": " + language.normalizedGroup + " (alpha)",
      language.export + ": " + language.normalizedGroup + " (beta)",
      language.export + ": " + language.normalizedGroup + " (alpha) (gamma)",
    ];
  }
  function expectedExportLabels(language) {
    return exportMode === "legacy" ? [language.export] : expectedExportLabelsForMulti(language);
  }
  function belongsTo(name, prefix) {
    return name === prefix || name.startsWith(prefix + ": ");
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
    await page.evaluate(async ({ types, groupDisplay, importTypes, exportTypes }) => {
      const fixture = window.managerFixture;
      const plugin = fixture.plugin;
      const base = structuredClone(plugin.resources[0]);
      const seedAccount = structuredClone(base.resources[0]);
      const prior = window.fetch;
      const make = (type, displayName, canExport, empty = false) => ({
        ...structuredClone(base), type, displayName,
        add: [], import: importTypes.includes(type) ? {
          displayName: { "en-US": "Synthetic import", "zh-CN": "合成导入" },
          description: null, accept: [".json"], multiple: true,
        } : null,
        actions: [], canRefresh: false, canRemove: false, canExport, selection: null,
        resources: empty ? [] : [{
          ...structuredClone(seedAccount), id: "fixture-" + type + "-resource",
          displayName: "Synthetic " + type + " resource",
          metrics: [], automations: {}, description: null,
        }],
      });
      plugin.name = "Synthetic multi-resource import and export plugin";
      plugin.resources = [
        // Empty-import is a valid import target even without accounts. It also
        // advertises export but must not become an eligible export group.
        ...types.map(type => make(type, groupDisplay[type], true, type === "empty-import")),
        make("blocked", { "en-US": "Excluded operation group", "zh-CN": "排除操作组" }, false),
      ];
      // Valid custom descriptor shape: at least one provider, and each
      // referencing its declared resource type. No actual provider or model.
      plugin.providers = types.map(type => ({
        id: type + "-provider", pluginId: plugin.id, displayName: "Synthetic " + type + " provider",
        description: null, providerType: "openai", resourceType: type,
        hasModels: false, configured: type !== "empty-import", models: [],
      }));
      plugin.resources[0].actions = Array.from({ length: 32 }, (_, i) => ({
        id: "synthetic-" + i, displayName: { "en-US": "Synthetic action " + (i + 1), "zh-CN": "合成动作 " + (i + 1) },
        description: null, target: "resource", destructive: false, automation: null,
      }));
      const audit = window.multiImportMenuAudit = {
        gets: [], denied: [], menuActivations: [], fileInputActivations: [], original: JSON.stringify(plugin),
      };
      document.addEventListener("click", event => {
        const button = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null;
        if (button) audit.menuActivations.push({ text: button.textContent?.trim(), trusted: event.isTrusted });
        if (event.target instanceof HTMLInputElement && event.target.type === "file")
          audit.fileInputActivations.push({ trusted: event.isTrusted });
      }, true);
      window.fetch = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        // Import/export paths are blocked even if GET. No file picker,
        // selection, download, native bridge, or batch-action activation.
        if (url.origin !== location.origin || method !== "GET" ||
            !url.pathname.startsWith("/__byok-api__/api/") ||
            /\/(?:import|export|actions|refresh|discover|test|open-external-url)(?:\/|$)/.test(url.pathname)) {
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
          type: r.type, canImport: r.import !== null, canExport: r.canExport, count: r.resources.length, actions: r.actions.length,
        })),
        batchCount: snapshot.pluginBatches.get(plugin.id)?.length ?? -1,
      };
    }, { types, groupDisplay, importTypes, exportTypes });
    await page.getByText("Synthetic multi-resource import and export plugin", { exact: true }).waitFor({ state: "visible", timeout: 60000 });
    check(await more.count() === 1, "Fixture should show exactly one real plugin More control");
    const before = await page.evaluate(() => window.multiImportMenuAudit.store);
    check(before?.name === "Synthetic multi-resource import and export plugin" && before.batchCount === 32 &&
      JSON.stringify(before.resources) === JSON.stringify([
        { type: "alpha", canImport: true, canExport: true, count: 1, actions: 32 },
        { type: "beta", canImport: true, canExport: true, count: 1, actions: 0 },
        { type: "gamma", canImport: false, canExport: true, count: 1, actions: 0 },
        { type: "empty-import", canImport: true, canExport: true, count: 0, actions: 0 },
        { type: "blocked", canImport: false, canExport: false, count: 1, actions: 0 },
      ]), "Actual synthetic store does not contain exact import and export capability groups " + JSON.stringify(before));
    check(JSON.stringify(before.resources.filter(r => r.canImport).map(r => r.type)) === JSON.stringify(importTypes) &&
      JSON.stringify(before.resources.filter(r => r.canExport && r.count > 0).map(r => r.type)) === JSON.stringify(exportTypes),
      "Import eligibility must include empty-import; export eligibility must exclude it");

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
          Number(e.getAttribute("aria-setsize")) >= 32;
      }, null, { timeout: 60000 });
      await frames();
      last = await focusedAX();
      setSize = last.size;
      check(Number.isInteger(setSize) && setSize >= 32 && setSize <= 38 && last.position === setSize,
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
      const f = window.managerFixture, a = window.multiImportMenuAudit;
      return {
        snapshots: f.events.filter(e => e === "snapshot").length,
        otherEvents: f.events.filter(e => e !== "snapshot"),
        unchanged: JSON.stringify(f.plugin) === a.original, gets: a.gets, denied: a.denied,
        menuActivations: a.menuActivations, fileInputActivations: a.fileInputActivations, store: a.store,
      };
    });
    check(audit.unchanged && audit.snapshots >= 1 && audit.otherEvents.length === 0 &&
      audit.gets.includes("/__byok-api__/api/plugins") &&
      audit.denied.length === 0 && audit.menuActivations.length === 0 && audit.fileInputActivations.length === 0 &&
      downloads.length === 0 && popups.length === 0 && fileChoosers.length === 0,
      "Synthetic GET-only/no activation/no download/no chooser boundary failed " + JSON.stringify({ audit, downloads, popups, fileChoosers }));
    // Classify actual suffix by localized operation prefix, not by candidate
    // expected group-label strings. Preserve the full actual traversal even
    // on the deficient baseline. Explicit exportMode determines pass criteria.
    const operations = visited.slice(32).map(row => ({
      name: row.axName, visibleText: row.text, pos: row.position, size: row.size,
    }));
    const actualImports = operations.filter(row => belongsTo(row.name, language.import));
    const actualExports = operations.filter(row => belongsTo(row.name, language.export));
    const unknownOperations = operations.filter(row =>
      !belongsTo(row.name, language.import) && !belongsTo(row.name, language.export));
    const expectedImports = expectedImportLabels(language);
    const expectedExports = expectedExportLabels(language);
    const importNames = actualImports.map(row => row.name);
    const exportNames = actualExports.map(row => row.name);
    const importDeficit = importTypes.length - actualImports.length;
    const expectedTotal = 32 + expectedImports.length + expectedExports.length;
    const importLabelsMatch = JSON.stringify(importNames) === JSON.stringify(expectedImports);
    const exportLabelsMatch = JSON.stringify(exportNames) === JSON.stringify(expectedExports);
    const importPositions = actualImports.every((row, i) => row.pos === 33 + i && row.size === expectedTotal);
    const exportPositions = actualExports.every((row, i) => row.pos === 33 + expectedImports.length + i && row.size === expectedTotal);
    const operationOrder = JSON.stringify(operations.map(row => row.name)) === JSON.stringify([...expectedImports, ...expectedExports]);
    const unique = new Set(operations.map(row => row.name)).size === operations.length;
    const excluded = operations.every(row => !row.name.includes("Excluded operation group") && !row.name.includes("排除操作组"));
    const observedExportContract =
      actualExports.length === 1 && exportNames[0] === language.export ? "legacy" :
      JSON.stringify(exportNames) === JSON.stringify(expectedExportLabelsForMulti(language)) ? "multi" : "other";
    const exportContractMatched = observedExportContract === exportMode;
    // Only count a genuine missing-import baseline when exactly the old
    // single import entry and expected export behavior are witnessed.
    const oldBaselineDeficit = importDeficit === 2 && actualImports.length === 1 &&
      importNames[0] === language.import && exportContractMatched &&
      unknownOperations.length === 0 && setSize === 32 + 1 + expectedExports.length &&
      JSON.stringify(operations.map(row => row.name)) === JSON.stringify([language.import, ...expectedExports]);
    results.push({
      locale: language.locale, expectedExportContract: exportMode, observedExportContract,
      expectedImportTypes: importTypes, exportTypes, expectedImports, expectedExports,
      actualImports, actualExports, unknownOperations, actualActionCount: setSize, expectedTotal,
      existingBatchCount: visited.slice(0, 32).length, importDeficit, oldBaselineDeficit,
      importLabelsMatch, exportLabelsMatch, importPositions, exportPositions,
      operationOrder, unique, excluded, restored,
      first: visited[0], last, wrappedFirst, wrappedLast, visited, audit,
      passed: importDeficit === 0 && actualExports.length === expectedExports.length &&
        setSize === expectedTotal && unknownOperations.length === 0 && unique &&
        importLabelsMatch && exportLabelsMatch && importPositions && exportPositions &&
        operationOrder && excluded && restored && exportContractMatched,
    });
  }
  return { passed: results.every(r => r.passed), expectedExportContract: exportMode, results,
    entryDeficits: results.map(r => ({
      locale: r.locale, count: r.importDeficit, actualImports: r.actualImports,
      oldBaselineDeficit: r.oldBaselineDeficit, observedExportContract: r.observedExportContract,
    })),
    downloads: downloads.length, popups: popups.length, fileChoosers: fileChoosers.length,
    menuActivations: 0, actualImportsInvoked: 0, actualExportsInvoked: 0, syntheticOnly: true };
}
