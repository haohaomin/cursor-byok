// Static prep; must be executed with the loopback-only browser harness.
// Actual call-detail UI, exclusively fictional image IDs and synthetic bytes.
// The arrow contract is on the gallery section, including its Retry button.
async page => {
  const origin = new URL(page.url()).origin;
  const base = "/__byok-api__/api/llm-calls/mock-call-001/images";
  const entry = new URL("/__byok-api__/tests/browser/aliases.html?locale=zh-CN#/calls", origin);
  const cases = [];
  const audit = [];
  const assert = (ok, text, detail) => { if (!ok) throw new Error(text + (detail === undefined ? "" : ": " + JSON.stringify(detail))); };
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const routeMatcher = url => url.pathname.startsWith(base + "/") || url.pathname === base + ".zip";
  let scenario;
  const routeImage = async route => {
    const url = new URL(route.request().url());
    const id = Number(url.pathname.slice(base.length + 1));
    if (url.origin !== origin || route.request().method() !== "GET" || !scenario?.ids.includes(id) ||
        url.pathname !== base + "/" + id || (url.search !== "" && url.search !== "?retry=1")) {
      audit.push({ denied: true, method: route.request().method(), path: url.pathname });
      return route.abort("blockedbyclient");
    }
    const request = { mode: scenario.mode, id, query: url.search };
    audit.push(request);
    // The original first image returns invalid bytes, not a real server error.
    // An explicitly retried first image, or any later image, decodes normally.
    const broken = id === scenario.ids[0] && !url.search;
    if (broken) return route.fulfill({ status: 200, contentType: "image/png", headers: { "cache-control": "no-store" }, body: "synthetic invalid image bytes" });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="' + (id % 2 ? "blue" : "orange") + '"/></svg>';
    return route.fulfill({ contentType: "image/svg+xml", headers: { "cache-control": "no-store" }, body: svg });
  };
  await page.route(routeMatcher, routeImage);
  try {
    for (const [i, mode] of ["retry-right", "retry-left", "next-button", "retry-enter", "single-image-arrow"].entries()) {
      const first = 710 + 10 * i;
      const ids = mode === "single-image-arrow" ? [first] : [first, first + 1, first + 2];
      scenario = { mode, ids };
      const url = new URL(entry.href); url.searchParams.set("mockFocusScenario", mode);
      await page.goto(url.href);
      await page.getByText("mock-call-001", { exact: true }).waitFor({ state: "attached" });
      await page.evaluate(({ base, ids }) => {
        const original = window.fetch.bind(window);
        const probe = window.previewFocusProbe = { listReads: 0, denied: [] };
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (method !== "GET" || url.origin !== location.origin || url.pathname === base + ".zip") {
            probe.denied.push([method, url.pathname]);
            return Promise.resolve(Response.json({ message: "Synthetic read-only fixture" }, { status: 405 }));
          }
          if (url.pathname === base) {
            probe.listReads++;
            return Promise.resolve(Response.json(ids));
          }
          return original(input, init);
        };
        location.hash = "/calls/mock-call-001";
      }, { base, ids });

      const tab = page.getByRole("tab", { name: "对话图片", exact: true });
      await tab.click();
      const gallery = page.getByRole("region", { name: "对话图片", exact: true });
      const retry = gallery.getByRole("button", { name: "重试", exact: true });
      const next = gallery.getByRole("button", { name: "下一张", exact: true });
      const previous = gallery.getByRole("button", { name: "上一张", exact: true });
      const img = gallery.getByRole("img", { name: "对话图片", exact: true });
      const alert = gallery.getByRole("alert");
      const at = index => gallery.getByText(index + " / " + ids.length, { exact: true });
      const focused = locator => locator.evaluate(el => el === document.activeElement);
      const focus = () => gallery.evaluate(el => ({ tag: document.activeElement?.tagName, inside: el.contains(document.activeElement), stage: document.activeElement === el.querySelector("img")?.parentElement }));
      const decodedAt = async (index, retried = false) => {
        await at(index).waitFor();
        await img.waitFor();
        await img.evaluate(el => el.decode());
        await alert.waitFor({ state: "hidden" });
        const received = await img.evaluate(el => new URL(el.currentSrc).pathname + new URL(el.currentSrc).search);
        assert(received === base + "/" + ids[index - 1] + (retried ? "?retry=1" : ""), "Wrong image bytes for selected index", received);
      };
      await alert.waitFor(); await retry.waitFor(); await at(1).waitFor();
      // No script-driven focus correction. Reach controls with Tab from the
      // chosen tab and do the actions with the real browser keyboard.
      await tab.focus();
      await page.keyboard.press("Tab");
      if (ids.length === 3) {
        assert(await focused(previous), "First enabled gallery control should be Previous");
        await page.keyboard.press("Tab");
        assert(await focused(next), "Second gallery control should be Next");
        if (mode !== "next-button") await page.keyboard.press("Tab");
      }
      if (mode !== "next-button") assert(await focused(retry), "Retry should be sequentially reachable");
      const observations = {};
      if (mode === "retry-right" || mode === "retry-left") {
        const right = mode === "retry-right";
        const key = right ? "ArrowRight" : "ArrowLeft";
        await page.keyboard.press(key);
        await decodedAt(right ? 2 : 3);
        await frame();
        observations.afterFirst = await focus();
        // Baseline can be red here: record actual result rather than time out.
        await page.keyboard.press(key);
        await frame();
        observations.continuous = await at(right ? 3 : 2).isVisible();
        if (observations.continuous) await decodedAt(right ? 3 : 2);
        observations.afterSecond = await focus();
      } else if (mode === "next-button") {
        await page.keyboard.press("Enter");
        await decodedAt(2);
        observations.nextRetained = await focused(next);
        await page.keyboard.press("ArrowRight");
        await decodedAt(3);
        observations.continuous = await focused(next);
      } else if (mode === "retry-enter") {
        await page.keyboard.press("Enter");
        await decodedAt(1, true);
        observations.enterStage = await img.evaluate(el => el.parentElement === document.activeElement);
        await page.keyboard.press("ArrowRight"); await decodedAt(2);
        observations.stageRetained = await img.evaluate(el => el.parentElement === document.activeElement);
      } else {
        assert(await previous.isDisabled() && await next.isDisabled(), "Single-image arrows should be disabled");
        await page.keyboard.press("ArrowRight"); await frame();
        observations.stillRetry = await focused(retry) && await at(1).isVisible() && await alert.isVisible();
        await page.keyboard.press("Enter"); await decodedAt(1, true);
        observations.singleRecovery = await img.evaluate(el => el.parentElement === document.activeElement);
      }
      const boundary = await page.evaluate(() => window.previewFocusProbe);
      const selectedTab = await tab.getAttribute("aria-selected");
      assert(boundary.listReads === 1 && boundary.denied.length === 0 && selectedTab === "true", "Read-only fixture or route boundary violated", boundary);
      const passed = mode.startsWith("retry-") && mode !== "retry-enter"
        ? observations.afterFirst.inside && observations.afterFirst.stage && observations.continuous && observations.afterSecond.inside && observations.afterSecond.stage
        : Object.values(observations).every(Boolean);
      cases.push({ mode, passed, observations, boundary, imageRequests: audit.filter(r => r.mode === mode) });
    }
  } finally { await page.unroute(routeMatcher, routeImage); }
  assert(!audit.some(r => r.denied), "Unexpected image or archive request", audit.filter(r => r.denied));
  return { passed: cases.every(c => c.passed), cases, boundary: "Only synthetic GETs/bytes; no actual call data, archive, account or provider operation" };
}
