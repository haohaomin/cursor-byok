// Real plugin panels with an invented, read-only plugin snapshot. No model,
// account, provider, sync/refresh or authorization action is exercised.
async (_unused, { origin, mode = "candidate", createPage } = {}) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (a, b, reason) => assert(JSON.stringify(a) === JSON.stringify(b),
    reason + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use the completely intercepted fixture origin");
  assert(["baseline", "candidate"].includes(mode), "Unknown expectation");
  const base = "/__byok-api__/", list = base + "api/plugins";
  const name = "Account refresh fixture";
  const cases = [
    { id: "cooling", title: "Cooling fixture provider", state: "cooling", configured: true },
    { id: "invalid", title: "Invalid fixture provider", state: "invalid", configured: true },
    { id: "healthy", title: "Healthy fixture provider", state: "ready", configured: true },
    { id: "unconfigured", title: "Unconfigured fixture provider", state: null, configured: false },
  ];
  const locales = [
    { locale: "zh-CN", manager: "账号管理", modal: name + " 账号管理", configured: "已配置", unconfigured: "未配置",
      oldConfigured: "可调用", oldUnconfigured: "未就绪", cooling: "冷却中", invalid: "已失效", ready: "可用",
      sync: "同步模型", catalog: "模型管理" },
    { locale: "en-US", manager: "Manage accounts", modal: name + " accounts", configured: "Configured", unconfigured: "Not configured",
      oldConfigured: "Callable", oldUnconfigured: "Not ready", cooling: "Cooling down", invalid: "Invalid", ready: "Ready",
      sync: "Sync models", catalog: "Model management" },
    { locale: "pt-BR", manager: "Gerenciamento de contas", modal: "Contas de " + name, configured: "Configurado", unconfigured: "Não configurado",
      oldConfigured: "Disponível para chamada", oldUnconfigured: "Não preparado", cooling: "Em resfriamento", invalid: "Inválido", ready: "Disponível",
      sync: "Sincronizar modelos", catalog: "Gerenciamento de modelos" },
    { locale: "ru-RU", manager: "Управление аккаунтами", modal: "Аккаунты «" + name + "»", configured: "Настроено", unconfigured: "Не настроено",
      oldConfigured: "Доступно для вызова", oldUnconfigured: "Не готово", cooling: "Охлаждение…", invalid: "Недействительно", ready: "Готово",
      sync: "Синхронизировать модели", catalog: "Управление моделями" },
  ];
  const fixed = new Date("2026-12-18T12:00:00.000Z");
  const plugin = {
    id: "fixture.configured-label", name, version: "0.0.0", author: null,
    icon: "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E",
    providers: cases.map((k) => ({
      id: k.id, pluginId: "fixture.configured-label", displayName: k.title, description: null, providerType: "fixture",
      resourceType: "fixture-" + k.id, hasModels: true, configured: k.configured,
      models: k.configured ? [{
        id: "fixture-model-" + k.id, pluginId: "fixture.configured-label", pluginName: name, providerId: k.id,
        modelId: "fixture-model-" + k.id, displayName: "Synthetic model " + k.id, description: null, icon: "",
        providerType: "fixture", maxOutputTokens: null, images: false, enabled: true,
      }] : [],
    })),
    resources: cases.map((k) => ({
      type: "fixture-" + k.id, displayName: "Fixture resource " + k.id, add: [], import: null, actions: [],
      canRefresh: false, canRemove: false, canExport: false,
      selection: { resourceId: k.state ? "fixture-resource-" + k.id : null, autoSwitch: true },
      resources: k.state ? [{
        id: "fixture-resource-" + k.id, enabled: true, displayName: "Only " + k.id + " fixture",
        description: null, state: { status: k.state, retryAtMs: k.state === "cooling" ? +fixed + 3600000 : null },
        metrics: [], createdAtMs: 0, automations: {},
      }] : [],
    })),
  };

  const pages = [], results = [], boundaries = [];
  try {
    for (const lang of locales) {
      const page = await createPage({ locale: lang.locale });
      pages.push(page);
      await page.clock.setFixedTime(fixed);
      const network = { snapshots: 0, actions: [] };
      await page.route((url) => url.origin === origin && (url.pathname === list ||
        (url.pathname.startsWith(list + "/") && url.pathname !== list + "/runtime")), async (route) => {
        const request = route.request(), url = new URL(request.url());
        if (request.method() !== "GET" || url.pathname !== list) {
          network.actions.push(request.method() + " " + url.pathname);
          return route.abort();
        }
        network.snapshots++;
        return route.fulfill({ json: [plugin] });
      });
      await page.goto(new URL(base + "#/plugins", origin).href);
      await page.waitForFunction((locale) => document.documentElement.lang === locale, lang.locale);
      const manager = page.getByRole("button", { name: lang.manager, exact: true });
      await manager.waitFor();
      same(network.snapshots, 1, "Only the one synthetic startup list read");
      await manager.click(); // Open the local display only, no account selection/action.
      const dialog = page.getByRole("dialog", { name: lang.modal, exact: true });
      await dialog.waitFor();
      for (const c of cases) {
        const provider = dialog.getByText(c.title, { exact: true });
        await provider.waitFor();
        const shown = (await provider.evaluate((el) => el.parentElement.innerText)).split(" · ").at(-1);
        const configuredLabel = c.configured ? lang.configured : lang.unconfigured;
        const oldLabel = c.configured ? lang.oldConfigured : lang.oldUnconfigured;
        same(shown, mode === "candidate" ? configuredLabel : oldLabel, "Expected descriptor label for " + c.id);
        results.push({ locale: lang.locale, kind: c.id, configured: c.configured, shown, expected: configuredLabel, pass: shown === configuredLabel });
        const row = provider.locator("../..");
        const manage = row.getByRole("button", { name: lang.catalog, exact: true });
        const sync = row.getByRole("button", { name: lang.sync, exact: true });
        same([await manage.isEnabled(), await sync.isEnabled()], [c.configured, true], "Existing capability availability is unchanged");
        if (c.state) {
          const account = dialog.getByText("Only " + c.id + " fixture", { exact: true });
          const lines = await account.evaluate((el) => el.parentElement.parentElement.innerText.split("\n"));
          assert(lines.includes(lang[c.state]), "Unchanged account health label " + c.state + " in " + lang.locale);
          results.push({ locale: lang.locale, kind: c.state + " account", expected: lang[c.state], shown: lang[c.state], pass: true });
        }
      }
      same(network, { snapshots: 1, actions: [] }, "No provider action, refresh, authorization or additional read");
      boundaries.push({ locale: lang.locale, ...network });
      await page.close();
    }
    return { passed: true, mode, matching: results.filter((v) => v.pass).length, total: results.length, results, boundaries };
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
