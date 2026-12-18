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

  return { passed: Object.values(cases).every(Boolean), cases, details,
    boundary: "real React portaled ActionMenu in Chromium, synthetic controls only, no real menu command/provider/backup/config mutation" };
}
