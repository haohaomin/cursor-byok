// The account dialog and its confirmation are real React modal portals. The
// covered dialog must also disappear from Chromium's accessibility tree, not
// merely have its native Tab and Escape handling suppressed.
async page => {
  const cases = {}, observations = [];
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const ax = await page.context().newCDPSession(page);
  async function read() {
    const { nodes } = await ax.send("Accessibility.getFullAXTree");
    const modalRoles = nodes.filter(node => !node.ignored && ["dialog", "alertdialog"].includes(node.role?.value)
      && node.properties?.some(prop => prop.name === "modal" && prop.value?.value === true)).map(node => node.role.value);
    const { root: { nodeId } } = await ax.send("DOM.getDocument");
    async function inspect(selector) {
      const { nodeId: id } = await ax.send("DOM.querySelector", { nodeId, selector });
      if (!id) return null;
      const { nodes } = await ax.send("Accessibility.getPartialAXTree", { nodeId: id, fetchRelatives: false });
      const current = nodes[0];
      return current ? { ignored: current.ignored, focusable: Boolean(current.properties?.some(prop =>
        prop.name === "focusable" && prop.value?.value === true)) } : null;
    }
    return { modalRoles, lower: await inspect('[role="dialog"][aria-modal="true"]'),
      lowerAction: await inspect('[role="dialog"][aria-modal="true"] [role="switch"]'),
      top: await inspect('[role="alertdialog"][aria-modal="true"]') };
  }
  const focusInside = selector => page.locator(selector).evaluate(el => el.contains(document.activeElement));

  try {
    for (const locale of ["en-US", "zh-CN"]) {
      const zh = locale === "zh-CN";
      const manage = zh ? "账号管理" : "Manage accounts", remove = zh ? "删除" : "Delete", cancel = zh ? "取消" : "Cancel";
      await page.goto(new URL("/__byok-api__/tests/browser/plugin-manager.html?locale=" + locale + "#/plugins", page.url()).href);
      const opener = page.getByRole("button", { name: manage, exact: true });
      await opener.waitFor();
      await page.evaluate(() => { window.managerFixture.plugin.resources[0].canRefresh = false; });
      await opener.click();
      const parentSelector = '[role="dialog"][aria-modal="true"]';
      const topSelector = '[role="alertdialog"][aria-modal="true"]';
      const parent = page.locator(parentSelector), top = page.locator(topSelector);
      await parent.waitFor();
      await frames();
      const before = await read();
      const rowDelete = () => parent.getByText("Account b", { exact: true }).locator("..").locator("..").getByRole("button", { name: remove, exact: true });
      await rowDelete().click();
      await top.waitFor();
      await frames();
      const covered = await read();
      const coveredInert = await parent.evaluate(el => el.inert);
      // A programmatic focus challenge is not a native screen reader test.
      // It checks whether browser-level focus can escape into an AX focusable
      // background control while the confirmation is active.
      await parent.locator('[role="switch"]').first().evaluate(el => el.focus());
      const blockedFocus = await focusInside(topSelector);
      await top.getByRole("button", { name: remove, exact: true }).focus();
      await page.keyboard.press("Tab");
      const forward = await top.getByRole("button", { name: cancel, exact: true }).evaluate(el => el === document.activeElement);
      await page.keyboard.press("Shift+Tab");
      const backward = await top.getByRole("button", { name: remove, exact: true }).evaluate(el => el === document.activeElement);
      await page.keyboard.press("Escape");
      await frames();
      const restored = await parent.isVisible() && !(await parent.evaluate(el => el.inert))
        && !await top.isVisible() && await rowDelete().evaluate(el => el === document.activeElement);
      const after = await read();
      if (restored) {
        await page.keyboard.press("Escape");
        await parent.waitFor({ state: "hidden" });
        await frames();
      }
      const returned = !await parent.isVisible() && await opener.evaluate(el => el === document.activeElement);
      const deletes = await page.evaluate(() => window.managerFixture.events.filter(event => event.startsWith("delete:")));
      const accounts = await page.evaluate(() => window.managerFixture.plugin.resources[0].resources.length);
      const original = before.modalRoles.join(",") === "dialog" && before.lower?.ignored === false && before.lowerAction?.focusable;
      const isolated = covered.modalRoles.join(",") === "alertdialog" && covered.lower?.ignored === true
        && covered.lowerAction?.ignored === true && !covered.lowerAction?.focusable && covered.top?.ignored === false && coveredInert;
      const exposedAgain = after.modalRoles.join(",") === "dialog" && after.lower?.ignored === false && after.lowerAction?.focusable;
      cases[locale + ": covered AX tree excluded, top remains modal"] = Boolean(original && isolated && exposedAgain);
      cases[locale + ": no programmatic focus into covered controls"] = blockedFocus;
      cases[locale + ": Tab wrap and exact focus restoration"] = Boolean(forward && backward && restored && returned);
      cases[locale + ": no account action"] = deletes.length === 0 && accounts === 3;
      observations.push({ locale, before, covered, after, coveredInert, blockedFocus, forward, backward, restored, returned, deletes, accounts });
    }
  } finally {
    await ax.detach();
  }
  return { passed: Object.values(cases).every(Boolean), cases, observations, viewport: page.viewportSize() };
}
