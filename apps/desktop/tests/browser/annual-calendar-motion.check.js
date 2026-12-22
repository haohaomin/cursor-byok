// Run against a locally built product demo (no real call data or provider required).
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.setViewportSize({ width: 1100, height: 1300 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url.href);
  const chart = page.getByRole("img", { name: "过去一年的 Token 用量日历" });
  await chart.waitFor();
  await chart.scrollIntoViewIfNeeded();
  const canvas = chart.locator("canvas").first();
  await canvas.waitFor();
  await canvas.evaluate(c => new Promise(resolve => {
    const t = performance.now();
    function settled(now) { if (c.width && now - t > 280) resolve(); else requestAnimationFrame(settled); }
    requestAnimationFrame(settled);
  }));
  const resize = async width => canvas.evaluate(async (initialCanvas, width) => {
    const chart = initialCanvas.closest('[role="img"]');
    const scroller = chart.parentElement;
    const dpr = initialCanvas.width / chart.getBoundingClientRect().width;
    scroller.style.width = width + "px";
    // Observe the actual resulting pixels, not React options or CSS property values.
    const seen = new Set();
    let settledSignature = "", active = false;
    const start = performance.now();
    await new Promise(resolve => {
      function frame(now) {
        const c = chart.querySelector("canvas");
        if (c && Math.abs(c.width - width * dpr) <= 1) {
          const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
          let hash = 2166136261, nonempty = 0;
          for (let i = 0; i < data.length; i += 4) {
            hash = Math.imul(hash ^ data[i + 3], 16777619);
            if (data[i + 3] !== 0) nonempty++;
          }
          if (nonempty) { active = true; seen.add(hash); settledSignature = String(hash); }
        }
        if (now - start >= 440) resolve(); else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    if (!active) throw new Error("Never saw resized calendar pixels at " + width);
    return { distinctPaints: seen.size, settledSignature };
  }, width);
  const reduced = await resize(560);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const normal = await resize(730);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const liveReduced = await resize(560);
  if (reduced.distinctPaints !== 1 || liveReduced.distinctPaints !== 1 || normal.distinctPaints < 2 ||
      reduced.settledSignature !== liveReduced.settledSignature)
    throw new Error("Unexpected calendar transitions: " + JSON.stringify({ reduced, normal, liveReduced }));
  return { passed: true, reduced, normal, liveReduced };
}
