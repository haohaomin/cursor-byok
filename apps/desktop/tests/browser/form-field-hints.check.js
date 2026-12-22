async page => {
  const scenarios = [];
  const check = (ok, message) => { if (!ok) throw Error(message); };
  for (const [locale, section, edit, save, labels] of [
    ["zh-CN", "端口设置", "编辑", "保存", ["代理端口", "服务端口"]],
    ["en-US", "Port settings", "Edit", "Save", ["Proxy port", "Service port"]],
  ]) {
    await page.setViewportSize({ width: 820, height: 558 });
    const url = new URL("/__byok-api__/tests/browser/compaction.html", page.url());
    url.searchParams.set("locale", locale);
    url.hash = "/settings";
    await page.goto(url.href);
    const card = page.locator("section").filter({ has: page.getByText(section, { exact: true }) }).last();
    await card.getByRole("button", { name: edit, exact: true }).click();
    const fields = labels.map(name => card.getByRole("spinbutton", { name, exact: true }));
    const hints = [];
    for (const field of fields) {
      const icon = field.locator("xpath=ancestor::label[1]").locator('[aria-hidden="true"] svg').first();
      await icon.hover();
      const tooltip = page.getByRole("tooltip");
      await tooltip.waitFor({ state: "visible" });
      hints.push(await tooltip.innerText());
      await page.mouse.move(1, 1);
      await tooltip.waitFor({ state: "hidden" });
    }
    check(hints.every(Boolean) && hints[0] !== hints[1], "expected a distinct pointer hint for each field");

    await card.getByRole("button", { name: save, exact: true }).focus();
    for (const [i, field] of fields.entries()) {
      await page.keyboard.press("Tab");
      check(await field.evaluate(e => e === document.activeElement), "the normal field order changed");
      const hint = field.locator("xpath=ancestor::label[1]").getByText(hints[i], { exact: true });
      await hint.waitFor({ state: "visible" });
      const text = await field.evaluate(e =>
        (e.getAttribute("aria-describedby") || "").split(/\s+/).map(id => document.getElementById(id)?.textContent)
      );
      check(text.filter(t => t === hints[i]).length === 1, "focused field must reference its own hint exactly once");
      if (i) check(!await card.getByText(hints[i - 1], { exact: true }).isVisible(), "previous hint stayed visible");
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "field hint caused page overflow");
    }
    // A separately provided field description should survive the hint association.
    await fields[0].evaluate(e => {
      const extra = document.createElement("span");
      extra.id = "fixture-extra-field-description";
      extra.hidden = true;
      extra.textContent = "Existing validation description";
      e.parentElement.appendChild(extra);
      e.setAttribute("aria-describedby", extra.id);
    });
    await page.keyboard.press("Shift+Tab");
    const ids = (await fields[0].getAttribute("aria-describedby")).split(/\s+/);
    check(ids.includes("fixture-extra-field-description") && new Set(ids).size === 2, "replacing the description lost the existing reference");
    scenarios.push(locale + ": pointer and keyboard help, original names and focus order, unique descriptions, narrow layout");
  }
  await page.goto(new URL("/__byok-api__/tests/browser/model-system-prompt.html#/harness/cursor", page.url()).href);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型" });
  const display = dialog.getByRole("textbox", { name: "显示名称", exact: true });
  const owner = display.locator("xpath=ancestor::label[1]");
  await owner.locator('[aria-hidden="true"] svg').first().hover();
  const tooltip = page.getByRole("tooltip");
  await tooltip.waitFor({ state: "visible" });
  const modelHint = await tooltip.innerText();
  await page.mouse.move(1, 1);
  await tooltip.waitFor({ state: "hidden" });
  await display.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  check(await display.evaluate(e => e === document.activeElement && e.labels[0].control === e), "model field lost its original label or tab order");
  await owner.getByText(modelHint, { exact: true }).waitFor({ state: "visible" });
  check(await display.evaluate((e, text) => (e.getAttribute("aria-describedby") || "").split(/\\s+/).some(id => document.getElementById(id)?.textContent === text), modelHint), "the model field lacks its pointer-equivalent description");
  scenarios.push("model editor: unchanged native field name, keyboard return and matching help without an extra tab stop");
  return { passed: true, scenarios };
}
