// Single saved image; the first bytes request fails and the next would decode.
async page => {
  const fixture = new URL("/__byok-api__/tests/browser/aliases.html#/calls", page.url());
  const callId = "mock-call-001", imageId = 17;
  const metadata = "/__byok-api__/api/llm-calls/" + callId + "/images";
  const requests = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="blue"/></svg>';
  await page.route("**/api/llm-calls/mock-call-001/images/17*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin || route.request().method() !== "GET") throw new Error("Fixture only permits read of one image");
    requests.push(url.pathname + url.search);
    if (requests.length === 1) return route.fulfill({ status: 503, headers: { "cache-control": "max-age=3600" }, body: "Synthetic transient preview failure" });
    return route.fulfill({ contentType: "image/svg+xml", body: svg });
  });
  await page.goto(fixture.href);
  await page.getByText(callId, { exact: true }).waitFor({ state: "attached" });
  await page.evaluate(({ metadata, imageId }) => {
    const prior = window.fetch.bind(window);
    window.previewListReads = 0;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname !== metadata) return prior(input, init);
      if ((init?.method ?? "GET") !== "GET") throw new Error("Only synthetic metadata GET allowed");
      window.previewListReads++;
      return Promise.resolve(Response.json([imageId]));
    };
    location.hash = "/calls/mock-call-001";
  }, { metadata, imageId });
  const tab = page.getByRole("tab", { name: "对话图片", exact: true });
  await tab.click();
  const region = page.getByRole("region", { name: "对话图片", exact: true });
  const alert = region.getByRole("alert");
  await alert.waitFor();
  const navDisabled = await region.getByRole("button", { name: "上一张", exact: true }).isDisabled()
    && await region.getByRole("button", { name: "下一张", exact: true }).isDisabled();
  const retry = region.getByRole("button", { name: "重试", exact: true });
  const hasRetry = await retry.isVisible();
  let recovered = false, focusPreserved = false;
  if (hasRetry) {
    await tab.focus();
    await page.keyboard.press("Tab");
    if (!await retry.evaluate(node => node === document.activeElement)) throw new Error("Preview Retry not sequentially reachable");
    await page.keyboard.press("Enter");
    const img = region.getByRole("img", { name: "对话图片", exact: true });
    await img.waitFor();
    await img.evaluate(node => node.decode());
    focusPreserved = await img.evaluate(node => node.parentElement === document.activeElement);
    recovered = await alert.count() === 0 && await region.getByText("1 / 1", { exact: true }).isVisible();
  }
  const listReads = await page.evaluate(() => window.previewListReads);
  if (!navDisabled || !hasRetry || !recovered || !focusPreserved || listReads !== 1 || requests.length !== 2 || requests[1] !== metadata + "/" + imageId + "?retry=1") {
    throw new Error("Image preview needs full gallery reopening: " + JSON.stringify({ hasRetry, navDisabled, recovered, focusPreserved, listReads, requests }));
  }
  return { passed: true, recovered, focusPreserved, listReads, requests };
}
