async (_unused, { origin, mode = "candidate", createPage }) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const names = {
    short: "Fixture a",
    natural: "Workspace observer programme north hemisphere deployment registry fixture",
    long: "workspaceintegrationobserverprogramsaccountsadminregistry55@team-machine.fixture.invalid",
  };
  const page = await createPage();
  try {
    await page.goto(new URL("/__byok-api__/tests/browser/plugin-resource-name-reflow.html", origin).href);
    const modal = page.getByRole("dialog", { name: "Fixture resource layout", exact: true });
    await modal.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const results = [];
    for (const width of [1140, 880, 720, 600]) {
      await page.setViewportSize({ width, height: 840 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      for (const [size, name] of Object.entries(names)) {
        const label = modal.getByText(name, { exact: true });
        await label.waitFor();
        const layout = await label.evaluate(el => {
          const summary = el.parentElement, row = summary.parentElement;
          const range = document.createRange();
          range.selectNodeContents(el);
          const rectangles = [...range.getClientRects()];
          const col = summary.getBoundingClientRect();
          const content = row.getBoundingClientRect();
          const dialog = el.closest('[role="dialog"]').getBoundingClientRect();
          const buttons = [...row.querySelectorAll("button:not(:disabled)")];
          const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
            * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          const controls = buttons.map(button => {
            const r = button.getBoundingClientRect();
            const point = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
            return {
              label: button.getAttribute("aria-label") ?? button.textContent.trim(),
              hit: point !== null && button.contains(point),
              widestOverlap: Math.max(0, ...rectangles.map(text => overlap(r, text))),
              width: r.width, height: r.height,
            };
          });
          const style = getComputedStyle(el);
          return {
            originalText: el.textContent, lines: new Set(rectangles.map(x => Math.round(x.top))).size,
            spillColumn: Math.max(0, ...rectangles.map(r => r.right-col.right)),
            spillDialog: Math.max(0, ...rectangles.map(r => r.right-dialog.right)),
            spillRow: Math.max(0, ...rectangles.map(r => r.right-content.right)), rowHeight: content.height,
            clipped: ["hidden", "clip"].includes(style.overflowX) || style.textOverflow === "ellipsis",
            wrapping: style.overflowWrap, controls,
          };
        });
        assert(layout.originalText === name && !layout.clipped, "The full synthetic label is present, not truncated");
        assert(layout.controls.length > 0 && layout.controls.every(c => c.label && c.hit),
          "The row controls must be named and hit-testable without activating them");
        assert(size !== "short" || layout.lines === 1, "The short label must stay on one line");
        assert(layout.wrapping === (mode === "baseline" ? "normal" : "anywhere"), "Unexpected compiled overflow wrap rule");
        const pass = layout.spillColumn <= 1 && layout.spillDialog <= 1 && layout.spillRow <= 1
          && layout.controls.every(c => c.widestOverlap === 0);
        assert(pass || (mode === "baseline" && size === "long"), "Existing ordinary labels must fit, and long labels must fit after the change");
        if (mode === "candidate" && size === "long") assert(layout.lines > 1, "The long unbroken name should wrap");
        results.push({ width, size, pass, ...layout });
      }
    }
    const audit = await page.evaluate(() => ({...window.resourceLayoutFixtureAudit}));
    assert(audit.requests === 0 && audit.activation === 0, "No actual or mock management actions are allowed");
    const matching = results.filter(r => r.pass).length;
    return { passed: matching === (mode === "candidate" ? 12 : 8), matching, total: results.length, results, audit };
  } finally {
    await page.close();
  }
}
