// Real production assets, an inert Web API and no desktop bridge.
// The caller supplies only the static build on an isolated loopback origin.
async (page, { origin, mode = "candidate", createPage } = {}) => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use an isolated fixture origin");
  check(["baseline", "candidate"].includes(mode), "Unknown version-label expectation");
  const openPage = createPage ?? (() => page.context().newPage());
  const assetRoot = "/__byok-api__/";
  const apiRoot = assetRoot + "api";
  const locales = [
    { id: "zh-CN", name: "软件更新", action: "检查更新", text: "网页管理界面未提供版本号", old: "当前版本 dev", retry: "重试" },
    { id: "en-US", name: "Software updates", action: "Check for updates", text: "The web console does not report a version.", old: "Current version dev", retry: "Retry" },
    { id: "pt-BR", name: "Atualizações de software", action: "Verificar atualizações", text: "A interface web não informa a versão.", old: "Versão atual dev", retry: "Tentar novamente" },
    { id: "ru-RU", name: "Обновления ПО", action: "Проверить обновления", text: "Веб-интерфейс не сообщает версию.", old: "Текущая версия dev", retry: "Повторить" },
  ];
  const api = {
    "/models": [], "/aliases": [], "/aliases/metrics": [], "/aliases/settings": {},
    "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/harness/cursor/status": { settings_applied: false }, "/plugins": [], "/plugins/runtime": { state: "unsupported" },
    "/settings/ports": { proxy_port: 0, service_port: 0 }, "/settings/observability": { detailed: false },
    "/settings/token-pricing": {
      global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [],
    },
    "/settings/external-api": { enabled: false, api_key: "" },
    "/settings/app-api": { enabled: false, auth_required: false, auth_method: "bearer", has_api_key: false },
    "/settings/proxy": { mode: "default", address: "", auth_enabled: false, username: "", has_password: false },
    "/settings/tab": { mode: "direct", address: "" },
    "/settings/cursor-prompts": { settings: { enabled: false, common_prefix: "", modes: {} }, defaults: { agent: "fixture" }, max_document_bytes: 65536 },
    "/settings/compaction": { auto_compaction_prompt_file: "", auto_compaction_timeout_secs: 300, auto_compaction_output_tokens: 8192, auto_compaction_reserve_tokens: null },
    "/settings/image-generation": { enabled: false, output_directory: "assets", keep_originals: false },
    "/settings/storage/statistics": { call_count: 0, trace_count: 0 },
    "/settings/cheaper-explore": false,
  };
  const results = [];
  for (const locale of locales) {
    const tab = await openPage();
    const unexpected = [], exceptions = [];
    let versionRequests = 0;
    try {
      tab.on("pageerror", error => exceptions.push(String(error)));
      await tab.addInitScript(id => localStorage.setItem("cursor-byok.locale", id), locale.id);
      await tab.routeWebSocket(/.*/, ws => { unexpected.push("socket"); ws.close(); });
      await tab.route("**/*", route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin || req.method() !== "GET") {
          unexpected.push("external or mutation"); return route.abort();
        }
        if (url.pathname === apiRoot + "/settings/theme.js") {
          return route.fulfill({ contentType: "application/javascript", body: 'document.documentElement.dataset.themePreference="system";' });
        }
        if (url.pathname === apiRoot + "/settings/commit") {
          const prompt_locale = locale.id === "zh-CN" ? "zh-CN" : "en-US";
          return route.fulfill({ json: { model_id: "", prompt: "", prompt_locale, default_prompt: "fixture" } });
        }
        if (url.pathname.startsWith(apiRoot + "/")) {
          const path = url.pathname.slice(apiRoot.length);
          if (/(?:version|updates?|updater)(?:\/|$)/i.test(path)) versionRequests++;
          if (!Object.hasOwn(api, path)) {
            unexpected.push("unexpected Web read " + path); return route.abort();
          }
          return route.fulfill({ json: api[path] });
        }
        if (url.pathname === assetRoot || url.pathname.startsWith(assetRoot + "assets/")) return route.fallback();
        unexpected.push("unexpected static read"); return route.abort();
      });

      await tab.goto(origin + assetRoot + "#/settings");
      const updates = tab.getByText(locale.name, { exact: true }).locator("xpath=../..");
      const show = mode === "baseline" ? locale.old : locale.text;
      const hide = mode === "baseline" ? locale.text : locale.old;
      await updates.getByText(show, { exact: true }).waitFor();
      check(await updates.getByText(hide, { exact: true }).count() === 0, "Wrong Web caption in " + locale.id);
      check(await updates.getByRole("button", { name: locale.action, exact: true }).isDisabled(), "Server UI must not offer native updating");
      check(await updates.getByRole("button", { name: locale.retry, exact: true }).count() === 0, "No desktop version retry should be offered on Web");
      check(await updates.getByRole("alert").count() === 0, "An unavailable Web version is not a failed request");
      check(await tab.evaluate(() => !("__TAURI_INTERNALS__" in window) && !window.isTauri), "Fixture must be a real Web page");
      check(versionRequests === 0 && unexpected.length === 0 && exceptions.length === 0,
        "Unexpected Web activity: " + JSON.stringify({ versionRequests, unexpected, exceptions }));
      results.push({ locale: locale.id, label: show, versionRequests, nativeBridge: false, updateDisabled: true });
    } finally { await tab.close(); }
  }
  return { passed: true, mode, results, actions: 0, realData: 0 };
}
