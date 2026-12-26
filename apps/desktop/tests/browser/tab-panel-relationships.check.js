// Real call detail tabs with a synthetic provider-call trace. Inactive
// panels must retain their ARIA relationship without mounting their contents.
async page => {
  const results = [];
  for (const locale of ["en-US", "ru-RU"]) {
    await page.setViewportSize({width:820,height:558});
    await page.goto(new URL("/__byok-api__/tests/browser/aliases.html?locale=" + locale + "#/calls", page.url()).href);
    await page.getByText("mock-call-001", { exact: true }).waitFor({state:"attached"});
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      window.tabPanelFixture = { imageReads: 0 };
      window.fetch = async (...args) => {
        const input = args[0] instanceof Request ? args[0].url : String(args[0]);
        const path = new URL(input, location.href).pathname;
        if (path === "/__byok-api__/api/llm-calls/mock-call-001/images") window.tabPanelFixture.imageReads++;
        const response = await original(...args);
        if (path !== "/__byok-api__/api/llm-calls/mock-call-001") return response;
        const detail = await response.json();
        return Response.json({ ...detail, cursor_trace: { trace: { request_id: "synthetic" }, artifacts: [] } });
      };
      location.hash = "/calls/mock-call-001";
    });
    const list = page.getByRole("tablist");
    await list.waitFor();
    const tabs = list.getByRole("tab");
    if (await tabs.count() !== 5) throw new Error("Expected synthetic provider call with image/trace tabs");
    const relations = () => list.evaluate(element => [...element.querySelectorAll('[role="tab"]')].map(tab => {
      const id = tab.getAttribute("aria-controls");
      const panels = [...document.querySelectorAll("[id]")].filter(node => node.id === id);
      const panel = panels[0];
      return {
        tab: tab.textContent, selected: tab.getAttribute("aria-selected") === "true",
        id, targets: panels.length, role: panel?.getAttribute("role") ?? null,
        labelledByTab: panel?.getAttribute("aria-labelledby") === tab.id,
        hidden: panel?.hidden ?? false, kids: panel?.childElementCount ?? null,
        visible: !!panel && panel.getClientRects().length > 0,
      };
    }));
    const inspect = async index => {
      const links = await relations();
      return {
        index, links, exactlyOneVisiblePanel: await page.getByRole("tabpanel").count() === 1,
        linked: links.every((link, i) => link.targets === 1 && link.role === "tabpanel" && link.labelledByTab &&
          link.selected === (i === index) && (i === index ? link.visible && !link.hidden && link.kids > 0 : !link.visible && link.hidden && link.kids === 0)),
        tabFocused: await tabs.nth(index).evaluate(tab => tab === document.activeElement),
        imageReads: await page.evaluate(() => window.tabPanelFixture.imageReads),
      };
    };
    await tabs.first().focus();
    const steps = [await inspect(0)];
    for (let i = 1; i < 5; i++) {
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(index => [...document.querySelectorAll('[role="tablist"] [role="tab"]')][index]?.getAttribute("aria-selected") === "true", i);
      if (i === 3) await page.waitForFunction(() => window.tabPanelFixture.imageReads === 1);
      steps.push(await inspect(i));
    }
    await page.keyboard.press("ArrowRight"); // Wrap back to call information.
    await page.waitForFunction(() => document.querySelector('[role="tablist"] [role="tab"]')?.getAttribute("aria-selected") === "true");
    steps.push(await inspect(0));
    results.push({ locale, steps, passed: steps.every((step, n) =>
      step.linked && step.exactlyOneVisiblePanel && step.tabFocused && step.imageReads === (n < 3 ? 0 : 1)) });
  }
  return { passed: results.every(r => r.passed), results,
    boundary: "real provider-call details with synthetic response; ARIA DOM relationships and lazy image request behavior, no native screen reader or real call contents" };
}
