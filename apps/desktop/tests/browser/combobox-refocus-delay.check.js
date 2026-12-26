// Exercise the real model directory input. Clock controls the existing blur
// delay, but the focus transitions themselves are trusted browser keyboard events.
async page => {
  await page.goto(new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor", page.url()).href);
  await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
  await page.evaluate(() => {
    const previous = window.fetch;
    const fixture = window.refocusFixture = { queries: 0, writes: 0, events: [] };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? "GET";
      if (url.pathname === "/__byok-api__/api/models/discover") {
        fixture.queries++;
        return Promise.resolve(Response.json({ models: ["fixture-A", "fixture-B"] }));
      }
      if (url.pathname.startsWith("/__byok-api__/api/models") && method !== "GET") {
        fixture.writes++;
        return Promise.resolve(Response.json({ message: "Synthetic fixture blocks writes" }, { status: 400 }));
      }
      return previous(input, init);
    };
  });
  await page.getByRole("button", { name: "添加模型", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "添加模型", exact: true });
  await dialog.getByPlaceholder("https://api.openai.com", { exact: true }).fill("https://combobox-fixture.invalid");
  await dialog.getByPlaceholder("sk-xxxxxx", { exact: true }).fill("inert-synthetic-placeholder");
  await dialog.getByRole("button", { name: "获取模型", exact: true }).click();
  const input = dialog.getByPlaceholder("gpt-5", { exact: true });
  const option = name => page.getByRole("option", { name, exact: true });
  await option("fixture-A").waitFor();
  await input.fill("fixture");

  const read = () => input.evaluate(element => ({
    focused: element === document.activeElement, expanded: element.getAttribute("aria-expanded"), value: element.value,
  }));
  const expectedOpen = state => state.focused && state.expanded === "true" && state.value === "fixture";
  const results = [];
  await input.evaluate(element => {
    for (const name of ["focus", "blur"]) {
      element.addEventListener(name, event => window.refocusFixture.events.push({
        name, at: performance.now(), trusted: event.isTrusted,
      }));
    }
  });
  await page.clock.install({ time: Date.now() });
  await page.clock.pauseAt(Date.now() + 750);

  try {
    for (const elapsed of [20, 50, 90]) {
      await input.fill("unmatched-fixture");
      await input.fill("fixture");
      await page.clock.runFor(30);
      if (!expectedOpen(await read())) throw new Error("Expected focused directory before leaving");
      await page.keyboard.press("Tab");
      const left = await read();
      await page.clock.runFor(elapsed);
      await page.keyboard.press("Shift+Tab");
      const immediate = await read();
      const events = await page.evaluate(() => window.refocusFixture.events.slice(-2));
      if (left.focused || !expectedOpen(immediate) || !events.every(e => e.trusted) ||
          events[0]?.name !== "blur" || events[1]?.name !== "focus" || events[1].at - events[0].at >= 100) {
        throw new Error("Trusted focus round-trip must finish before old timeout: " + JSON.stringify({ left, immediate, events }));
      }
      await page.clock.runFor(150);
      const settled = await read();
      results.push({ elapsed, measured: events[1].at - events[0].at, passed: expectedOpen(settled), settled });
    }

    await input.fill("unmatched-fixture");
    await input.fill("fixture");
    await page.clock.runFor(30);
    await page.keyboard.press("Tab");
    await page.clock.runFor(50);
    const grace = await read();
    await page.clock.runFor(100);
    const closed = await read();
    await page.keyboard.press("Shift+Tab");
    await page.clock.runFor(150);
    const reopened = await read();
    const normalDeparture = !grace.focused && grace.expanded === "true" &&
      !closed.focused && closed.expanded === "false" && expectedOpen(reopened);

    await page.keyboard.press("Escape");
    const escape = await read();
    const normalEscape = escape.focused && escape.expanded === "false" && escape.value === "fixture" && await dialog.isVisible();
    await page.clock.resume();

    // Pointer selection still works when the old blur grace is no longer active.
    await input.fill("unmatched-fixture");
    await input.fill("fixture");
    await option("fixture-B").click();
    const chosen = await read();
    const pointerSelection = chosen.focused && chosen.expanded === "false" && chosen.value === "fixture-B";
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    const fixture = await page.evaluate(() => window.refocusFixture);
    return {
      passed: results.every(r => r.passed) && normalDeparture && normalEscape && pointerSelection &&
        fixture.queries === 1 && fixture.writes === 0,
      results, normalDeparture, normalEscape, pointerSelection, queries: fixture.queries, writes: fixture.writes,
      boundary: "trusted keyboard/mouse focus transitions with controlled timer, synthetic directory only, no real provider/save",
    };
  } finally { await page.clock.resume(); }
}
