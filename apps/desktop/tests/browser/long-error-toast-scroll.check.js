// Real settings port-save path, one synthetic management failure per scenario.
// Measure the actual text's last range and real wheel scrolling, not just CSS.
async (_unused, { origin, createPage, mode = "candidate" } = {}) => {
  const assert = (condition, reason) => { if (!condition) throw Error(reason); };
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use an intercepted local fixture");
  const observations = [];
  const scenarios = [
    { viewport: { width: 820, height: 558 }, rows: 2, long: false },
    { viewport: { width: 820, height: 558 }, rows: 10, long: false },
    { viewport: { width: 820, height: 558 }, rows: 20, long: true },
    { viewport: { width: 390, height: 558 }, rows: 14, long: true },
  ];
  for (const { viewport, rows, long } of scenarios) {
    const page = await createPage({ viewport, reducedMotion: "reduce" });
    try {
      await page.goto(new URL("/__byok-api__/tests/browser/compaction.html?locale=en-US#/settings", origin).href);
      const card = page.locator("section").filter({ has: page.getByText("Port settings", { exact: true }) }).last();
      await card.getByRole("button", { name: "Edit", exact: true }).click();
      const field = card.getByRole("spinbutton", { name: "Proxy port", exact: true });
      await field.waitFor();
      const old = await field.inputValue();
      const draft = String(Number(old) === 65535 ? 65534 : Number(old) + 1);
      await field.fill(draft);
      const text = await page.evaluate(rows => {
        const text = "Port update rejected by synthetic management service. " + Array.from({ length: rows }, (_, i) =>
          "Diagnostic " + (i + 1) + ": local listener validation failed because the configuration could not be written; check the management service and retry. ").join("") + "END OF DIAGNOSTICS";
        const original = window.fetch.bind(window);
        const state = window.__longToastFixture = { requests: [], text };
        window.fetch = (input, init) => {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
          if (url.pathname === "/__byok-api__/api/settings/ports" && init?.method === "PUT") {
            state.requests.push(JSON.parse(String(init.body)));
            return Promise.resolve(Response.json({ message: text }, { status: 503 }));
          }
          return original(input, init);
        };
        return text;
      }, rows);
      // Pause only the fixture's JS clock so slow test hosts cannot expire the
      // real timed message before measurement; Chromium still performs layout
      // and trusted wheel scrolling.
      await page.clock.install();
      await card.getByRole("button", { name: "Save", exact: true }).click();
      const status = page.getByRole("status").filter({ hasText: "END OF DIAGNOSTICS" });
      await status.waitFor();
      await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 35));

      const geometry = () => status.evaluate(el => {
        const r = el.getBoundingClientRect(), node = el.firstChild, range = document.createRange();
        const content = node.textContent;
        range.setStart(node, content.length - "END OF DIAGNOSTICS".length);
        range.setEnd(node, content.length);
        const end = range.getBoundingClientRect();
        const css = getComputedStyle(el);
        return { top: r.top, bottom: r.bottom, width: r.width, height: r.height, endTop: end.top,
          endBottom: end.bottom, view: innerHeight, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight, overflow: css.overflowY, text: el.textContent,
          selectable: css.userSelect, announcement: el.parentElement.getAttribute("aria-live") };
      });
      const before = await geometry();
      assert(before.text === text && before.selectable === "text" && before.announcement === "polite",
        "Preserve full selectable live diagnostic");
      const bounds = await status.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, Math.min(300, bounds.y + bounds.height / 2));
      await page.mouse.wheel(0, 4000);
      await page.clock.runFor(150);
      // Mouse.wheel is dispatched before the compositor necessarily commits a
      // scroll offset. Poll the real geometry, never set scrollTop ourselves.
      let after = await geometry();
      const deadline = Date.now() + 1800;
      while (long && mode !== "baseline"
        && (after.scrollTop === 0 || after.endBottom > after.bottom)
        && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        after = await geometry();
      }
      assert(after.text === text, "Scrolling must not truncate or rewrite the message");
      const reachable = after.bottom <= viewport.height && after.endBottom <= after.bottom && after.endTop >= after.top;
      if (long) {
        if (mode === "baseline") {
          assert(before.bottom > viewport.height && after.endBottom > viewport.height && after.scrollTop === 0,
            "Old long notification should demonstrate an unreachable suffix");
        } else {
          assert(before.bottom <= viewport.height - 15 && before.scrollHeight > before.clientHeight && before.scrollTop === 0,
            "Long notification stays fully within the available body and can scroll");
          assert(after.scrollTop > 0 && reachable, "A trusted wheel must expose the final diagnostic at the bottom");
        }
      } else {
        assert(reachable && before.scrollHeight === before.clientHeight && after.scrollTop === 0 && before.height === after.height,
          "Short messages remain fully visible without unnecessary scrolling");
      }
      const requests = await page.evaluate(() => window.__longToastFixture.requests);
      assert(requests.length === 1 && requests[0].proxy_port === Number(draft), "Only the intended rejected synthetic write");
      assert(await field.inputValue() === draft && await card.getByRole("button", { name: "Save", exact: true }).isVisible(),
        "The rejected save keeps the existing settings draft");
      await page.clock.runFor(2800);
      assert(await status.count() === 0, "The existing dismissal timer still removes the notification");
      observations.push({ viewport, chars: text.length, long, before: { ...before, text: undefined },
        after: { ...after, text: undefined }, reachable, requests: requests.length });
    } finally {
      await page.close();
    }
  }
  return { passed: true, observations, mode };
}
