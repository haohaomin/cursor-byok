// Real production navigation at a short viewport; all management responses
// are synthetic. The visual counterfactual changes only a fixture DOM style.
async (page, { origin, mode = "candidate", theme = "default-dark" }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected), label + ": " + JSON.stringify(actual));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Use an isolated loopback fixture");
  check(["default-dark", "default-light"].includes(theme), "Fixture theme");
  const apiRoot = "/__byok-api__/api";
  const unexpected = [], errors = [];
  const safeReads = {
    "/models": [], "/aliases": [], "/aliases/settings": {}, "/aliases/metrics": [],
    "/overview": { metrics: {}, model_usage: [], token_usage_series: [], token_usage_granularity: "day" },
    "/settings/observability": { detailed: false }, "/settings/ports": { proxy_port: 32000, service_port: 32001 },
    "/settings/token-pricing": { global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 }, models: [] },
    "/harness/cursor/status": { settings_applied: false },
    "/plugins/runtime": { state: "unsupported" }, "/plugins": [],
    "/channels": { channels: [], selection: { mode: "all" } }, "/llm-calls": [],
  };
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("cursor-byok.locale", "zh-CN"));
  await page.route("**/__byok-api__/api/**", route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    check(url.origin === origin, "Management responses remain on the fixture origin");
    const path = url.pathname.slice(apiRoot.length);
    if (path === "/settings/theme.js" && method === "GET") {
      return route.fulfill({ contentType: "text/javascript", body: 'document.documentElement.dataset.themePreference=' + JSON.stringify(theme) + ';' });
    }
    if (method === "GET" && Object.hasOwn(safeReads, path)) return route.fulfill({ json: safeReads[path] });
    unexpected.push([method, req.url()]); return route.abort();
  });
  await page.setViewportSize({ width: 620, height: 180 });
  const initial = origin + "/__byok-api__/#/calls";
  await page.goto(initial);
  const navigation = page.getByRole("navigation", { name: "主菜单" });
  const host = navigation.locator(".scroll-shadow-bottom");
  const tutorial = navigation.getByRole("button", { name: /使用教程/ });
  await host.waitFor();
  const read = () => host.evaluate(el => {
    const viewport = [...el.querySelectorAll("div")].find(node =>
      getComputedStyle(node).overflowY === "auto" && node.clientHeight > 0);
    if (!viewport) throw Error("Missing real navigation scroll viewport");
    const css = getComputedStyle(el);
    return { top: viewport.scrollTop, height: viewport.clientHeight, content: viewport.scrollHeight,
      mask: css.maskImage, below: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
      fade: parseFloat(css.getPropertyValue("--scroll-shadow-bottom-size")) };
  });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const start = await read();
  check(start.top === 0 && start.below > 100, "Short fixture must actually overflow");
  check(start.mask !== "none", "Keep the fade when there is more content below");
  const navRect = await navigation.boundingBox();
  check(navRect, "Real navigation bounds");
  await page.mouse.move(navRect.x + navRect.width / 2, navRect.y + navRect.height / 2);
  await page.mouse.wheel(0, 80);
  await frames();
  const mid = await read();
  check(mid.top > 0 && mid.below > 80, "A smaller trusted wheel produced an intermediate scroll position");
  check(mid.mask !== "none", "Keep telling the user about more menu entries while mid-scroll");
  await page.mouse.wheel(0, 2500);
  await frames();
  // Read before the 140ms scroll-idle timeout. The boundary itself must
  // publish immediately, even during an existing scrolling gesture.
  const atBoundary = await read();
  if (mode === "candidate") same(atBoundary.mask, "none", "The fade must turn off immediately at the bottom");
  await page.mouse.wheel(0, -50);
  await frames();
  const awayFromEnd = await read();
  check(awayFromEnd.below > 20 && awayFromEnd.mask !== "none", "Re-enable the hint immediately when scrolling away");
  await page.mouse.wheel(0, 100);
  await frames();
  await page.waitForTimeout(220);
  const end = await read();
  check(end.top > 100 && end.below < 1.5, "Trusted wheel reached the true scroll bottom");
  await page.mouse.move(500, 80);
  await page.keyboard.press("Tab"); // ensure actual keyboard modality for the focused control
  await tutorial.focus();
  await frames();
  await page.evaluate(() => document.fonts.ready);
  // The custom scrollbar has a short opacity transition after pointer exit.
  await page.waitForTimeout(180);
  check(await tutorial.evaluate(el => el.matches(":focus-visible")), "The final navigation button has keyboard focus");
  const focused = await read();
  check(focused.below < 1.5, "The focus must still be at the scrolling bottom");
  if (mode === "candidate") same(focused.mask, "none", "Keyboard focus must not reactivate the stale mask");
  const hostBox = await host.boundingBox(), buttonBox = await tutorial.boundingBox();
  check(hostBox && buttonBox, "Measure the final control and its mask");
  check(buttonBox.y + buttonBox.height > hostBox.y + hostBox.height - end.fade, "The final actionable button intersects the gradient band");
  const clip = {
    x: Math.ceil(buttonBox.x), y: Math.ceil(Math.max(buttonBox.y, hostBox.y)),
    width: Math.floor(buttonBox.width) - 2,
    height: Math.floor(Math.min(buttonBox.y + buttonBox.height, hostBox.y + hostBox.height) - Math.ceil(Math.max(buttonBox.y, hostBox.y))),
  };
  check(clip.width > 20 && clip.height > 10, "Visible final-button pixels");
  const stableScreenshot = async () => {
    let previous = await page.screenshot({ clip, animations: "disabled" });
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(35);
      const next = await page.screenshot({ clip, animations: "disabled" });
      if (previous.equals(next)) return next;
      previous = next;
    }
    throw Error("Final button pixels did not stabilize in the browser fixture");
  };
  const before = await stableScreenshot();
  const style = await host.evaluate(el => {
    const prior = el.getAttribute("style");
    el.style.setProperty("mask-image", "none");
    return prior;
  });
  await frames();
  const noMask = await stableScreenshot();
  await host.evaluate((el, prior) => el.setAttribute("style", prior ?? ""), style);
  await frames();
  const paintedDifference = !before.equals(noMask);
  if (mode === "baseline") {
    check(end.mask !== "none", "Old navigation kept a bottom mask at the true end");
    check(paintedDifference, "Old mask must actually change final button pixels");
  } else {
    same(end.mask, "none", "Final button must not be faded at the bottom");
    same(paintedDifference, false, "Disabling an already-inactive mask cannot change the button pixels");
  }
  await page.mouse.move(navRect.x + navRect.width / 2, navRect.y + navRect.height / 2);
  await page.mouse.wheel(0, -2500);
  await frames();
  await page.waitForTimeout(220);
  const again = await read();
  same(again.top, 0, "Scroll up to the start");
  check(again.mask !== "none", "The overflow hint returns");
  await page.setViewportSize({ width: 820, height: 558 });
  await page.waitForTimeout(220);
  const tall = await read();
  check(tall.below < 1.5, "The larger viewport fits the menu");
  if (mode === "candidate") same(tall.mask, "none", "No fade in a non-overflowing menu");
  else check(tall.mask !== "none", "Old non-overflowing viewport also retained a mask");
  same(page.url(), initial, "No navigation or external interaction occurred");
  same(unexpected, [], "Unexpected management activity");
  same(errors, [], "No browser errors");
  same(await page.getByRole("alertdialog").count(), 0, "No tutorial action was activated");
  return { passed: true, mode, theme, start, mid, atBoundary, awayFromEnd, end, focused, tall, paintedDifference };
}
