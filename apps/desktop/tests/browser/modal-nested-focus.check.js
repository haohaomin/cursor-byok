async page => {
  const cases = {};
  const details = [];
  const viewport = page.viewportSize();
  const focusInside = dialog => dialog.evaluate(element => element.contains(document.activeElement));
  const focused = locator => locator.evaluate(element => element === document.activeElement);
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const keys = key => page.keyboard.press(key);

  for (const locale of ["zh-CN", "en-US"]) {
    const zh = locale === "zh-CN";
    const manageLabel = zh ? "账号管理" : "Manage accounts";
    const removeLabel = zh ? "删除" : "Delete";
    const cancelLabel = zh ? "取消" : "Cancel";
    const parent = page.getByRole("dialog");
    const confirm = page.getByRole("alertdialog");
    const open = page.getByRole("button", { name: manageLabel, exact: true });
    const rowDelete = () => parent.getByText("Account b", { exact: true }).locator("..").locator("..").getByRole("button", {name: removeLabel, exact:true});
    const cancel = confirm.getByRole("button", {name: cancelLabel, exact:true});
    const remove = confirm.getByRole("button", {name: removeLabel, exact:true});

    const launch = async () => {
      await page.goto(new URL("/__byok-api__/tests/browser/plugin-manager.html?locale=" + locale + "#/plugins", page.url()).href);
      await open.waitFor();
      // Suppress simulated quota refreshes; do not invoke any account operation.
      await page.evaluate(() => { window.managerFixture.plugin.resources[0].canRefresh = false; });
      await open.click();
      await parent.waitFor();
      await rowDelete().click();
      await confirm.waitFor();
      await frames();
    };

    await launch();
    const initial = await focused(remove);
    await keys("Tab");
    const wrappedForward = await focused(cancel);
    const forwardInside = await focusInside(confirm);
    await keys("Shift+Tab");
    const wrappedBack = await focused(remove);
    const backInside = await focusInside(confirm);

    // Escape should dismiss exactly the top modal, not its parent.
    await keys("Escape");
    await frames();
    const confirmClosed = !await confirm.isVisible();
    const parentRetained = await parent.isVisible();
    const restored = parentRetained && await focused(rowDelete());
    const deletes = await page.evaluate(() => window.managerFixture.events.filter(event => event.startsWith("delete:")));
    const remaining = await page.evaluate(() => window.managerFixture.plugin.resources[0].resources.length);
    if (parentRetained && confirmClosed) {
      await keys("Escape");
      await parent.waitFor({ state: "hidden" });
      await frames();
    }
    const secondEscapeReturned = parentRetained && confirmClosed && !await parent.isVisible() && await focused(open);

    const result = { locale, initial, wrappedForward, forwardInside, wrappedBack, backInside, confirmClosed, parentRetained, restored, secondEscapeReturned, deletes, remaining };
    details.push(result);
    cases[locale + ": keyboard stays within the top dialog"] = initial && wrappedForward && forwardInside && wrappedBack && backInside;
    cases[locale + ": Escape closes only the top dialog, restores its opener"] = confirmClosed && parentRetained && restored;
    cases[locale + ": second Escape closes the parent, returns to page"] = secondEscapeReturned;
    cases[locale + ": no deletion"] = deletes.length === 0 && remaining === 3;
  }

  return { passed: Object.values(cases).every(Boolean), cases, details, viewport,
    boundary: "actual React nested plugin account dialogs with a synthetic management fixture; no real account or delete action" };
}
