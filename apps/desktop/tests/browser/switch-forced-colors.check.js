// This fixture uses the real shared Switch, not a desktop setting. No API is used.
async (_unused, { origin, mode = "candidate", createPage, hash } = {}) => {
  const check = (value, label) => { if (!value) throw new Error(label); };
  const same = (a, b, label) => check(JSON.stringify(a) === JSON.stringify(b),
    label + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use the completely intercepted fixture origin");
  check(mode === "baseline" || mode === "candidate", "Unknown expectation");
  const entry = new URL("/__byok-api__/tests/browser/switch-forced-colors.html", origin).href;
  const sets = { forced: {}, ordinary: {} };
  const pages = [];

  async function capture(page, button, margin = 0) {
    const box = await button.boundingBox();
    check(box && box.width === 38 && box.height === 22, "Switch geometry remains 38x22");
    const image = await page.screenshot({ animations: "disabled", clip: {
      x: box.x - margin, y: box.y - margin, width: box.width + margin * 2, height: box.height + margin * 2,
    }});
    const pixels = await page.evaluate(async ({ content, margin }) => {
      const raw = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([raw], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
      if (margin) return { focus: pixel(19 + margin, margin - 3) };
      // Sample the flat middle of the top edge, not the antialiased rounded side.
      return { border: pixel(19, 0), left: pixel(10, 11), right: pixel(27, 11) };
    }, { content: image.toString("base64"), margin });
    return { hash: hash(image), pixels };
  }

  async function state(button) {
    return button.evaluate((el) => {
      const style = getComputedStyle(el), thumb = el.querySelector("span");
      const ts = getComputedStyle(thumb);
      const r = el.getBoundingClientRect(), t = thumb.getBoundingClientRect();
      return {
        checked: el.getAttribute("aria-checked"), disabled: el.disabled,
        track: style.backgroundColor, border: style.borderLeftColor, borderWidth: style.borderLeftWidth,
        opacity: style.opacity, thumb: ts.backgroundColor,
        thumbPosition: [t.x - r.x, t.y - r.y, t.width, t.height],
      };
    });
  }

  async function palette(page) {
    return page.evaluate(() => {
      const names = ["ButtonFace", "ButtonText", "Highlight", "HighlightText", "GrayText"];
      const swatch = document.createElement("div");
      document.body.append(swatch);
      const colors = {};
      for (const name of names) {
        swatch.style.backgroundColor = name;
        colors[name] = getComputedStyle(swatch).backgroundColor;
      }
      swatch.remove();
      return colors;
    });
  }

  async function paint(page, under, over, layer = "surface") {
    // Even a system color can be translucent. Compare the actual pixels to
    // browser-rendered swatches using the same type of CSS paint operation.
    const borderShape = layer !== "surface";
    await page.evaluate(({ under, over, layer, borderShape }) => {
      const swatch = document.createElement("div");
      swatch.dataset.switchPaintProbe = "true";
      swatch.style.cssText = "position:fixed;left:500px;top:400px;width:10px;height:10px";
      swatch.style.backgroundColor = under;
      if (borderShape) {
        Object.assign(swatch.style, { width: "38px", height: "22px", borderRadius: "999px" });
      }
      if (layer === "border") {
        swatch.style.border = "1px solid " + over;
      } else if (layer === "outline") {
        swatch.style.outline = "1px solid " + over;
        swatch.style.outlineOffset = "2px";
      } else if (over) {
        const surface = document.createElement("div");
        surface.style.cssText = "width:100%;height:100%";
        surface.style.backgroundColor = over;
        swatch.append(surface);
      }
      document.body.append(swatch);
    }, { under, over, layer, borderShape });
    try {
      const margin = layer === "outline" ? 4 : 0;
      const clip = { x: 500 - margin, y: 400 - margin,
        width: (borderShape ? 38 : 10) + 2 * margin, height: (borderShape ? 22 : 10) + 2 * margin };
      const image = await page.screenshot({ animations: "disabled", clip });
      return await page.evaluate(async ({ content, x, y }) => {
        const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        return [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
      }, { content: image.toString("base64"), x: borderShape ? 19 + margin : 5, y: borderShape ? Math.max(0, margin - 3) : 5 });
    } finally {
      await page.locator("[data-switch-paint-probe]").evaluate((node) => node.remove());
    }
  }

  try {
    for (const scheme of ["light", "dark"]) for (const forced of [true, false]) {
      const page = await createPage({ scheme, forced });
      pages.push(page);
      await page.goto(entry);
      const buttons = {};
      for (const [id, label] of [["off", "Toggle off"], ["on", "Toggle on"], ["disabledOff", "Disabled off"], ["disabledOn", "Disabled on"]])
        buttons[id] = page.getByRole("switch", { name: label, exact: true });
      await buttons.off.waitFor();
      same(await page.evaluate(() => [matchMedia("(forced-colors: active)").matches,
        matchMedia("(prefers-color-scheme: dark)").matches, document.documentElement.dataset.theme]),
      [forced, scheme === "dark", "default-" + scheme], "Actual browser media settings and production theme");

      const images = {}, styles = {};
      for (const [id, control] of Object.entries(buttons)) {
        const isChecked = ["on", "disabledOn"].includes(id);
        images[id] = await capture(page, control);
        styles[id] = await state(control);
        same([styles[id].checked, styles[id].disabled, styles[id].thumbPosition],
          [String(isChecked), id.startsWith("disabled"), [isChecked ? 18 : 2, 2, 18, 18]], "State and thumb geometry for " + id);
      }
      const cols = await palette(page);
      if (forced && mode === "baseline") {
        same(images.off.hash, images.on.hash, "Old forced-color switch painted on and off alike");
        same(images.disabledOff.hash, images.disabledOn.hash, "Old forced-color disabled pair painted alike");
      } else {
        check(images.off.hash !== images.on.hash, "Enabled states must be visually distinct");
        check(images.disabledOff.hash !== images.disabledOn.hash, "Disabled states must retain visible position");
        check(images.off.hash !== images.disabledOff.hash && images.on.hash !== images.disabledOn.hash,
          "Disabled styling must differ visually from enabled styling");
      }

      if (forced && mode === "candidate") {
        const expected = {
          off: ["ButtonFace", "ButtonText", "ButtonText", false],
          on: ["Highlight", "Highlight", "HighlightText", true],
          disabledOff: ["ButtonFace", "GrayText", "GrayText", false],
          disabledOn: ["ButtonFace", "GrayText", "GrayText", true],
        };
        for (const [id, [track, border, thumb, checked]] of Object.entries(expected)) {
          const row = styles[id], pixels = images[id].pixels;
          same([row.track, row.border, row.thumb, row.borderWidth, row.opacity],
            [cols[track], cols[border], cols[thumb], "1px", "1"], "Forced system styles for " + id);
          same(pixels.border, await paint(page, track, border, "border"), "Visible system outline for " + id);
          same(pixels[checked ? "right" : "left"], await paint(page, track, thumb), "Visible system thumb for " + id);
          same(pixels[checked ? "left" : "right"], await paint(page, track), "Visible system track for " + id);
        }
      }

      await page.getByRole("button", { name: "Before switches", exact: true }).focus();
      await page.keyboard.press("Tab");
      const focus = await buttons.off.evaluate((el) => {
        const style = getComputedStyle(el);
        return { active: document.activeElement === el, visible: el.matches(":focus-visible"),
          outlineWidth: style.outlineWidth, outlineOffset: style.outlineOffset, outlineColor: style.outlineColor };
      });
      same([focus.active, focus.visible, focus.outlineWidth, focus.outlineOffset], [true, true, "1px", "2px"], "Real Tab shows the unchanged outline geometry");
      const focusedImage = await capture(page, buttons.off, 4);
      if (forced && mode === "candidate") {
        same(focus.outlineColor, cols.Highlight, "Focus still uses a visible system color");
        same(focusedImage.pixels.focus, await paint(page, "Canvas", "Highlight", "outline"), "Focus ring actually paints in the system highlight color");
      }
      await page.keyboard.press("Space");
      same(await buttons.off.getAttribute("aria-checked"), "true", "Space changes the synthetic switch once");
      await page.keyboard.press("Enter");
      same(await buttons.off.getAttribute("aria-checked"), "false", "Enter changes the synthetic switch once");
      await page.keyboard.press("Tab");
      same(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Toggle on", "Next enabled switch is reached");
      await page.keyboard.press("Tab");
      same(await page.evaluate(() => document.activeElement.textContent), "After switches", "Tab skips both disabled switches");
      await page.keyboard.press("Shift+Tab");
      same(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Toggle on", "Shift+Tab also skips disabled switches");
      same(await page.locator("main").getAttribute("data-fixture-changes"), "2", "Exactly two synthetic callbacks");
      same(await page.locator("main").getAttribute("data-fixture-disabled-changes"), "0", "No disabled callback");

      sets[forced ? "forced" : "ordinary"][scheme] = { images, styles, palette: cols, focus, focusedImage, keyboard: true };
      await page.close();
    }
    check(sets.forced.light.palette.ButtonFace !== sets.forced.dark.palette.ButtonFace,
      "Chromium actually exercised distinct forced-color palettes");
    return { passed: true, mode, ...sets };
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
