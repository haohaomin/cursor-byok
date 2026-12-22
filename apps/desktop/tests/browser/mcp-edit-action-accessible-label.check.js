async (_unused, { origin, mode = "candidate", createPage }) => {
  // Exercise the standard production UI with only fake, disabled backends.
  // Native Tab and Chromium's real computed AX tree; never activate any control.
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const endpoint = new URL("/__byok-api__/api/mcp", origin);
  check(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1",
    "The MCP naming fixture only accepts a synthetic loopback origin");
  const messages = {
    "zh-CN": { visible: "编辑", spoken: "编辑 MCP 后端" },
    "en-US": { visible: "Edit", spoken: "Edit MCP backend" },
    "pt-BR": { visible: "Editar", spoken: "Editar backend MCP" },
    "ru-RU": { visible: "Изменить", spoken: "Изменить сервер MCP" },
  };
  const targets = ["Fixture backend A", "Fixture backend B"];
  const backends = targets.map((name, index) => ({
    id: "fixture-" + index, name, url: "https://fixture.invalid/" + index, enabled: false, has_token: false,
  }));
  const results = [];
  const controls = [];
  for (const [locale, msg] of Object.entries(messages)) {
    const page = await createPage({ locale });
    try {
      const counts = { reads: 0, denied: 0 };
      await page.addInitScript(() => {
        const audit = { buttonActivations: 0, trustedTab: 0 };
        Object.defineProperty(window, "syntheticMcpLabelAudit", { value: audit });
        document.addEventListener("click", event => {
          if (event.target instanceof Element && event.target.closest("button")) audit.buttonActivations++;
        }, true);
        document.addEventListener("keydown", event => {
          if (event.key === "Tab" && event.isTrusted) audit.trustedTab++;
        }, true);
      });
      // The runner also denies all other writes, unexpected reads and connections.
      await page.route(url => url.origin === endpoint.origin && url.pathname.startsWith(endpoint.pathname), async route => {
        const request = route.request();
        if (request.method() !== "GET" || request.url() !== endpoint.href) {
          counts.denied++;
          return route.abort();
        }
        counts.reads++;
        return route.fulfill({ json: { revision: "fixture-labels", enabled: false, backends } });
      });
      await page.goto(new URL("/__byok-api__/#/mcp", origin).href);
      await page.locator('html[lang="'+locale+'"]').waitFor();
      const rows = targets.map(target => page.getByText(target, { exact: true }).locator(".."));
      const buttons = rows.map(row => row.locator("button").filter({ hasText: new RegExp("^"+msg.visible+"$") }));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("DOM.enable");
      await cdp.send("Accessibility.enable");
      try {
        for (const [index, target] of targets.entries()) {
          const button = buttons[index];
          await button.waitFor();
          check(await button.isEnabled() && await button.innerText() === msg.visible,
            "The existing visible button must remain enabled with the same text");
          const expression = "([...document.querySelectorAll('button')].find(button=>button.textContent.trim()==="
            + JSON.stringify(msg.visible) + " && button.parentElement.querySelector('strong')?.textContent==="
            + JSON.stringify(target) + "))";
          const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
          check(Boolean(result.objectId), "Missing concrete button for the named backend");
          const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
          const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
            backendNodeId: node.backendNodeId, fetchRelatives: false,
          });
          const ax = nodes.find(n => n.backendDOMNodeId === node.backendNodeId && n.role?.value === "button");
          check(Boolean(ax), "Expected an accessible button");
          const name = ax.name?.value ?? "";
          const expected = msg.spoken + ": " + target;
          check(name === (mode === "baseline" ? msg.visible : expected), "Unexpected accessible name: " + name);
          // Read-only control for the updated exact-role selectors in the older action fixtures.
          const targetMatches = await rows[index].getByRole("button", { name: expected, exact: true }).count();
          check(targetMatches === (mode === "baseline" ? 0 : 1), "Wrong exact role match for " + target);
          results.push({ locale, target, visible: msg.visible, name, expected, match: name === expected });
        }
      } finally {
        await cdp.detach();
      }
      const active = button => button.evaluate(n => document.activeElement === n);
      await buttons[0].focus();
      check(await active(buttons[0]), "The first existing button is not focusable");
      async function tabTo(button, key) {
        for (let i = 1; i <= 8; i++) {
          await page.keyboard.press(key);
          if (await active(button)) return i;
        }
        throw new Error(key + " did not reach the expected Edit control");
      }
      const forward = await tabTo(buttons[1], "Tab");
      const reverse = await tabTo(buttons[0], "Shift+Tab");
      const audit = await page.evaluate(() => ({ ...window.syntheticMcpLabelAudit }));
      check(counts.reads === 1 && counts.denied === 0 && audit.buttonActivations === 0
        && audit.trustedTab === forward + reverse && await page.getByRole("dialog").count() === 0
        && await page.getByRole("alertdialog").count() === 0, "The test must remain read-only with native keyboard focus");
      controls.push({ locale, visibleAndTabUnchanged: true, forward, reverse, ...counts, ...audit });
    } finally {
      await page.close();
    }
  }
  const matching = results.filter(x => x.match).length;
  return { passed: matching === (mode === "baseline" ? 0 : 8), matching, total: results.length, results, controls };
}
