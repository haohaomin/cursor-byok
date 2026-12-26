async page => {
  const results = [];
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  });
  for (const locale of ["zh-CN", "en-US", "pt-BR", "ru-RU"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/__byok-api__/tests/browser/channels.html?locale=" + locale + "#/harness/cursor", page.url()).href);
    const trigger = page.locator('button[aria-haspopup="menu"]');
    await trigger.waitFor();
    await trigger.click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await frames();

    // Keep the same actual portaled menu open while the console is resized.
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 820, height: 558 },
      { width: 600, height: 500 },
      { width: 390, height: 720 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await frames();
      const metrics = await menu.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const within = (r, outer) => r.left >= outer.left - 1 && r.right <= outer.right + 1 && r.top >= outer.top - 1 && r.bottom <= outer.bottom + 1;
        const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const warning = [...element.children].find(child => child.tagName === "SPAN");
        if (!warning || !warning.textContent.includes("API")) throw Error("Missing actual export warning");
        const range = document.createRange();
        range.selectNodeContents(warning);
        const lines = [...range.getClientRects()];
        return {
          left: rect.left, right: rect.right, width: rect.width,
          allItemsFit: [...element.children].every(child =>
            within(child.getBoundingClientRect(), rect) && child.scrollWidth <= child.clientWidth + 1),
          menuFits: within(rect, viewport),
          warningFits: lines.length > 0 && lines.every(line => within(line, rect) && within(line, viewport)),
          warningLines: lines.length,
          actionCount: element.querySelectorAll('[role="menuitem"]').length,
        };
      });
      results.push({ locale, viewport, ...metrics });
    }
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }

  return {
    passed: results.every(r => r.allItemsFit && r.menuFits && r.warningFits && r.actionCount === 6)
      && results.filter(r => r.viewport.width === 1440).every(r => r.warningLines === 1)
      && results.filter(r => r.viewport.width === 390).every(r => r.warningLines >= 2),
    results,
    boundary: "actual Cursor toolbar in Chromium, synthetic management fixture: no export/import/test actions or real API calls",
  };
}
