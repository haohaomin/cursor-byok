async page => {
  const active = () => page.evaluate(() => {
    const el = document.activeElement;
    return { name: el?.getAttribute("aria-label") ?? el?.textContent?.trim() ?? null,
      menuItem: el?.getAttribute("role") === "menuitem" };
  });
  const menu = page.getByRole("menu");
  const opened = () => menu.isVisible();
  const key = name => page.keyboard.press(name);
  const cases = {};
  const details = {};

  await page.goto(new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor", page.url()).href);
  const toolbar = page.getByRole("button", { name: "更多", exact: true });
  await toolbar.focus();
  await key("Enter");
  const first = menu.locator('button[role="menuitem"]:not(:disabled)').first();
  await first.waitFor();
  const toolbarFirst = (await first.textContent()).trim();
  const afterEnter = await active();
  await key("Escape");
  await menu.waitFor({ state: "hidden" });
  const afterEscape = await active();
  await key("Space");
  await first.waitFor();
  const afterSpace = await active();
  await key("Tab");
  const afterTab = await active();
  const stillOpen = await opened();
  cases["real toolbar Enter and Space focus the first enabled action"] =
    afterEnter.menuItem && afterEnter.name === toolbarFirst && afterSpace.menuItem && afterSpace.name === toolbarFirst;
  cases["real toolbar Tab reaches Add Model and dismisses the menu"] =
    afterTab.name === "添加模型" && !stillOpen && afterEscape.name === "更多";
  details.toolbar = { afterEnter, afterSpace, afterTab, stillOpen };

  await page.goto(new URL("/__byok-api__/tests/browser/action-menu-keyboard.html", page.url()).href);
  const trigger = page.getByRole("button", { name: "Mock menu", exact: true });
  const output = page.getByLabel("Mock selections");
  const events = () => output.textContent();
  await trigger.focus();
  await key("Enter");
  await menu.waitFor();
  const arrowVisits = [(await active()).name];
  for (const direction of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
    await key(direction);
    arrowVisits.push((await active()).name);
  }
  cases["arrows cycle among enabled actions, skipping text and disabled buttons"] =
    arrowVisits.join(",") === "First action,Second action,First action,Second action,First action"
      && await menu.getByRole("menuitem", { name: "Unavailable action" }).isDisabled()
      && await menu.getByText("Mock group").isVisible() && await events() === "";
  details.arrowVisits = arrowVisits;

  // Escape closes from an actual item, even on the baseline.
  await menu.getByRole("menuitem", { name: "Second action" }).focus();
  await key("Escape");
  cases["Escape from the portaled item restores the trigger"] =
    !await opened() && (await active()).name === "Mock menu" && await events() === "";

  await key("ArrowUp");
  const arrowEdge = await active();
  cases["ArrowUp on the trigger can open on the last enabled action"] =
    await opened() && arrowEdge.menuItem && arrowEdge.name === "Second action";
  if (await opened()) await key("Escape");

  const tabResults = [];
  for (const [direction, expected] of [["Tab", "After mock menu"], ["Shift+Tab", "Before mock menu"]]) {
    await trigger.focus();
    await key("Space");
    await menu.waitFor();
    await key(direction);
    tabResults.push({ direction, expected, focus: (await active()).name, open: await opened() });
    if (await opened()) {
      await trigger.focus();
      await key("Escape");
    }
  }
  cases["portal Tab and Shift+Tab follow document order without firing an action"] =
    tabResults.every(({ focus, expected, open }) => focus === expected && !open) && await events() === "";
  details.tabResults = tabResults;

  await trigger.click();
  const focusAfterClick = (await active()).name;
  await menu.getByRole("menuitem", { name: "Unavailable action" }).click({ force: true });
  const disabledActionKeptMenu = await opened() && await events() === "";
  await page.getByRole("button", { name: "After mock menu" }).click();
  const dismissedByPointer = !await opened();
  await trigger.click();
  await menu.getByRole("menuitem", { name: "Second action" }).click();
  cases["mouse toggling, outside dismissal, disabled and enabled clicks keep their behavior"] =
    focusAfterClick === "Mock menu" && disabledActionKeptMenu && dismissedByPointer
      && !await opened() && await events() === "second";
  details.pointer = { focusAfterClick, disabledActionKeptMenu, dismissedByPointer, events: await events() };

  await trigger.focus();
  await key("Enter");
  await menu.waitFor();
  await key("Space");
  cases["keyboard activates the focused dummy item exactly once"] =
    !await opened() && await events() === "second,first";
  const afterAction = await active();
  await key("Tab");
  cases["activating an item returns focus and continues Tab after the trigger"] =
    afterAction.name === "Mock menu" && (await active()).name === "After mock menu";
  details.afterAction = afterAction;

  const allDisabled = page.getByRole("button", { name: "All unavailable", exact: true });
  await allDisabled.focus();
  await key("Enter");
  await menu.waitFor();
  await key("ArrowDown");
  await key("ArrowUp");
  const allDisabledOnTrigger = (await active()).name === "All unavailable";
  await key("Tab");
  const afterUnavailable = await active();
  cases["all-disabled and disabled-trigger menus remain inert and leave normally"] =
    allDisabledOnTrigger && afterUnavailable.name === "After unavailable menu" && !await opened()
      && await page.getByRole("button", { name: "Disabled trigger" }).isDisabled()
      && !(await events()).includes("disabled") && !(await events()).includes("unexpected");
  details.allDisabled = { allDisabledOnTrigger, afterUnavailable, open: await opened(), events: await events() };

  // The plugin batch dialog uses Modal's default focus restoration.
  // Open and dismiss it; never invoke the batch operation itself.
  const pluginResults = [];
  for (const locale of ["zh-CN", "en-US"]) {
    await page.goto(new URL("/__byok-api__/tests/browser/plugin-automation.html?locale=" + locale + "#/plugins", page.url()).href);
    const more = page.getByRole("button", { name: locale === "zh-CN" ? "更多" : "More", exact: true });
    const label = locale === "zh-CN" ? "批量 每日签到" : "Batch Daily check-in";
    const item = menu.getByRole("menuitem", { name: label, exact: true });
    const dialog = page.getByRole("dialog", { name: label, exact: true });
    for (const pointer of [false, true]) {
      if (pointer) {
        await more.click();
        await item.click();
      } else {
        await more.focus();
        await key("ArrowDown");
        await item.waitFor();
        if (!await item.evaluate(element => element === document.activeElement))
          throw new Error("The expected batch action is not focused");
        await key("Enter");
      }
      await dialog.waitFor();
      const cancel = dialog.getByRole("button", { name: locale === "zh-CN" ? "取消" : "Cancel", exact: true });
      await page.waitForFunction(element => element === document.activeElement, await cancel.elementHandle());
      await key("Escape");
      await dialog.waitFor({ state: "hidden" });
      const restored = await more.evaluate(element => element === document.activeElement);
      const actions = await page.evaluate(() => window.managerFixture.actions.length);
      pluginResults.push({ locale, pointer, restored, actions });
    }
  }
  cases["real plugin batch dialog restores focus to More on cancellation"] =
    pluginResults.every(({ restored, actions }) => restored && actions === 0);
  details.pluginResults = pluginResults;

  return { passed: Object.values(cases).every(Boolean), cases, details,
    boundary: "real React portaled ActionMenu and plugin batch dialog in Chromium, synthetic controls/responses only, no real menu command/provider/backup/config mutation" };
}
