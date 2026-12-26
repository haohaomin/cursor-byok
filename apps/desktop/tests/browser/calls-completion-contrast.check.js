// Measure the actual success badge in both product-demo themes.
async page => {
  const demo = new URL("/__byok-api__/demo/index.html#/calls", page.url());
  const samples = [];
  for (const theme of ["default-light", "default-dark"]) {
    demo.searchParams.set("theme", theme);
    await page.goto(demo.href);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    const completed = page.getByText("completed", { exact: true }).first();
    await completed.waitFor();
    const sample = await completed.evaluate(node => {
      const style = getComputedStyle(node);
      const luminance = color => {
        const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
        if (!match) throw new Error("Expected an opaque RGB badge color: " + color);
        const channel = n => n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
        const [r,g,b] = match.slice(1).map(n => channel(Number(n) / 255));
        return 0.2126*r + 0.7152*g + 0.0722*b;
      };
      const fg = luminance(style.color), bg = luminance(style.backgroundColor);
      return { foreground: style.color, background: style.backgroundColor, fontSize: style.fontSize,
        contrast: (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05) };
    });
    const failed = page.getByText("failed", { exact: true }).first();
    const unchangedFailureColor = await failed.evaluate(node => {
      const probe = document.createElement("span");
      probe.style.color = "var(--vscode-errorForeground, #f48771)";
      document.body.append(probe);
      const same = getComputedStyle(node).color === getComputedStyle(probe).color;
      probe.remove();
      return same;
    });
    samples.push({ theme, ...sample, unchangedFailureColor });
  }
  if (samples.some(s => s.contrast < 4.5 || !s.unchangedFailureColor)) {
    throw new Error("Completed call badge text contrast below 4.5:1: " + JSON.stringify(samples));
  }
  return { passed: true, samples };
}
