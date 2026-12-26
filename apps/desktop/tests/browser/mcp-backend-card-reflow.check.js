// Actual application cards with inert, read-only fixture data; no backend connections.
async page => {
  const widths = [820, 480, 390, 320];
  const name = "N".repeat(64);
  const prefix = "https://fixture.invalid/";
  const url = prefix + "a".repeat(4096 - prefix.length);
  const samples = [];
  const locales = {
    "zh-CN": ["编辑", "删除"],
    "en-US": ["Edit", "Delete"],
    "pt-BR": ["Editar", "Excluir"],
    "ru-RU": ["Изменить", "Удалить"],
  };
  for (const [locale, actions] of Object.entries(locales)) {
    const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
    fixture.searchParams.set("locale", locale);
    fixture.hash = "/aliases";
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto(fixture.href, { timeout: 60000 });
    await page.locator('html[lang="' + locale + '"]').waitFor({ state: "attached", timeout: 60000 });
    await page.evaluate(({ name, url }) => {
      const previous = window.fetch;
      const audit = { reads: 0, denied: 0 };
      window.mcpCardAudit = audit;
      window.fetch = async (input, init) => {
        const request = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const method = init?.method || "GET";
        if (request.pathname.startsWith("/__byok-api__/api/mcp")) {
          if (request.pathname !== "/__byok-api__/api/mcp" || method !== "GET") {
            audit.denied++;
            return Response.json({ message: "Unexpected synthetic operation" }, { status: 400 });
          }
          audit.reads++;
          return Response.json({ revision: "synthetic-mcp-card", enabled: false,
            backends: [{ id: "long-fixture", name, url, enabled: false, has_token: false }] });
        }
        return previous(input, init);
      };
      location.hash = "/mcp";
    }, { name, url });
    const title = page.getByText(name, { exact: true });
    await title.waitFor({ timeout: 60000 });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const row = title.locator("..");
      const buttons = row.locator("button");
      if (await buttons.count() !== 3) throw new Error("Incomplete synthetic row");
      await buttons.last().scrollIntoViewIfNeeded();
      const sample = await title.evaluate(node => {
        const parent = node.parentElement;
        const card = parent.parentElement;
        const bounds = parent.getBoundingClientRect();
        const cardBounds = card.getBoundingClientRect();
        const measure = element => {
          const rect = element.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          const textRight = Math.max(rect.left, ...Array.from(range.getClientRects(), box => box.right));
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const hit = document.elementFromPoint(x, y);
          return {
            width: rect.width, height: rect.height, centerY: y,
            overflow: Math.max(0, Math.ceil(rect.right - bounds.right),
              Math.ceil(textRight - bounds.right), element.scrollWidth - element.clientWidth),
            outsideCard: Math.max(0, Math.ceil(Math.max(rect.right, textRight) - cardBounds.right)),
            outsideViewport: Math.max(0, Math.ceil(Math.max(rect.right, textRight) - innerWidth)),
            hit: element.contains(hit),
          };
        };
        return {
          rowWidth: bounds.width,
          cardOverflow: card.scrollWidth - card.clientWidth,
          name: measure(node),
          nameLength: node.textContent.length,
          controls: [...parent.querySelectorAll("button")].map(button => ({
            ...measure(button), label: button.textContent, disabled: button.disabled,
          })),
          url: measure(card.lastElementChild),
          urlLength: card.lastElementChild.textContent.length,
          audit: window.mcpCardAudit,
        };
      });
      samples.push({ locale, width, actions, ...sample });
    }
  }
  const invalid = samples.filter(s => s.cardOverflow > 1
    || s.nameLength !== name.length || s.urlLength !== url.length
    || s.name.overflow > 1 || s.url.overflow > 1 || s.controls.length !== 3
    || s.controls[0].width !== 38 || s.controls[0].height !== 22
    || s.controls.some(c => c.disabled || c.overflow > 1 || c.outsideViewport > 1 || c.outsideCard > 1 || !c.hit)
    || s.controls[1].label !== s.actions[0] || s.controls[2].label !== s.actions[1]
    || (s.width === 820 && s.controls.slice(1).some(c => c.height !== 24 || Math.abs(c.centerY - s.controls[0].centerY) > 1))
    || s.audit.reads !== 1 || s.audit.denied !== 0);
  if (invalid.length) throw new Error("MCP backend card clips its contents or actions: " + JSON.stringify(invalid));
  return { passed: true, samples };
}
