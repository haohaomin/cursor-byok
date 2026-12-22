// Use intercepted, synthetic production app requests. Only open and dismiss
// the local guide; never use its content, clipboard, or an external link.
async (_unused, { origin, mode = "candidate", createPage } = {}) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (a, b, message) => assert(JSON.stringify(a) === JSON.stringify(b),
    message + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "The fixture must intercept all traffic");
  assert(mode === "candidate" || mode === "baseline", "Unknown test expectation");
  const base = "/__byok-api__/";
  const title = "在 Remote SSH 和 WSL 中使用 BYOK";
  const pages = [];
  const results = {};

  const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const focus = (element) => element.evaluate((node) => node === document.activeElement);
  function controls(page) {
    const modal = page.getByRole("dialog", { name: title, exact: true });
    return { page, modal, close: modal.getByRole("button", { name: "关闭", exact: true }),
      more: page.getByRole("button", { name: "更多", exact: true }),
      menu: page.getByRole("menu"),
      guide: page.getByRole("menuitem", { name: "SSH / WSL 指南", exact: true }),
      nav: page.getByRole("navigation", { name: "主菜单" }) };
  }
  async function pageAt(relative) {
    const page = await createPage();
    pages.push(page);
    await page.goto(new URL(relative, origin).href);
    return controls(page);
  }
  async function cursor(start = "cursor") {
    const ui = await pageAt(base + (start === "calls" ? "#/calls" : "#/harness/cursor"));
    if (start === "calls") {
      const link = ui.nav.locator('a[href="#/harness/cursor"]');
      await link.click();
      await ui.page.waitForURL((url) => url.hash === "#/harness/cursor");
    }
    await ui.more.waitFor();
    return ui;
  }
  async function opened(ui, pointer = false) {
    if (pointer) {
      await ui.more.click();
      await ui.guide.click();
    } else {
      await ui.more.focus();
      await ui.page.keyboard.press("ArrowUp");
      await ui.guide.waitFor();
      assert(await focus(ui.guide), "The actual portaled Guide action is the last keyboard option");
      await ui.page.keyboard.press("Enter");
    }
    await ui.modal.waitFor();
    await frames(ui.page);
    assert(await ui.modal.evaluate((dialog) => dialog.contains(document.activeElement)), "The actual guide receives focus");
    await ui.menu.waitFor({ state: "hidden" });
  }
  async function closed(ui, way) {
    if (way === "escape") await ui.page.keyboard.press("Escape");
    else if (way === "pointer") await ui.close.click();
    else {
      for (let step = 0; step < 10 && !await focus(ui.close); step++) await ui.page.keyboard.press("Tab");
      assert(await focus(ui.close), "Tab reached the normal Close control, not the copy action");
      await ui.page.keyboard.press("Enter");
    }
    await ui.modal.waitFor({ state: "hidden" });
    await frames(ui.page);
  }
  async function noRestrictedAction(page) {
    same(await page.evaluate(() => window.__guideFocusRestricted), [], "No native/clipboard/link action requested");
  }
  async function observeMore(ui) {
    await ui.more.evaluate((element) => {
      const probe = { opener: element, focused: 0 };
      const focus = element.focus.bind(element);
      element.focus = (...args) => { probe.focused++; return focus(...args); };
      window.__guideFocusProbe = probe;
    });
  }

  try {
    for (const way of ["escape", "keyboard", "pointer"]) {
      const ui = await cursor();
      await opened(ui, way === "pointer");
      await closed(ui, way);
      const returned = await focus(ui.more);
      same(returned, mode === "candidate", "Focus restored from real Cursor More after " + way);
      if (returned) {
        await ui.page.keyboard.press("Tab");
        same(await ui.page.evaluate(() => document.activeElement.getAttribute("aria-label")), "添加模型", "Next native Tab resumes after More");
      }
      results[way] = returned;
      await noRestrictedAction(ui.page);
      await ui.page.close();
    }

    const ordinary = await cursor();
    await ordinary.more.focus();
    await ordinary.page.keyboard.press("ArrowUp");
    await ordinary.guide.waitFor();
    await ordinary.page.keyboard.press("Escape");
    await ordinary.menu.waitFor({ state: "hidden" });
    same(await focus(ordinary.more), true, "Ordinary More menu dismissal still restores its trigger");
    await ordinary.modal.waitFor({ state: "hidden" });
    await noRestrictedAction(ordinary.page);
    await ordinary.page.close();
    results.normalMenuReturn = true;

    const direct = await pageAt(base + "tests/browser/guide-direct-focus.html");
    const launcher = direct.page.getByRole("button", { name: "Direct fixture launcher", exact: true });
    await launcher.click();
    await direct.modal.waitFor();
    await frames(direct.page);
    await closed(direct, "escape");
    same(await focus(launcher), true, "Direct Guide callers retain the default Modal restoration");
    await noRestrictedAction(direct.page);
    await direct.page.close();
    results.directReturn = true;

    const hidden = await cursor();
    await opened(hidden);
    await observeMore(hidden);
    await hidden.more.evaluate((element) => { element.style.display = "none"; });
    await closed(hidden, "escape");
    same(await hidden.page.evaluate(() => {
      const { opener, focused } = window.__guideFocusProbe;
      return [opener.isConnected, opener.getClientRects().length, focused, document.activeElement === opener];
    }), [true, 0, 0, false], "Closing does not focus a connected but hidden opener");
    await noRestrictedAction(hidden.page);
    await hidden.page.close();
    results.hiddenOpenerIgnored = true;

    const routed = await cursor("calls");
    await opened(routed);
    await observeMore(routed);
    await routed.page.goBack();
    await routed.page.waitForURL((url) => url.hash === "#/calls");
    await routed.nav.locator('a[href="#/calls"][aria-current="page"]').waitFor();
    await frames(routed.page);
    const away = await routed.page.evaluate(() => {
      const { opener, focused } = window.__guideFocusProbe;
      return { connected: opener.isConnected, boxes: opener.getClientRects().length, focused };
    });
    assert(!away.connected || away.boxes === 0, "Actual KeepAlive route removes or hides the old toolbar");
    same(away.focused, 0, "No calls into the stale opener during route change");
    if (await routed.modal.isVisible()) await closed(routed, "escape");
    const callsRefresh = routed.page.getByRole("button", { name: "刷新", exact: true });
    await callsRefresh.focus();
    same(await focus(callsRefresh), true, "A normal control on the active route keeps its own focus");
    await routed.page.goForward();
    await routed.page.waitForURL((url) => url.hash === "#/harness/cursor");
    await routed.more.waitFor();
    const replaced = await routed.more.evaluate((element) => element !== window.__guideFocusProbe.opener);
    assert(replaced, "PageActions created a different More trigger on the restored route");
    const modalRetained = await routed.modal.isVisible();
    if (modalRetained) await closed(routed, "escape");
    same(await focus(routed.more), false, "A restored route must not focus the replacement trigger for the old Guide");
    same(await routed.page.evaluate(() => window.__guideFocusProbe.focused), 0, "Component does not focus the removed opener");
    await noRestrictedAction(routed.page);
    await routed.page.close();
    results.routedKeepAlive = { away, replaced, modalRetained };

    return { passed: true, mode, ...results, actualRestrictedActions: 0 };
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
