// Real plugin card menu, with a synthetic plugin descriptor exposing many
// legitimate non-destructive resource actions. No action is executed.
async page => {
  const results = [];
  for (const viewport of [
    { width: 820, height: 558 },
    { width: 1440, height: 900 },
    { width: 600, height: 500 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(new URL("/__byok-api__/tests/browser/plugin-manager.html?locale=en-US#/plugins", page.url()).href);
    const trigger = page.getByRole("button", { name: "More", exact: true });
    const menu = page.getByRole("menu");
    await trigger.waitFor();
    await page.evaluate(async () => {
      const fixture = window.managerFixture;
      const resource = fixture.plugin.resources[0];
      resource.canRefresh = false;
      resource.actions = Array.from({ length: 32 }, (_, i) => ({
        id: "synthetic-" + i,
        displayName: { "en-US": "Synthetic action " + (i + 1), "zh-CN": "合成动作 " + (i + 1) },
        description: null, target: "resource", destructive: false, automation: null,
      }));
      const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refreshPlugins();
    });
    const frames = () => page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    });
    const measure = which => menu.evaluate((element, target) => {
      const buttons = [...element.querySelectorAll('[role="menuitem"]')];
      const action = target === "last" ? buttons.at(-1) : document.activeElement;
      const r = element.getBoundingClientRect(), a = action.getBoundingClientRect();
      const top = r.top + element.clientTop, bottom = top + element.clientHeight;
      const hit = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
      return {
        top: r.top, bottom: r.bottom, fits: r.top >= 0 && r.bottom <= innerHeight + 1,
        scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
        paddingTop: Number.parseFloat(getComputedStyle(element).paddingTop),
        count: buttons.length, active: action.textContent,
        actionVisible: a.top >= Math.max(top, 0) - 1 && a.bottom <= Math.min(bottom, innerHeight) + 1,
        hit: action === hit || action.contains(hit),
      };
    }, which);

    await trigger.focus();
    await page.keyboard.press("ArrowUp"); // Open at last enabled action.
    await menu.waitFor();
    await frames();
    const last = await measure("active");
    await page.keyboard.press("ArrowDown"); // Wrap from last to first.
    await frames();
    const first = await measure("active");
    await page.keyboard.press("ArrowUp");
    await frames();
    const wrapped = await measure("active");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const returnFocus = await trigger.evaluate(element => element === document.activeElement);

    // A pointer user can scroll the same real menu to the last action.
    // Deliberately do not click the export or any resource action.
    await trigger.click();
    await menu.waitFor();
    await frames();
    const bounds = await menu.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(150);
    const scrolled = await measure("last");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const events = await page.evaluate(() => window.managerFixture.events.slice());
    const safe = events.every(event => event === "snapshot");
    const keyboard = last.active === "Bulk export" && last.scrollTop > 0 &&
      first.active === "Batch Synthetic action 1" && first.scrollTop <= first.paddingTop + 1 &&
      wrapped.active === "Bulk export" && wrapped.scrollTop > 0 &&
      [last, first, wrapped].every(r => r.fits && r.actionVisible && r.hit && r.count === 33 && r.scrollHeight > r.clientHeight);
    const pointer = scrolled.fits && scrolled.actionVisible && scrolled.hit && scrolled.scrollTop > 0 && scrolled.count === 33;
    results.push({ viewport, keyboard, pointer, returnFocus, safe, last, first, wrapped, scrolled, events });
  }
  return {
    passed: results.every(r => r.keyboard && r.pointer && r.returnFocus && r.safe),
    results, boundary: "actual React plugin menu, synthetic descriptor with 32 actions, no account/provider/export operation",
  };
}
