// Synthetic read-only MCP list. Inspect real Chrome AX names and cancel a
// confirmation to verify the backend target; no config write or connection.
async page => {
  const origin = new URL(page.url()).origin;
  const prefix = "/__byok-api__/api";
  const names = ["Fixture backend A", "Fixture backend B"];
  const backends = names.map((name, index) => ({ id: "fixture-" + index, name, url: "https://fixture.invalid/" + index, enabled: false, has_token: false }));
  const labels = {
    "zh-CN": { toggle: "启用后端", remove: "删除" },
    "en-US": { toggle: "Enable backend", remove: "Delete" },
    "pt-BR": { toggle: "Ativar backend", remove: "Excluir" },
    "ru-RU": { toggle: "Включить сервер", remove: "Удалить" },
  };
  const safe = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false }, "/plugins": [], "/plugins/runtime": { state: "unsupported" },
    "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
  };
  const samples = [], audits = [];
  for (const [locale, label] of Object.entries(labels)) {
    const p = await page.context().newPage();
    const unexpected = [];
    let reads = 0;
    try {
      await p.addInitScript(locale => localStorage.setItem("cursor-byok.locale", locale), locale);
      await p.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await p.route("**/__byok-api__/api/**", route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.slice(prefix.length);
        if (url.origin !== origin || request.method() !== "GET") { unexpected.push([request.method(), path]); return route.abort(); }
        if (path === "/settings/theme.js") return route.fulfill({contentType:"text/javascript", body:'document.documentElement.dataset.themePreference="default-dark";'});
        if (path === "/mcp") { reads++; return route.fulfill({ json: { revision: "fixture-labels", enabled: false, backends } }); }
        if (Object.hasOwn(safe, path)) return route.fulfill({ json: safe[path] });
        unexpected.push([request.method(), path]); return route.abort();
      });
      await p.goto(origin + "/__byok-api__/#/mcp");
      await p.locator('html[lang="' + locale + '"]').waitFor();
      const rows = names.map(name => p.getByText(name, { exact: true }).locator(".."));
      const buttons = rows.map(row => ({ toggle: row.getByRole("switch"),
        remove: row.locator("button").filter({ hasText: new RegExp("^" + label.remove + "$") }) }));
      const cdp = await p.context().newCDPSession(p);
      await cdp.send("DOM.enable");
      await cdp.send("Accessibility.enable");
      try {
        for (let i = 0; i < names.length; i++) {
          for (const role of ["switch", "button"]) {
            const control = role === "switch" ? buttons[i].toggle : buttons[i].remove;
            await control.waitFor();
            const target = names[i], kind = role === "switch" ? label.toggle : label.remove;
            const expression = "([...document.querySelectorAll('button')].find(button=>"
              + (role === "switch" ? "button.getAttribute('role')==='switch'" : "button.textContent.trim()===" + JSON.stringify(label.remove))
              + " && button.parentElement.querySelector('strong')?.textContent===" + JSON.stringify(target) + "))";
            const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
            const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
            const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { backendNodeId: node.backendNodeId, fetchRelatives: false });
            const name = nodes.find(n => n.backendDOMNodeId === node.backendNodeId && n.role?.value === role)?.name?.value;
            const expected = kind + ": " + target;
            samples.push({ locale, target, role, name, expected, exactMatch: await rows[i].getByRole(role, { name: expected, exact: true }).count() === 1 });
          }
          if (!await buttons[i].remove.isEnabled() || await buttons[i].remove.innerText() !== label.remove) throw new Error("Existing visible action must remain available");
        }
      } finally { await cdp.detach(); }
      const focused = control => control.evaluate(node => document.activeElement === node);
      await buttons[0].toggle.focus();
      await p.keyboard.press("Tab"); // Edit
      await p.keyboard.press("Tab"); // Delete
      const firstDelete = await focused(buttons[0].remove);
      await p.keyboard.press("Tab");
      const secondSwitch = await focused(buttons[1].toggle);
      let confirmationTarget = true;
      if (locale === "zh-CN") {
        await buttons[1].remove.focus();
        await p.keyboard.press("Enter");
        const dialog = p.getByRole("alertdialog", { name: "删除 MCP 后端？", exact: true });
        await dialog.waitFor();
        confirmationTarget = await dialog.getByText(names[1], { exact: true }).isVisible()
          && await dialog.getByText(names[0], { exact: true }).count() === 0;
        await dialog.getByRole("button", { name: "取消", exact: true }).click();
      }
      audits.push({ locale, reads, unexpected, firstDelete, secondSwitch, confirmationTarget });
    } finally { await p.close(); }
  }
  if (samples.some(s => s.name !== s.expected || !s.exactMatch)
    || audits.some(a => a.reads !== 1 || a.unexpected.length || !a.firstDelete || !a.secondSwitch || !a.confirmationTarget)) {
    throw new Error("Ambiguous backend action names or incorrect scope: " + JSON.stringify({ samples, audits }));
  }
  return { passed: true, samples, audits };
}
