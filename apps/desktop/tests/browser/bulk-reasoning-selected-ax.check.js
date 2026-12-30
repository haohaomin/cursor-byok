// Actual bulk channel reasoning Select, computed Chromium AX and real keys.
// The fixture is strictly GET-only: never press the bulk apply/submit button.
async page => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const normalize = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const count = (value, needle) => needle ? normalize(value).split(needle).length - 1 : 0;
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const samples = [], keyboard = [], controls = [];
  const protocols = [
    { type: "openai", name: "Synthetic bulk AX OpenAI", chosen: "不传入", next: "low",
      choices: ["不设置", "不传入", "low", "medium", "high", "xhigh", "max"] },
    { type: "anthropic", name: "Synthetic bulk AX Anthropic", chosen: "low", next: "medium",
      choices: ["不设置", "low", "medium", "high", "xhigh", "max"] },
  ];
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Synthetic loopback fixture only");
  const entry = new URL("/__byok-api__/tests/browser/channels.html?locale=zh-CN#/harness/cursor", origin);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(entry.href, { timeout: 60000 });
  await page.locator('html[lang="zh-CN"]').waitFor({ state: "attached", timeout: 60000 });
  await page.getByText("Standalone", { exact: true }).waitFor({ timeout: 60000 });
  await page.evaluate(async protocols => {
    const fixture = window.channelFixture;
    const prior = window.fetch;
    const seed = structuredClone(fixture.models[0]);
    fixture.models = [{ ...seed, base_url: "https://synthetic-unused.invalid", api_key: "synthetic-unused-key" }];
    fixture.catalog = { channels: [], selection: { mode: "all" } };
    for (const [i, p] of protocols.entries()) {
      const hashes = ["fixture-ax-" + p.type + "-a", "fixture-ax-" + p.type + "-b"];
      const connection = {
        type: p.type, base_url: "https://bulk-ax-" + p.type + ".invalid", api_key: "synthetic-" + p.type + "-key",
        use_full_url: false, openai_endpoint: p.type === "openai" ? "/v1/responses" : "",
        custom_headers_enabled: false, custom_headers: {},
      };
      fixture.catalog.channels.push({
        id: "fixture-ax-" + p.type, name: p.name, sort_order: i,
        model_hashes: hashes, created_at_ms: 1, updated_at_ms: 1, ...connection,
      });
      for (const hash of hashes) {
        fixture.models.push({
          ...structuredClone(seed), ...connection, model_hash: hash, model_id: hash, display_name: hash,
          group_name: p.name, sort_order: fixture.models.length,
          reasoning_effort: p.type === "openai" ? "medium" : null,
          anthropic_thinking_effort: p.type === "anthropic" ? "medium" : null,
        });
      }
    }
    const audit = window.bulkReasoningAXAudit = {
      denied: [], gets: [], originalModels: JSON.stringify(fixture.models),
      originalCatalog: JSON.stringify(fixture.catalog),
    };
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      // No POST/PUT/DELETE, nonlocal fetch, actual test/discovery/other nonmanagement operation.
      if (url.origin !== location.origin || method !== "GET" ||
          !url.pathname.startsWith("/__byok-api__/api/") ||
          /\/(?:test|discover|reasoning)(?:\/|$)/.test(url.pathname)) {
        audit.denied.push({ origin: url.origin, path: url.pathname, method });
        return Promise.resolve(Response.json({ message: "Blocked non-GET synthetic operation" }, { status: 403 }));
      }
      audit.gets.push(url.pathname);
      return prior(input, init);
    };
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refresh();
    const snapshot = appStore.getSnapshot();
    audit.snapshot = {
      busy: snapshot.busy, cursorBusy: snapshot.cursorBusy,
      channels: snapshot.modelChannels.channels.map(c => ({ id: c.id, name: c.name, type: c.type, members: c.model_hashes })),
      hashes: snapshot.models.map(m => m.model_hash),
    };
  }, protocols);

  const cdp = await page.context().newCDPSession(page);
  const dialog = page.getByRole("dialog", { name: "批量设置推理强度", exact: true });
  const trigger = dialog.getByRole("button", { name: "推理强度", exact: true });
  const list = page.getByRole("listbox");
  const option = label => list.getByRole("option", { name: label, exact: true });
  const active = () => trigger.evaluate(el => el === document.activeElement);
  const feedback = () => trigger.evaluate(el => {
    const n = el.nextElementSibling;
    return { text: n?.textContent ?? "", live: n?.getAttribute("aria-live") ?? null,
      atomic: n?.getAttribute("aria-atomic") ?? null };
  });

  async function axForExpression(expression) {
    const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
    check(!!result.objectId, "Missing actual DOM node for computed AX");
    const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree",
      { backendNodeId: node.backendNodeId, fetchRelatives: false });
    const self = nodes.find(n => n.backendDOMNodeId === node.backendNodeId);
    check(self && !self.ignored, "Actual control absent from Chromium AX");
    return self;
  }
  async function triggerAX(protocol, stage, expected, expanded, previous = null) {
    await frames();
    check(await trigger.count() === 1 && await trigger.isEnabled() &&
      normalize(await trigger.innerText()) === expected &&
      await trigger.getAttribute("aria-expanded") === String(expanded) && await active(),
      "Actual trigger control/focus mismatch " + protocol + " " + stage);
    const expression = 'document.querySelector(\'[role="dialog"] button[aria-label="推理强度"]\')';
    const self = await axForExpression(expression);
    const name = normalize(self.name?.value), description = normalize(self.description?.value), value = normalize(self.value?.value);
    const represented = [name, description, value].reduce((n, text) => n + count(text, expected), 0);
    const previousRepresented = previous === null ? 0 :
      [name, description, value].reduce((n, text) => n + count(text, previous), 0);
    const refs = await trigger.evaluate(el => {
      return (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map(id => {
        const targets = Array.from(document.querySelectorAll("[id]")).filter(n => n.id === id);
        return { id, count: targets.length, text: targets[0]?.textContent.trim() ?? null };
      });
    });
    const witness = {
      protocol, stage, expanded, expected, previous, name, description, value,
      represented, previousRepresented, refs, role: self.role?.value,
      properties: (self.properties ?? []).filter(p => ["expanded", "focusable", "focused", "hasPopup", "disabled"].includes(p.name)),
    };
    check(witness.role === "button" && name === "推理强度", "Unexpected trigger role/name contract " + JSON.stringify(witness));
    // The proposed existing opt-in puts the committed value in a DOM reference,
    // but the essential criterion is real AX representation, not its formatting.
    // Check non-dangling, nonduplicated actual references whenever present.
    check(refs.length === new Set(refs.map(ref => ref.id)).size && refs.every(ref => ref.count === 1),
      "Broken or duplicated accessibility description reference " + JSON.stringify(witness));
    samples.push(witness);
    return witness;
  }
  async function optionAX(label, selected) {
    const loc = option(label);
    check(await loc.count() === 1 && await loc.isVisible() &&
      await loc.getAttribute("aria-selected") === String(selected),
      "Actual option selected state mismatch: " + label);
    const expression = 'Array.from(document.querySelectorAll(\'[role="listbox"] [role="option"]\'))' +
      '.find(el => el.textContent.trim() === ' + JSON.stringify(label) + ')';
    const self = await axForExpression(expression);
    const property = (self.properties ?? []).find(p => p.name === "selected");
    const witness = { label, name: normalize(self.name?.value), role: self.role?.value,
      selected: property?.value?.value };
    check(witness.role === "option" && witness.name === label && witness.selected === selected,
      "Computed AX option selected mismatch " + JSON.stringify(witness));
    return witness;
  }
  async function pending(p, stage, current, target, record = true) {
    // Actual keyboard opens a menu and moves active highlight without committing.
    await page.keyboard.press("ArrowDown");
    await list.waitFor({ state: "visible", timeout: 60000 });
    await option(target).waitFor({ state: "visible", timeout: 60000 });
    const visibleChoices = (await list.getByRole("option").allTextContents()).map(normalize);
    // With seven or six short choices and this wide viewport, no virtualization omission is expected.
    check(JSON.stringify(visibleChoices) === JSON.stringify(p.choices), "Protocol menu changed " + p.type);
    const live = await feedback();
    const expectedFeedback = target + " (" + (p.choices.indexOf(target) + 1) + "/" + p.choices.length + ")";
    check(normalize(await trigger.innerText()) === current && await active() &&
      await option(target).getAttribute("data-active") === "true" &&
      live.text === expectedFeedback && live.live === "polite" && live.atomic === "true",
      "Pending keyboard highlight/announcement changed " + JSON.stringify({ protocol: p.type, stage, live, expectedFeedback }));
    if (record) {
      const opened = await triggerAX(p.type, stage, current, true);
      const oldOption = await optionAX(current, true);
      const nextOption = await optionAX(target, false);
      keyboard.push({ protocol: p.type, stage, openedRepresented: opened.represented, oldOption, nextOption, live });
    }
  }
  async function escape(p, stage, current, previous = null) {
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "hidden", timeout: 60000 });
    await frames();
    check(await dialog.isVisible() && await active() && (await feedback()).text === "",
      "Escape did not retain the bulk dialog/trigger and clear pending feedback");
    await triggerAX(p.type, stage, current, false, previous);
  }

  try {
    await cdp.send("DOM.enable");
    await cdp.send("Accessibility.enable");
    for (const p of protocols) {
      const header = page.getByRole("button", { name: p.name + " · 2", exact: true }).locator("../..");
      const opener = header.getByRole("button", { name: "推理强度", exact: true });
      await opener.waitFor({ state: "visible", timeout: 60000 });
      await opener.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "visible", timeout: 60000 });
      await trigger.waitFor({ state: "visible", timeout: 60000 });
      await trigger.focus();
      const submit = dialog.getByRole("button", { name: "应用到全部成员", exact: true });
      check(await submit.isEnabled(), "Fixture has no unsubmitted reasoning action");
      // Default is the bulk draft operation, even though members are medium.
      await triggerAX(p.type, "initial", "不设置", false);
      await pending(p, "initial-pending", "不设置", p.chosen);
      await escape(p, "escaped-initial", "不设置");

      // Reopen, confirm the pending choice by Enter. This changes LOCAL draft only.
      await pending(p, "commit-pending", "不设置", p.chosen, false);
      await page.keyboard.press("Enter");
      await list.waitFor({ state: "hidden", timeout: 60000 });
      check(await dialog.isVisible() && (await feedback()).text === "", "Local choice confirmation left a stale popup/feedback");
      await triggerAX(p.type, "committed", p.chosen, false, "不设置");

      // Pending next choice must not replace the represented committed value.
      await pending(p, "after-commit-pending", p.chosen, p.next);
      await escape(p, "escaped-committed", p.chosen, "不设置");

      // Cancel the entire unsent draft. Never click Apply/submit.
      const cancel = dialog.getByRole("button", { name: "取消", exact: true });
      await cancel.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden", timeout: 60000 });
      await frames();
      const audit = await page.evaluate(() => {
        const f = window.channelFixture, a = window.bulkReasoningAXAudit;
        return {
          modelsUnchanged: JSON.stringify(f.models) === a.originalModels,
          catalogUnchanged: JSON.stringify(f.catalog) === a.originalCatalog,
          events: [...f.events], denied: [...a.denied],
          reads: a.gets.length, modelReads: a.gets.filter(p => p === "/__byok-api__/api/models").length,
          channelReads: a.gets.filter(p => p === "/__byok-api__/api/channels").length,
          snapshot: a.snapshot,
        };
      });
      check(audit.modelsUnchanged && audit.catalogUnchanged && audit.events.length === 0 &&
        audit.denied.length === 0 && audit.modelReads >= 1 && audit.channelReads >= 1 &&
        audit.snapshot.busy === false && audit.snapshot.cursorBusy === false &&
        JSON.stringify(audit.snapshot.channels) === JSON.stringify(protocols.map(p => ({
          id: "fixture-ax-" + p.type, name: p.name, type: p.type,
          members: ["fixture-ax-" + p.type + "-a", "fixture-ax-" + p.type + "-b"],
        }))) && JSON.stringify(audit.snapshot.hashes) === JSON.stringify([
          "standalone", ...protocols.flatMap(p => ["fixture-ax-" + p.type + "-a", "fixture-ax-" + p.type + "-b"]),
        ]),
        "Unexpected transport / fixture membership / write " + JSON.stringify(audit));
      controls.push({ protocol: p.type, cancelled: true, audit });
    }
  } finally {
    await cdp.detach();
  }

  const closed = samples.filter(s => !s.expanded);
  const open = samples.filter(s => s.expanded);
  const missing = closed.filter(s => s.represented === 0);
  const duplicate = closed.filter(s => s.represented > 1);
  const stale = closed.filter(s => s.previousRepresented !== 0);
  const conflictingOpen = open.filter(s => s.represented !== 0);
  check(closed.length === 8 && open.length === 4 && keyboard.length === 4 && controls.length === 2,
    "Incomplete actual AX and keyboard evidence");
  // A meaningful baseline RED is specifically missing actual AX representation
  // of the chosen current value, not merely disagreement with expected formatting.
  const passed = !missing.length && !duplicate.length && !stale.length && !conflictingOpen.length;
  return { passed, closed: closed.length, open: open.length,
    missing: missing.map(s => ({ protocol: s.protocol, stage: s.stage, expected: s.expected,
      actualName: s.name, actualDescription: s.description, actualValue: s.value, represented: s.represented })),
    duplicate, stale, conflictingOpen, samples, keyboard, controls, actualSubmissions: 0, syntheticOnly: true };
}
