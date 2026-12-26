async page => {
  const results = [];
  const locales = [
    ["zh-CN", "添加模型", "取消"],
    ["en-US", "Add model", "Cancel"],
    ["pt-BR", "Adicionar modelo", "Cancelar"],
    ["ru-RU", "Добавить модель", "Отмена"],
  ];
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  });
  for (const [locale, addLabel, cancelLabel] of locales) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/__byok-api__/tests/browser/channels.html?locale=" + locale + "#/harness/cursor", page.url()).href);
    await page.getByRole("button", { name: addLabel, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: addLabel, exact: true });
    await dialog.waitFor();

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 820, height: 558 },
      { width: 600, height: 500 },
      { width: 390, height: 720 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await frames();
      const metrics = await dialog.evaluate(element => {
        const dialogRect = element.getBoundingClientRect();
        const footer = element.querySelector("footer");
        const footerRect = footer.getBoundingClientRect();
        const viewportRect = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const within = (r, outer) => r.left >= outer.left - 1 && r.right <= outer.right + 1 && r.top >= outer.top - 1 && r.bottom <= outer.bottom + 1;
        const controls = [...footer.querySelectorAll("button")].map(button => {
          const bounds = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
          return {
            label: button.textContent, left: bounds.left, top: bounds.top, right: bounds.right,
            fits: within(bounds, footerRect) && within(bounds, dialogRect) && within(bounds, viewportRect),
            textFits: [...range.getClientRects()].every(r => within(r, bounds) && within(r, dialogRect) && within(r, viewportRect)),
            hit: hit === button || button.contains(hit),
          };
        });
        return {
          controls, footerFits: within(footerRect, dialogRect) && within(footerRect, viewportRect),
          rows: new Set(controls.map(c => c.top)).size,
          bodyHeight: element.clientHeight - element.querySelector("header").offsetHeight - footer.offsetHeight,
        };
      });
      results.push({ locale, viewport, ...metrics });
    }

    // Exercise the previously clipped control with actual pointer input at
    // the narrow width. Do not activate Save or Save and test.
    await page.setViewportSize({ width: 390, height: 720 });
    await frames();
    await dialog.getByRole("button", { name: cancelLabel, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  }
  return {
    passed: results.every(r => r.footerFits && r.bodyHeight > 0 && r.controls.length === 3 &&
      r.controls.every(c => c.fits && c.textFits && c.hit))
      && results.filter(r => r.viewport.width >= 820).every(r => r.rows === 1)
      && results.some(r => r.locale === "ru-RU" && r.viewport.width === 390 && r.rows === 2),
    results,
    boundary: "real model editor in Chromium with synthetic channel fixture; open and cancel only, no model save/test",
  };
}
