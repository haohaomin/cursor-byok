// Computed Chromium AX names and native Tab on two synthetic calls with the
// same visible model name. No detail reads, bridge, or provider actions.
async page => {
  const samples = [];
  const keyboard = [];
  const labels = {
    "zh-CN": "查看详情",
    "en-US": "View details",
    "pt-BR": "Ver detalhes",
    "ru-RU": "Подробнее",
  };
  const ids = ["synthetic-call-a", "synthetic-call-b"];
  const displayName = "Same model fixture";
  const check = (value, message) => { if (!value) throw new Error(message); };
  for (const [locale, label] of Object.entries(labels)) {
    const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
    fixture.searchParams.set("locale", locale);
    fixture.hash = "/aliases";
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto(fixture.href, { timeout: 60000 });
    await page.locator('html[lang="' + locale + '"]').waitFor({ state: "attached", timeout: 60000 });
    await page.evaluate(({ ids, displayName }) => {
      const previous = window.fetch;
      const audit = { reads: 0, forbidden: 0, clicked: 0 };
      window.callNameAudit = audit;
      document.addEventListener("click", () => { audit.clicked++; }, true);
      window.fetch = async (input, init) => {
        const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href).pathname;
        const method = init?.method || (input instanceof Request ? input.method : "GET");
        if (method !== "GET" || path.startsWith("/__byok-api__/api/llm-calls/")) {
          audit.forbidden++;
          return Response.json({ message: "Unexpected synthetic operation" }, { status: 400 });
        }
        const response = await previous(input, init);
        if (path !== "/__byok-api__/api/llm-calls") return response;
        audit.reads++;
        const [first] = await response.json();
        return Response.json(ids.map((id, index) => ({ ...first, call_id: id, display_name: displayName,
          run_id: "same-run", conversation_id: "same-conversation", provider_call_index: index })));
      };
      location.hash = "/calls";
    }, { ids, displayName });
    const rowLocators = ids.map(id => page.getByRole("row").filter({ has: page.getByText(id, { exact: true }) }));
    const buttons = rowLocators.map(row => row.locator("td").last().getByRole("button"));
    for (const button of buttons) await button.waitFor({ timeout: 60000 });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("Accessibility.enable");
    try {
      for (const [index, id] of ids.entries()) {
        const expression = '([...document.querySelectorAll("tbody tr")].find(r=>[...r.cells].some(c=>c.textContent==='
          + JSON.stringify(id) + ')).lastElementChild.querySelector("button"))';
        const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
        const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { backendNodeId: node.backendNodeId, fetchRelatives: true });
        const self = nodes.find(n => n.backendDOMNodeId === node.backendNodeId);
        const expected = label + ": " + displayName + " (" + id + ")";
        const exactTarget = await rowLocators[index].getByRole("button", { name: expected, exact: true }).count();
        samples.push({ locale, id, expected, name: self?.name?.value, role: self?.role?.value, exactTarget,
          rowSemantics: nodes.some(n => n.role?.value === "row") && nodes.some(n => n.role?.value === "table") });
      }
    } finally {
      await cdp.detach();
    }

    // Label the action itself without changing its visible hover/focus tooltip.
    const active = button => button.evaluate(n => n === document.activeElement);
    const tooltipText = async button => {
      const handle = await button.elementHandle();
      await page.waitForFunction(el => !!el.getAttribute("aria-describedby"), handle);
      const id = await button.getAttribute("aria-describedby");
      const tip = page.locator('[role="tooltip"][id="' + id + '"]');
      await tip.waitFor();
      return tip.innerText();
    };
    await buttons[0].focus();
    check(await active(buttons[0]), "Missing initial focus target");
    await page.keyboard.press("Tab");
    const forward = await active(buttons[1]);
    const forwardTooltip = await tooltipText(buttons[1]);
    await page.keyboard.press("Shift+Tab");
    const backward = await active(buttons[0]);
    const backwardTooltip = await tooltipText(buttons[0]);
    await page.keyboard.press("Escape");
    check(await active(buttons[0]), "Escape must retain row action focus");
    const audit = await page.evaluate(() => window.callNameAudit);
    keyboard.push({ locale, forward, backward, forwardTooltip, backwardTooltip, ...audit });
    check(forward && backward && forwardTooltip === label && backwardTooltip === label
      && audit.reads >= 1 && audit.forbidden === 0 && audit.clicked === 0, "Keyboard or tooltip regression " + locale);
  }
  const invalid = samples.filter(s => s.role !== "button" || s.name !== s.expected || s.exactTarget !== 1 || !s.rowSemantics);
  if (invalid.length) throw new Error("Call action lacks a distinct accessible target: " + JSON.stringify(invalid));
  return { passed: true, samples, keyboard };
}
