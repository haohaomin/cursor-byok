// Keep the same real navigation DOM in both standard production builds.
// The caller supplies a fully intercepted local origin and a fresh Web page.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const same = (a, b, reason) => check(JSON.stringify(a) === JSON.stringify(b),
    reason + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use only the fully intercepted browser fixture");
  check(["baseline", "candidate"].includes(mode), "Unknown test expectation");
  const routes = ["/", "/calls", "/harness/cursor", "/model-groups", "/plugins", "/mcp", "/settings", "@tutorial"];
  const reverse = [...routes].reverse();
  const pages = [], results = {};
  const openPage = createPage ?? (() => page.context().newPage());

  async function render(width, height, route = "/calls") {
    const tab = await openPage();
    pages.push(tab);
    await tab.setViewportSize({ width, height });
    await tab.addInitScript(() => localStorage.setItem("cursor-byok.locale", "zh-CN"));
    const url = new URL("/__byok-api__/", origin);
    url.hash = route;
    await tab.goto(url.href);
    const nav = tab.getByRole("navigation", { name: "主菜单" });
    const refresh = tab.getByRole("button", { name: "刷新", exact: true, disabled: false });
    await nav.waitFor();
    if (route !== "/") await refresh.waitFor();
    // Add a fixture-only focus boundary immediately before navigation. It
    // neither changes the navigation DOM nor changes any navigator behavior.
    await nav.evaluate((element) => {
      const probe = { keyEvents: [], blockedActions: [] };
      window.__shortNavFixture = probe;
      const before = document.createElement("button");
      before.type = "button";
      before.dataset.shortNavBefore = "true";
      before.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
      before.textContent = "Fixture focus boundary";
      element.parentElement.before(before);
      document.addEventListener("keydown", (event) => {
        if (event.key === "Tab") probe.keyEvents.push({ trusted: event.isTrusted, reverse: event.shiftKey });
      }, true);
      document.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (button && (element.contains(button) || button.getAttribute("aria-label") === "刷新")) {
          probe.blockedActions.push(button.getAttribute("aria-label"));
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      }, true);
    });
    return { tab, nav, refresh };
  }

  async function geometry({ nav }) {
    return nav.evaluate((element) => {
      const scroller = [...element.querySelectorAll("div")].find((node) =>
        getComputedStyle(node).overflowY === "auto" && node.clientHeight > 0);
      if (!scroller) throw Error("Main navigation scroll viewport missing");
      return { top: scroller.scrollTop, height: scroller.clientHeight, content: scroller.scrollHeight };
    });
  }

  async function focusState({ nav }) {
    return nav.evaluate((container) => {
      const active = document.activeElement;
      if (active?.matches("[data-short-nav-before]")) return { id: "@before" };
      if (active?.getAttribute("aria-label") === "刷新") return { id: "@refresh" };
      if (!container.contains(active)) return { id: "@outside" };
      return {
        id: active instanceof HTMLAnchorElement ? new URL(active.href).hash.slice(1)
          : active instanceof HTMLButtonElement ? "@tutorial" : "@unexpected-stop",
        focusVisible: active.matches(":focus-visible"),
      };
    });
  }

  async function nextFrame(tab) {
    await tab.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }

  async function sequence(ui, backwards) {
    const { tab, refresh } = ui;
    if (backwards) await refresh.focus();
    else await tab.locator("[data-short-nav-before]").focus();
    const prior = await tab.evaluate(() => window.__shortNavFixture.keyEvents.length);
    const items = [];
    let end;
    for (let i = 0; i < routes.length + 2; i++) {
      await tab.keyboard.press(backwards ? "Shift+Tab" : "Tab");
      await nextFrame(tab);
      const focus = await focusState(ui);
      if (["@outside", "@before", "@refresh"].includes(focus.id)) {
        end = focus.id;
        break;
      }
      check(focus.focusVisible, "Tab focus must be visible for " + focus.id);
      items.push(focus.id);
    }
    const keys = await tab.evaluate((index) => window.__shortNavFixture.keyEvents.slice(index), prior);
    check(keys.length > 0 && keys.every((entry) => entry.trusted && entry.reverse === backwards), "Expected trusted Chromium Tab events");
    same(end, backwards ? "@before" : "@refresh", "Navigation did not lead to the adjacent focus boundary");
    return items;
  }

  async function wheel(ui) {
    const start = await geometry(ui);
    check(start.content > start.height + 80 && start.top === 0, "The small navigation must actually need scrolling");
    const box = await ui.nav.boundingBox();
    check(box && box.height > 0, "Visible Web navigation required");
    await ui.tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await ui.tab.mouse.wheel(0, 1400);
    await nextFrame(ui.tab);
    const bottom = await geometry(ui);
    check(bottom.top > 80 && Math.abs(bottom.top + bottom.height - bottom.content) <= 2, "Real pointer wheel reached the bottom");
    return { start, bottom };
  }

  async function closeChecked(ui) {
    same(await ui.tab.evaluate(() => window.__shortNavFixture.blockedActions), [], "Never activate Refresh or Tutorial");
    same(await ui.tab.getByRole("alertdialog").count(), 0, "No tutorial confirmation was opened");
    await ui.tab.close();
  }

  try {
    const short = await render(620, 180);
    const shortTop = await geometry(short);
    check(shortTop.top === 0 && shortTop.content > shortTop.height + 80, "Initial 620x180 viewport genuinely clipped its menu");
    same(await short.nav.locator('a[href="#/calls"]').getAttribute("aria-current"), "page", "Current route initially highlighted");
    results.shortTopReverse = await sequence(short, true);
    if (mode === "baseline") {
      check(!results.shortTopReverse.includes("@tutorial") && !results.shortTopReverse.includes("/settings"),
        "Expected old clipped navigation to skip Tutorial and System Settings");
      check(results.shortTopReverse.includes("/mcp"), "Old navigation still visited an available target");
    } else same(results.shortTopReverse, reverse, "620x180 reverse order from the top");
    await closeChecked(short);

    const bottom = await render(620, 180);
    results.scroll = await wheel(bottom);
    results.shortBottomForward = await sequence(bottom, false);
    if (mode === "baseline") {
      check(!results.shortBottomForward.includes("/") && !results.shortBottomForward.includes("/calls"),
        "Expected old scrolled navigation to skip the first two links");
    } else same(results.shortBottomForward, routes, "620x180 forward order from the bottom");
    await closeChecked(bottom);

    const medium = await render(820, 218);
    results.shortWiderReverse = await sequence(medium, true);
    if (mode === "baseline") check(!results.shortWiderReverse.includes("@tutorial"), "Wider old short viewport also skipped Tutorial");
    else same(results.shortWiderReverse, reverse, "820x218 reverse order");
    await closeChecked(medium);

    const tall = await render(820, 558);
    same(await sequence(tall, false), routes, "Desktop-sized Web control forward");
    same(await sequence(tall, true), reverse, "Desktop-sized Web control reverse");
    results.desktopSizedWebBothWays = true;
    const clicks = tall.nav.locator('a[href="#/calls"]');
    await clicks.focus();
    await tall.tab.evaluate(() => { window.__shortNavFixture.selectedLink = document.activeElement; });
    await tall.tab.setViewportSize({ width: 620, height: 180 });
    await nextFrame(tall.tab);
    same(await tall.tab.evaluate(() => document.activeElement === window.__shortNavFixture.selectedLink),
      true, "Shrinking the same document preserves the current early-link focus");
    check((await geometry(tall)).height < 150, "Resize reached real short viewport");
    const resized = await sequence(tall, true);
    if (mode === "candidate") same(resized, reverse, "Live-resized short viewport reverse order");
    results.sameDocumentShrunkReverse = resized;
    await tall.tab.setViewportSize({ width: 820, height: 558 });
    await nextFrame(tall.tab);
    same(await sequence(tall, false), routes, "Same document restored forward");
    same(await sequence(tall, true), reverse, "Same document restored reverse");
    results.sameDocumentRestoredBothWays = true;

    const mouse = await render(620, 180);
    const current = mouse.nav.locator('a[href="#/calls"]');
    await mouse.nav.locator('a[href="#/"]').focus();
    await mouse.tab.keyboard.press("Enter");
    await mouse.tab.waitForURL((url) => url.origin === origin && url.hash === "#/");
    await mouse.nav.locator('a[href="#/"][aria-current="page"]').waitFor();
    same((await focusState(mouse)).id, "/", "Keyboard activation keeps focus on the real link");
    await current.click();
    await mouse.tab.waitForURL((url) => url.origin === origin && url.hash === "#/calls");
    await mouse.nav.locator('a[href="#/calls"][aria-current="page"]').waitFor();
    same(await mouse.nav.locator('[aria-current="page"]').count(), 1, "Exactly one new current navigation link after pointer activation");
    results.realKeyboardAndPointerRouting = true;

    await closeChecked(tall);
    await closeChecked(mouse);
    results.activatedRefreshOrTutorial = 0;
    return { passed: true, mode, ...results };
  } finally {
    await Promise.all(pages.filter((tab) => !tab.isClosed()).map((tab) => tab.close()));
  }
}
