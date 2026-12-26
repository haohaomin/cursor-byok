// Simulated updater metadata, never a real native updater or release request.
// The already-notified case exposes the persistent sidebar status to AT.
async (page, { origin, mode = "candidate", locale = "zh-CN", available = true, native = true }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback fixture required");
  const apiRoot = "/__byok-api__/api";
  const version = "99.99.9-fixture";
  const expected = {
    "zh-CN": ["系统设置", "发现新版本 " + version],
    "en-US": ["System settings", "Version " + version + " is available"],
    "pt-BR": ["Configurações do sistema", "Nova versão " + version + " disponível"],
    "ru-RU": ["Системные настройки", "Доступна версия " + version],
  }[locale];
  check(expected, "Known fixture locale");
  const errors = [], notices = [], unexpected = [];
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
  await page.addInitScript(({ locale, native, available, version }) => {
    localStorage.setItem("cursor-byok.locale", locale);
    window.fixtureNativeUpdateChecks = [];
    if (native) {
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Macintosh" });
      Object.defineProperty(window, "isTauri", { value: true, configurable: true });
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {
        async invoke(command) {
          window.fixtureNativeUpdateChecks.push(command);
          if (command === "plugin:updater|check") {
            return available ? { rid: 1, version, currentVersion: "1.0.0", body: "", rawJson: {} } : null;
          }
          throw new Error("Fixture intercepted unexpected native call");
        },
      }});
    }
  }, { locale, native, available, version });
  await page.route("**/__byok-api__/api/**", route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Only fixture management origin allowed");
    const path = url.pathname.slice(apiRoot.length);
    if (method === "GET" && path === "/settings/theme.js") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference="default-dark";' });
    }
    if (method === "POST" && path === "/settings/update-notice") {
      notices.push(req.postDataJSON());
      // An earlier run already showed the toast; the dot still appears.
      return route.fulfill({ json: false });
    }
    if (method === "GET" && Object.hasOwn(reads, path)) return route.fulfill({ json: reads[path] });
    unexpected.push([method, req.url()]); return route.abort();
  });
  await page.setViewportSize({ width: 820, height: 558 });
  await page.goto(origin + "/__byok-api__/#/calls");
  const nav = page.getByRole("navigation");
  const settings = nav.getByRole("link", { name: expected[0], exact: true });
  await settings.waitFor();
  if (native) await page.waitForFunction(() => window.fixtureNativeUpdateChecks.includes("plugin:updater|check"));
  const dot = settings.locator('span[class*="menuIndicatorDot"]');
  if (available && native) await dot.waitFor();
  await page.waitForTimeout(150);
  const hasDot = await dot.count() === 1;
  check(hasDot === (native && available), "The visual update-dot condition must remain unchanged");

  // Read the actual browser-computed accessibility object, not merely an
  // aria attribute. A hidden referenced description may still be exposed.
  const cdp = await page.context().newCDPSession(page);
  let node;
  try {
    await cdp.send("Accessibility.enable");
    const doc = await cdp.send("DOM.getDocument");
    const found = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: 'nav a[href="#/settings"]' });
    check(found.nodeId > 0, "Real settings link DOM missing");
    const tree = await cdp.send("Accessibility.getPartialAXTree", { nodeId: found.nodeId, fetchRelatives: false });
    node = tree.nodes.find(item => item.role?.value === "link" && !item.ignored);
  } finally {
    await cdp.detach();
  }
  check(node?.name?.value === expected[0], "Do not rename the Settings link");
  const desc = node.description?.value ?? "";
  const shouldDescribe = mode === "candidate" && native && available;
  check(desc === (shouldDescribe ? expected[1] : ""), "Actual AX description: " + JSON.stringify(desc));
  const ids = await settings.getAttribute("aria-describedby");
  if (shouldDescribe) {
    check(ids, "The persistent status has a description target");
    check(await settings.evaluate((el, id) => {
      const target = document.getElementById(id);
      return target && target.hidden && target.getClientRects().length === 0;
    }, ids), "Keep the description out of the visible layout");
  } else check(!ids, "No dangling description on links without a notice");
  // The page also exposes independent status messages while data loads.
  const notifications = page.locator('body > [aria-live="polite"][aria-atomic="true"]');
  check(await notifications.count() === 1, "Missing notification region");
  check(await notifications.getByRole("status").count() === 0, "The already-notified fixture must not show another toast");
  const nativeChecks = await page.evaluate(() => window.fixtureNativeUpdateChecks);
  check(nativeChecks.every(command => command === "plugin:updater|check"), "No real updater action");
  check(notices.length === (available && native ? 1 : 0), "Only the synthetic notice claim associated with a discovered update");
  check(errors.length === 0 && unexpected.length === 0, "Unexpected app errors/requests");
  return { passed: true, mode, locale, available, native, hasDot, name: node.name.value, description: desc, noticeCalls: notices.length };
}
