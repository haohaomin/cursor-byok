// Real sidebar status text and actual selected/hover backgrounds; all Cursor
// harness information is synthetic, no settings are changed.
async (page, { origin, mode = "candidate", theme = "default-light", taken = false }) => {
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
    "/harness/cursor/status": {
      platform: "linux", ca: "ready", configured_models: 0, enabled_models: 0,
      integration: taken ? "enabled" : "disabled", settings_applied: taken,
      proxy_url: null, ca_install_command: null,
    },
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
  const cursor = nav.getByRole("link", { name: /Cursor/ });
  const badge = cursor.getByText(taken ? "已接管" : "未接管", { exact: true });
  await badge.waitFor();
  const scan = async mode => ({
    mode,
    ...await badge.evaluate(el => {
      const css = getComputedStyle(el);
      const link = el.closest("a"), card = el.closest("aside");
      if (!link || !card) throw Error("Real navigation ancestors missing");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw Error("Canvas unavailable");
      const backgrounds = [card, link, el].map(node => getComputedStyle(node).backgroundColor);
      for (const bg of backgrounds) { ctx.fillStyle = bg; ctx.fillRect(0, 0, 1, 1); }
      const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
      if (alpha !== 255) throw Error("Expected opaque composited badge background");
      ctx.fillStyle = css.color;
      ctx.fillRect(0, 0, 1, 1);
      const [fr, fg, fb] = ctx.getImageData(0, 0, 1, 1).data;
      const luminance = rgb => rgb.map(v => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      }).reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
      const l1 = luminance([r, g, b]), l2 = luminance([fr, fg, fb]);
      return {
        label: el.textContent, color: css.color, backgrounds,
        foregroundAfterAlpha: [fr, fg, fb], background: [r, g, b],
        fontSize: parseFloat(css.fontSize), weight: css.fontWeight,
        hover: link.matches(":hover"), current: link.getAttribute("aria-current"),
        contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
      };
    }),
  });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.move(550, 110);
  const inactive = await scan("inactive");
  check(inactive.current === null && !inactive.hover, "Ordinary unselected link");
  await cursor.hover();
  await frames();
  const hover = await scan("hover");
  check(hover.current === null && hover.hover, "Trusted pointer hover");
  await cursor.click(); // navigation only, never the real takeover switch
  await page.waitForURL(origin + "/__byok-api__/#/harness/cursor");
  await cursor.locator("..").getByRole("link", { name: /Cursor/ }).waitFor();
  await page.mouse.move(550, 110);
  await frames();
  const selected = await scan("selected");
  check(selected.current === "page" && !selected.hover, "Actual selected route");
  const ordinary = [inactive, hover, selected];
  check(ordinary.every(row => row.fontSize < 18), "Small status text must be readable");
  if (mode === "baseline" && theme === "default-light") {
    check(ordinary.every(row => row.contrast < 4.5), "Old light status text has insufficient contrast");
  }
  if (mode === "candidate") check(ordinary.every(row => row.contrast >= 4.5), "Status contrast in every actual link state");
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await scan("forced-colors");
  check(forced.contrast >= 4.5, "Preserve forced-color contrast");
  check(!unexpected.length && !errors.length, "No unexpected API call/page error: " + JSON.stringify({ unexpected, errors }));
  return { passed: true, mode, theme, taken, ordinary, forced };
}
