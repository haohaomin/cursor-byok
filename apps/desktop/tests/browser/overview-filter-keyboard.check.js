// Local product demo, synthetic data. Run from tests/browser with playwright-cli run-code.
async (page) => {
  const url = new URL(page.url());
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  const results = [];
  for (const width of [1100, 820]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(url.href); await page.reload();
    const trigger = width === 1100
      ? page.getByRole("button", { name: "自定义", exact: true })
      : page.getByRole("combobox", { name: "概览时间范围", exact: true });
    const dialog = page.getByRole("dialog", { name: "自定义概览筛选", exact: true });
    const open = async () => {
      await trigger.focus();
      // Native selects use platform-specific navigation keys.
      if (width === 1100) await trigger.press("Enter");
      else await trigger.selectOption("custom");
      await dialog.waitFor();
    };
    const checkFocus = async (target, label) => {
      if (!await target.evaluate(el => el.contains(document.activeElement))) throw new Error(width + "px: " + label);
    };
    // Do not focus a field on the test's behalf. Opening, then immediately pressing Escape
    // is a real keyboard path, including via the compact native range selector.
    await open();
    await checkFocus(dialog, "opening left keyboard focus outside the dialog");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await checkFocus(trigger, "Escape did not return to the visible range control");

    await open();
    await page.keyboard.press("Tab");
    await checkFocus(dialog.getByRole("button", { name: "近4小时", exact: true }), "first Tab skipped the filter controls");
    await page.keyboard.press("Escape");

    for (const name of ["取消", "应用", "近4小时"]) {
      await open();
      await checkFocus(dialog, "reopening left focus outside");
      await dialog.getByRole("button", { name, exact: true }).press("Enter");
      await dialog.waitFor({ state: "hidden" });
      await checkFocus(trigger, name + " dropped keyboard focus after dismissal");
    }

    await open();
    const model = dialog.getByRole("button", { name: /^筛选项：模型/ });
    await model.press("Enter");
    const list = page.getByRole("listbox", { name: "模型", exact: true });
    await list.waitFor();
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "hidden" });
    await checkFocus(model, "inner Escape should return to the model trigger");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await checkFocus(trigger, "outer Escape did not return to the range trigger");

    // Clicking elsewhere must keep normal focus on the clicked control, not jump back.
    await open();
    const nav = page.getByRole("link", { name: "数据概览", exact: true });
    await nav.click();
    await dialog.waitFor({ state: "hidden" });
    await checkFocus(nav, "outside click stole focus from the clicked control");
    results.push(width);
  }
  return { passed: true, widths: results };
}
