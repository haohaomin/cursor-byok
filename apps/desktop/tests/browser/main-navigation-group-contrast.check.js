// Compute contrast from the actual production DOM foreground and card
// background, including translucent CSS colors. No real management service.
async (page, { origin, mode = "candidate", theme = "default-light" }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Use an isolated fixture origin");
  check(["default-light", "default-dark"].includes(theme), "Fixture theme");
  const root = "/__byok-api__/api";
  const unexpected = [], errors = [];
  const reads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false },
    "/plugins/runtime": { state: "unsupported" }, "/plugins": [],
    "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
  };
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("cursor-byok.locale", "zh-CN"));
  await page.route("**/__byok-api__/api/**", route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Only synthetic management origin expected");
    const path = url.pathname.slice(root.length);
    if (method === "GET" && path === "/settings/theme.js") {
      return route.fulfill({ contentType: "text/javascript", body: "document.documentElement.dataset.themePreference=" + JSON.stringify(theme) + ";" });
    }
    if (method === "GET" && Object.hasOwn(reads, path)) return route.fulfill({ json: reads[path] });
    unexpected.push([method, req.url()]); return route.abort();
  });
  await page.setViewportSize({ width: 820, height: 558 });
  await page.goto(origin + "/__byok-api__/#/calls");
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  const nav = page.getByRole("navigation", { name: "主菜单" });
  const scan = async () => {
    const results = [];
    for (const label of ["模型配置", "设置"]) {
      const heading = nav.getByText(label, { exact: true });
      await heading.waitFor();
      results.push(await heading.evaluate(el => {
        const css = getComputedStyle(el);
        const card = el.closest("aside");
        if (!card) throw Error("Real navigation card is missing");
        const bg = getComputedStyle(card).backgroundColor;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw Error("Canvas unavailable");
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
        if (alpha !== 255) throw Error("Expected an opaque navigation card");
        ctx.fillStyle = css.color;
        ctx.fillRect(0, 0, 1, 1);
        const [fr, fg, fb] = ctx.getImageData(0, 0, 1, 1).data;
        const luminance = rgb => rgb.map(v => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        }).reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
        const l1 = luminance([r, g, b]), l2 = luminance([fr, fg, fb]);
        return {
          label: el.textContent, color: css.color, bg,
          foregroundAfterAlpha: [fr, fg, fb], background: [r, g, b],
          fontSize: parseFloat(css.fontSize), weight: css.fontWeight,
          contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
        };
      }));
    }
    return results;
  };
  const ordinary = await scan();
  check(ordinary.every(row => row.fontSize < 18), "These are normal-size section labels");
  if (mode === "baseline") {
    check(ordinary.every(row => row.contrast < 4.5), "Expected the old labels to miss normal-text contrast");
  }
  if (mode === "candidate") check(ordinary.every(row => row.contrast >= 4.5), "Both real group labels must meet 4.5:1 in both themes");
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await scan();
  check(forced.every(row => row.contrast >= 4.5), "Preserve forced-color text contrast");
  check(!unexpected.length && !errors.length, "Unexpected management request or exception");
  return { passed: true, mode, theme, ordinary, forced };
}
