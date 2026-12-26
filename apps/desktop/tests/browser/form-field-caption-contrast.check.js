// Actual production demo: sample the rendered surface alongside every
// enabled FormField caption. Use resolved caption foreground (including alpha)
// against a screenshot pixel, not a guessed stylesheet background.
async (_unused, { origin, createPage, mode = "candidate" } = {}) => {
  const assert = (ok, reason) => { if (!ok) throw Error(reason); };
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use an isolated loopback demo");
  const samples = [];
  async function sample(page, caption, state) {
    await caption.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const coords = await caption.evaluate(el => {
      const row = el.parentElement.getBoundingClientRect();
      const children = [...el.parentElement.children].map(node => node.getBoundingClientRect());
      const right = Math.max(...children.map(rect => rect.right));
      const x = Math.floor(right + 3 < row.right - 2 ? row.right - 3 : row.left + 1);
      const y = Math.floor(right + 3 < row.right - 2 ? row.top + row.height / 2 : row.top + 1);
      return { x, y };
    });
    const bounds = page.viewportSize();
    assert(coords.x >= 0 && coords.x < bounds.width && coords.y >= 0 && coords.y < bounds.height, "Pixel must be in viewport");
    const png = (await page.screenshot({ clip: { ...coords, width: 1, height: 1 }, animations: "disabled", scale: "css" })).toString("base64");
    return caption.evaluate(async (el, { png, state }) => {
      const css = getComputedStyle(el), canvas = new OffscreenCanvas(1, 1), g = canvas.getContext("2d");
      const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      g.drawImage(bitmap, 0, 0);
      const bg = [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = css.color; g.fillRect(0, 0, 1, 1);
      const rgba = [...g.getImageData(0, 0, 1, 1).data];
      const fg = rgba.slice(0, 3).map((c, i) => c * rgba[3] / 255 + bg[i] * (1 - rgba[3] / 255));
      const lum = v => v.map(c => { c /= 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); })
        .reduce((acc, c, i) => acc + c * [.2126, .7152, .0722][i], 0);
      const contrast = (Math.max(lum(fg), lum(bg)) + .05) / (Math.min(lum(fg), lum(bg)) + .05);
      return { ...state, label: el.textContent.trim(), color: css.color, bg, fg, contrast, fontSize: css.fontSize, fontWeight: css.fontWeight };
    }, { png, state });
  }
  const states = [
    { locale: "en-US", theme: "default-light", viewport: { width: 820, height: 558 }, forcedColors: "none" },
    { locale: "zh-CN", theme: "default-light", viewport: { width: 820, height: 558 }, forcedColors: "none" },
    { locale: "pt-BR", theme: "default-light", viewport: { width: 1440, height: 900 }, forcedColors: "none" },
    { locale: "ru-RU", theme: "default-light", viewport: { width: 1440, height: 900 }, forcedColors: "none" },
    { locale: "en-US", theme: "default-dark", viewport: { width: 820, height: 558 }, forcedColors: "none" },
    { locale: "en-US", theme: "default-light", viewport: { width: 820, height: 558 }, forcedColors: "active" },
  ];
  for (const state of states) {
    const { locale, theme } = state;
    const page = await createPage(state);
    try {
      const zh = locale === "zh-CN", pt = locale === "pt-BR", ru = locale === "ru-RU";
      const addModel = zh ? "添加模型" : pt ? "Adicionar modelo" : ru ? "Добавить модель" : "Add model";
      const newChannel = zh ? "新建渠道" : pt ? "Novo canal" : ru ? "Создать канал" : "New channel";
      // The published demo link accepts English/Chinese; the real Settings
      // language control exposes Portuguese and Russian without reloading.
      const route = path => origin + "/product-demo/demo/index.html?locale=" + (zh ? "zh-CN" : "en-US") + "&theme=" + theme + "#" + path;
      async function captions(scope, routeName) {
        // The exact FormField label and its visible caption; exclude disabled
        // controls, which have a different contrast requirement.
        const candidates = scope.locator('label[class*="_field_"] > div[class*="_label_"] > div:first-child');
        const count = await candidates.count();
        assert(count > 0, "Real " + routeName + " form labels should exist");
        let relevant = 0;
        for (let index = 0; index < count; index++) {
          const caption = candidates.nth(index);
          if (!await caption.isVisible() || !await caption.evaluate(el => {
            const field = el.closest("label");
            return field.control && !field.control.disabled && field.control.getAttribute("aria-disabled") !== "true";
          })) continue;
          const data = await sample(page, caption, { ...state, route: routeName });
          assert(data.label, "Caption has nonempty visible text");
          samples.push(data);
          relevant++;
          if (relevant >= 4) break;
        }
        assert(relevant > 0, "At least one enabled " + routeName + " caption");
      }
      if (pt || ru) {
        await page.goto(route("/settings"));
        await page.getByRole("button", { name: "Display language", exact: true }).click();
        await page.getByRole("option", { name: pt ? "Português (Brasil)" : "Русский", exact: true }).click();
        await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
        await page.evaluate(() => { location.hash = "/harness/cursor"; });
      } else {
        await page.goto(route("/harness/cursor"));
      }
      await page.getByRole("navigation").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("button", { name: addModel, exact: true }).first().click();
      const modal = page.getByRole("dialog");
      await modal.waitFor();
      await page.mouse.move(1, 1);
      await captions(modal, "model");
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: newChannel, exact: true }).click();
      await modal.waitFor();
      await page.mouse.move(1, 1);
      await captions(modal, "channel");
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      await page.evaluate(() => { location.hash = "/settings"; });
      await page.locator('label[class*="_field_"]').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(1, 1);
      await captions(page, "settings");
    } finally {
      await page.close();
    }
  }
  const affected = samples.filter(x => x.theme === "default-light" && x.forcedColors === "none");
  const others = samples.filter(x => !affected.includes(x));
  assert(affected.length >= 40 && others.length >= 10, "Expected a broad product sample");
  const passed = mode === "baseline"
    ? affected.every(x => x.contrast < 4.5) && others.every(x => x.contrast >= 4.5)
    : samples.every(x => x.contrast >= 4.5);
  return { passed, mode, counts: { total: samples.length, affected: affected.length, affectedBelow: affected.filter(x => x.contrast < 4.5).length,
    other: others.length, otherBelow: others.filter(x => x.contrast < 4.5).length }, samples };
}
