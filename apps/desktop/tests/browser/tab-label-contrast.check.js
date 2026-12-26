// Built product demo only, synthetic call detail. Evaluate the computed text
// color over an actual flat background pixel sampled in the button padding.
async page => {
  const base = new URL(page.url());
  if (base.hostname !== "127.0.0.1" || !base.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const results = [];
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  async function measure(tab, theme, forced, viewport, state) {
    const box = await tab.boundingBox();
    if (!box || box.width < 10 || box.height < 10) throw new Error("Missing visible label geometry");
    const png = (await page.screenshot({
      clip: { x: Math.floor(box.x + 3), y: Math.floor(box.y + box.height / 2), width: 1, height: 1 },
      animations: "disabled", scale: "css",
    })).toString("base64");
    const info = await tab.evaluate(async (element, image) => {
      const css = getComputedStyle(element);
      const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext("2d");
      const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
      ctx.drawImage(bitmap, 0, 0);
      const bg = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css.color;
      ctx.fillRect(0, 0, 1, 1);
      const rgba = [...ctx.getImageData(0, 0, 1, 1).data];
      const fg = rgba.slice(0, 3).map((c, i) => c * rgba[3] / 255 + bg[i] * (1 - rgba[3] / 255));
      const L = rgb => rgb.map(c => {
        c /= 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      }).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
      const ratio = (Math.max(L(fg), L(bg)) + .05) / (Math.min(L(fg), L(bg)) + .05);
      const probe = document.createElement("span");
      probe.style.color = "var(--vscode-foreground)";
      document.body.append(probe);
      const normal = getComputedStyle(probe).color;
      probe.style.color = "var(--vscode-descriptionForeground)";
      const muted = getComputedStyle(probe).color;
      probe.remove();
      return {
        label: element.textContent, color: css.color, bg, fg, ratio,
        size: css.fontSize, weight: css.fontWeight, enabled: !element.disabled,
        selected: element.getAttribute("aria-selected") === "true",
        currentColorNormal: css.color === normal, currentColorMuted: css.color === muted,
        forcedActive: matchMedia("(forced-colors: active)").matches,
        actualTheme: document.documentElement.dataset.theme,
      };
    }, png);
    results.push({ theme, forced, viewport, state, ...info });
  }

  for (const theme of ["default-light", "default-dark"]) {
    const scheme = theme === "default-light" ? "light" : "dark";
    for (const forced of [false, true]) {
      await page.emulateMedia({colorScheme:scheme, forcedColors:forced ? "active" : "none"});
      for (const viewport of (forced ? [{width:820,height:558}] : [{width:820,height:558},{width:390,height:720}])) {
        await page.setViewportSize(viewport);
        const url = new URL(base);
        url.search = "?locale=en-US&theme=" + theme; url.hash = "/calls/mock-call-001";
        await page.goto(url.href);
        const tabs = page.getByRole("tab");
        await tabs.first().waitFor();
        await page.mouse.move(1, 1);
        await frames();
        for (let i = 0; i < await tabs.count(); i++) {
          await measure(tabs.nth(i), theme, forced, viewport, i === 0 ? "selected" : "unselected");
        }
        const second = tabs.nth(1);
        await second.hover();
        await frames();
        await measure(second, theme, forced, viewport, "hover");
      }
    }
  }
  return {
    passed: results.every(r => r.actualTheme === r.theme && r.forcedActive === r.forced &&
      r.enabled && r.ratio >= 4.5 &&
      (r.forced || r.state === "unselected" || r.currentColorNormal) &&
      (r.forced || r.theme !== "default-dark" || r.state !== "unselected" || r.currentColorMuted)),
    results, boundary: "actual rendered product demo, synthetic call data, sampled background and CSS text color, not full WCAG audit",
  };
}
