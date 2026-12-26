// Real plugin card and Cursor PageActions menus on the kept-alive application
// routes. Browser Back is deliberately not an outside-pointer click.
async page => {
  const cases = {}, observations = [];
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const [locale, route, method] of [
    ["en-US", "/plugins", "keyboard"],
    ["zh-CN", "/plugins", "pointer"],
    ["en-US", "/harness/cursor", "keyboard"],
  ]) {
    const zh = locale === "zh-CN", label = zh ? "更多" : "More";
    await page.goto(new URL("/__byok-api__/tests/browser/plugin-manager.html?locale=" + locale + "#/calls", page.url()).href);
    await page.getByRole("navigation").waitFor();
    await page.evaluate(() => { window.managerFixture.plugin.resources[0].canRefresh = false; });
    await page.locator('nav a[href="#' + route + '"]').click();
    await page.waitForURL(url => url.hash === "#" + route);
    const trigger = page.getByRole("button", { name: label, exact: true }).first();
    await trigger.waitFor();
    if (method === "keyboard") {
      await trigger.focus();
      await page.keyboard.press("ArrowDown");
    } else {
      await trigger.click();
    }
    const menu = page.getByRole("menu");
    await menu.waitFor();
    const id = await menu.getAttribute("id");
    async function snapshot(stage) {
      await frames();
      const info = await page.evaluate(({ stage, id }) => {
        const node = document.getElementById(id), focus = document.activeElement;
        const rect = node?.getBoundingClientRect(), css = node ? getComputedStyle(node) : null;
        let hit = false;
        if (rect && rect.width > 0 && rect.height > 0 && rect.left < innerWidth && rect.top < innerHeight) {
          const x = Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
          const y = Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
          hit = node.contains(document.elementFromPoint(x, y));
        }
        return { stage, route: location.hash, present: !!node,
          visible: !!(rect && rect.width && rect.height && css.visibility !== "hidden" && css.display !== "none"),
          hit, focused: !!node?.contains(focus), position: rect ? [rect.x, rect.y] : null,
          text: node ? [...node.querySelectorAll('[role="menuitem"]')].map(item => item.textContent.trim()) : [] };
      }, { stage, id });
      return { ...info, menuRoles: await page.getByRole("menu").count() };
    }
    const opened = await snapshot("open");
    await page.goBack();
    await page.waitForURL(url => url.hash === "#/calls");
    const away = await snapshot("back");
    await page.goForward();
    await page.waitForURL(url => url.hash === "#" + route);
    await trigger.waitFor();
    const back = await snapshot("forward");
    const expanded = await trigger.getAttribute("aria-expanded");
    // Baseline may still have the old popup; close it without activating an
    // export or any other management action before exercising a fresh open.
    if (await menu.count()) await page.keyboard.press("Escape");
    if (await menu.count()) {
      // A pointer-opened baseline may not own keyboard focus after navigation.
      await trigger.click();
      await menu.waitFor({ state: "hidden" });
    }
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await menu.waitFor();
    const reopened = await menu.evaluate(el => el.contains(document.activeElement));
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const restored = await trigger.evaluate(el => el === document.activeElement);
    const events = await page.evaluate(() => window.managerFixture.events);
    const usedRealMenu = opened.present && opened.visible && opened.hit && opened.text.length > 0
      && (method !== "keyboard" || opened.focused)
      && (route !== "/plugins" || opened.text.includes(zh ? "批量导出" : "Bulk export"));
    const noPortal = state => !state.present && !state.visible && !state.hit && !state.focused && state.menuRoles === 0;
    const key = locale + " " + route;
    cases[key + ": real menu opened"] = usedRealMenu;
    cases[key + ": Back removes portal/focus/hit"] = noPortal(away);
    cases[key + ": Forward never resurrects menu"] = noPortal(back) && expanded === "false";
    cases[key + ": explicit reopen and Escape still work"] = reopened && restored;
    cases[key + ": no resource or export action"] = events.every(event => event === "snapshot");
    observations.push({ locale, route, method, opened, away, back, expanded, reopened, restored, events });
  }
  return { passed: Object.values(cases).every(Boolean), cases, observations, viewport: page.viewportSize() };
}
