// Actual call image tab with a transient synthetic list-read failure.
async page => {
  const initial = new URL("/__byok-api__/tests/browser/aliases.html#/calls", page.url());
  const message = "Synthetic image list failure\nDiagnostic:" + "0123456789abcdef".repeat(16);
  const callId = "mock-call-001";
  const endpoint = "/__byok-api__/api/llm-calls/" + callId + "/images";
  await page.route("**/api/llm-calls/mock-call-001/images/*", route => {
    if (route.request().method() !== "GET" || new URL(route.request().url()).origin !== initial.origin) throw new Error("Unexpected image request");
    return route.fulfill({ contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="blue"/></svg>' });
  });
  await page.goto(initial.href);
  await page.getByText(callId, { exact: true }).waitFor({ state: "attached" });
  await page.evaluate(({ message, endpoint }) => {
    const original = window.fetch.bind(window);
    window.galleryProbe = { reads: 0, release: null };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname !== endpoint) return original(input, init);
      if ((init?.method ?? "GET") !== "GET") throw new Error("Only image-list fixture reads are allowed");
      if (++window.galleryProbe.reads === 1) return Promise.resolve(Response.json({ message }, { status: 503 }));
      return new Promise(resolve => { window.galleryProbe.release = ok => { window.galleryProbe.release = null; resolve(ok ? Response.json([1, 2]) : Response.json({ message }, { status: 503 })); }; });
    };
    location.hash = "/calls/mock-call-001";
  }, { message, endpoint });
  const tab = page.getByRole("tab", { name: "对话图片", exact: true });
  await tab.click();
  const region = page.getByRole("region", { name: "对话图片", exact: true });
  const alert = region.getByRole("alert");
  await alert.waitFor();
  await page.setViewportSize({ width: 390, height: 558 });
  const geometry = await alert.evaluate(element => {
    const bounds = element.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(element);
    return { exact: element.textContent, overflow: Math.ceil(Math.max(0, ...Array.from(range.getClientRects()).map(line => line.right - bounds.right))) };
  });
  const retry = region.getByRole("button", { name: "重试", exact: true });
  // The list endpoint is now recoverable. Ordinary focus/visibility events
  // do not offer this failed tab automatic recovery.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const beforeRetry = await page.evaluate(() => window.galleryProbe.reads);
  const hasRetry = await retry.isVisible();
  let focusedLoading = false, recovered = false;
  if (hasRetry) {
    await region.focus();
    await page.keyboard.press("Tab");
    if (!await retry.evaluate(node => node === document.activeElement)) throw new Error("Retry not reachable from static error region");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => typeof window.galleryProbe.release === "function");
    focusedLoading = await region.evaluate(node => node === document.activeElement);
    await page.evaluate(() => window.galleryProbe.release(false));
    await alert.waitFor();
    await page.keyboard.press("Tab");
    if (!await retry.evaluate(node => node === document.activeElement)) throw new Error("Repeated failure lost retry focus");
    // Two activation handlers in the same turn must still start one read.
    await retry.evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(() => typeof window.galleryProbe.release === "function");
    await page.evaluate(() => window.galleryProbe.release(true));
    await region.getByText("1 / 2", { exact: true }).waitFor();
    await region.getByRole("img", { name: "对话图片", exact: true }).evaluate(img => img.decode());
    recovered = await tab.getAttribute("aria-selected") === "true" && await alert.count() === 0;
    await page.keyboard.press("Tab");
    recovered &&= await region.getByRole("button", { name: "上一张", exact: true }).evaluate(node => node === document.activeElement);
  }
  const reads = await page.evaluate(() => window.galleryProbe.reads);
  if (geometry.exact !== message || geometry.overflow > 1 || !hasRetry || !focusedLoading || !recovered || beforeRetry !== 1 || reads !== 3) {
    throw new Error("Image list error recovery unavailable: " + JSON.stringify({ geometry, hasRetry, focusedLoading, recovered, beforeRetry, reads }));
  }
  return { passed: true, geometry, focusedLoading, recovered, beforeRetry, reads };
}
