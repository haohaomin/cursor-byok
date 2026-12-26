// Run on a loopback production console with synthetic management responses, in a fresh context.
// The tutorial URL is intercepted before any network access, including the first popup request.
async (page, { origin, native = false, baseline = false }) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Expected a loopback fixture");
  const assert = (ok, reason) => { if (!ok) throw Error(reason); };
  const url = origin + "/__byok-api__/#/calls";
  const tutorial = "https://docs.leokun.cn/";
  const storageKey = "cursor-byok:tutorial-read";
  const posts = [];
  let visits = 0;
  let bridgeStatus = native ? 503 : 404;
  const context = page.context();
  await context.route(tutorial + "**", route => {
    visits++;
    return route.fulfill({ contentType: "text/html", body: "<title>Local tutorial fixture</title>" });
  });
  await page.addInitScript(native => {
    localStorage.setItem("cursor-byok.locale", "zh-CN");
    if (native) {
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" });
      Object.defineProperty(window, "isTauri", { value: true });
      window.__TAURI_INTERNALS__ = { invoke: async () => null };
    }
  }, native);
  await page.route("**/__byok-api__/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/api/")[1];
    if (path === "settings/theme.js") return route.fulfill({ contentType: "text/javascript", body: "" });
    if (request.method() === "POST" && path === "desktop/open-external-url") {
      posts.push(request.postDataJSON());
      return route.fulfill({ status: bridgeStatus, body: bridgeStatus === 204 ? "" : "fixture: no opener available" });
    }
    if (request.method() !== "GET") throw Error("Unexpected management write: " + path);
    const reads = {
      overview: { metrics: {}, model_usage: [], token_usage_series: [] },
      channels: { channels: [], selection: { mode: "all" } },
      "aliases/settings": {}, "settings/observability": { detailed: false },
      "settings/ports": { proxy_port: 32000, service_port: 32001 },
      "settings/token-pricing": { global: {}, models: [] },
      "harness/cursor/status": { settings_applied: false }, "plugins/runtime": { state: "unsupported" },
    };
    return route.fulfill({ json: reads[path] ?? [] });
  });
  await page.goto(url);
  const entry = page.getByRole("navigation").getByRole("button", { name: /使用教程/ });
  const dialog = page.getByRole("alertdialog", { name: "打开使用教程？" });
  const confirm = dialog.getByText("打开教程", { exact: true });
  await entry.click();
  await dialog.getByRole("button", { name: "取消" }).click();
  assert(!posts.length && !visits && !(await page.evaluate(k => localStorage.getItem(k), storageKey)), "Cancel must not open or mark as read");
  await entry.click();
  if (native || baseline) {
    await confirm.click();
    await page.getByText("fixture: no opener available", { exact: true }).waitFor();
    assert(posts.length === 1 && new URL(posts[0].url).href === tutorial && !visits, "Expected one desktop-only intent");
    assert(!(await page.evaluate(k => localStorage.getItem(k), storageKey)), "Failure must not mark as read");
    if (baseline) return { failedAsExpected: true, posts: posts.length, visits };
    bridgeStatus = 204;
    await entry.click();
    await confirm.click();
    await page.waitForFunction(k => localStorage.getItem(k) === "true", storageKey);
    assert(posts.length === 2 && !visits, "Native retry must use the bridge, not a Web popup");
  } else {
    const link = dialog.getByRole("link", { name: "打开教程" });
    await page.waitForFunction(() => document.activeElement?.textContent === "打开教程");
    assert(new URL(await link.getAttribute("href")).href === tutorial, "Unexpected tutorial URL");
    const popupEvent = context.waitForEvent("page");
    await page.keyboard.press("Enter");
    const popup = await popupEvent;
    await popup.waitForURL(tutorial);
    assert(await popup.evaluate(() => window.opener === null && document.referrer === ""), "Expected an isolated external tab");
    await popup.close();
    assert(visits === 1 && !posts.length && page.url() === url, "Web must preserve the console without a desktop POST");
  }
  await page.reload();
  await entry.waitFor();
  assert(!(await entry.getAttribute("aria-label")).includes("未读"), "Read state should survive reload");
  return { passed: true, native, posts: posts.length, visits };
}
