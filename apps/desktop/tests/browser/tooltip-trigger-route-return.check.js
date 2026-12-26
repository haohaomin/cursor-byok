// Use the production demo's actual Settings field-help and Calls details
// tooltips. A hidden KeepAlive page must not return with a dangling description
// or prevent a fresh pointer movement on its still-mounted trigger.
async (_unused, { origin, createPage } = {}) => {
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use a loopback product demo");
  const cases = {}, observations = [];
  for (const [route, locale, viewport] of [
    ["/settings", "en-US", { width: 820, height: 558 }],
    ["/settings", "zh-CN", { width: 820, height: 558 }],
    ["/settings", "en-US", { width: 1440, height: 900 }],
    ["/settings", "zh-CN", { width: 1440, height: 900 }],
    ["/calls", "en-US", { width: 820, height: 558 }],
    ["/calls", "zh-CN", { width: 1440, height: 900 }],
  ]) {
    const page = await createPage({ locale, viewport });
    try {
      const previousRoute = route === "/calls" ? "/settings" : "/calls";
      await page.goto(origin + "/product-demo/demo/index.html?locale=" + locale + "&theme=default-dark#" + previousRoute);
      await page.getByRole("navigation").waitFor();
      await page.locator('nav a[href="#' + route + '"]').click();
      await page.waitForURL(url => url.hash === "#" + route);
      const anchor = route === "/calls"
        ? page.getByRole("button", { name: locale === "zh-CN" ? /^查看详情: .+ \(.+\)$/ : /^View details: .+ \(.+\)$/ }).first()
        : page.locator('label[class*="_field_"] > div[class*="_label_"] > div[class*="_hint_"]').first();
      await anchor.waitFor();
      await anchor.scrollIntoViewIfNeeded();
      const bounds = await anchor.boundingBox();
      assert(bounds, "Actual visible trigger");
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      const tip = page.getByRole("tooltip");
      await tip.waitFor();
      const priorId = await tip.getAttribute("id"), content = await tip.innerText();
      assert(priorId && content, "Real tooltip has its accessible ID and text");
      async function inspect(stage, active) {
        const overlay = await page.evaluate(({ priorId, stage }) => ({
          stage,
          hash: location.hash,
          oldTipPresent: !!document.getElementById(priorId),
          oldReferences: [...document.querySelectorAll("[aria-describedby]")].filter(node =>
            node.getAttribute("aria-describedby").split(/\s+/).includes(priorId)).length,
          tooltips: [...document.querySelectorAll('[role="tooltip"]')].map(node =>
            ({ id: node.id, text: node.textContent, visible: !!node.getClientRects().length && getComputedStyle(node).visibility === "visible" }))
        }), { priorId, stage });
        const description = active ? await anchor.evaluate(node => {
          const ids = (node.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
          return { ids, unresolved: ids.filter(id => !document.getElementById(id)) };
        }) : null;
        return { ...overlay, description };
      }
      const start = await inspect("hover", true);
      await page.goBack();
      await page.waitForURL(url => url.hash === "#" + previousRoute);
      await page.waitForTimeout(350);
      const gone = await inspect("Back", false);
      await page.goForward();
      await page.waitForURL(url => url.hash === "#" + route);
      await anchor.waitFor();
      await page.waitForTimeout(100);
      const returned = await inspect("Forward", true);
      // The returned route can have a different scroll position at minimum
      // window size. Re-expose the same trigger and verify the hit target,
      // then move directly inside it (do not force a mouseleave to reset it).
      await anchor.scrollIntoViewIfNeeded();
      const box = await anchor.boundingBox();
      const point = { x: box.x + box.width / 2 + 1, y: box.y + box.height / 2 + 1 };
      const hit = await anchor.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point);
      assert(hit, "Fresh movement must genuinely hit the returned trigger");
      await page.mouse.move(point.x, point.y);
      await page.waitForTimeout(350);
      const rehover = await inspect("new movement", true);
      const visibleTip = rehover.tooltips.find(t => t.visible && t.text === content);
      const recovered = !!visibleTip && rehover.description.ids.includes(visibleTip.id) && rehover.description.unresolved.length === 0;
      await page.mouse.move(1, 1);
      await page.waitForTimeout(350);
      const left = await inspect("pointer left", true);
      const key = route + " " + locale + " " + viewport.width;
      cases[key + ": original tooltip has a live relationship"] = start.description.ids.includes(priorId) && !start.description.unresolved.length;
      cases[key + ": hidden route leaves no visible tooltip"] = gone.tooltips.every(t => !t.visible);
      cases[key + ": returned trigger has no dangling tooltip reference"] = !returned.description.unresolved.length;
      cases[key + ": immediate fresh pointer movement shows same helpful text"] = recovered;
      cases[key + ": ordinary pointer departure clears tooltip and relationship"] =
        left.tooltips.every(t => !t.visible || t.text !== content) && !left.description.unresolved.length;
      observations.push({ route, locale, viewport, start, gone, returned, hit, rehover, left });
    } finally {
      await page.close();
    }
  }
  return { passed: Object.values(cases).every(Boolean), cases, observations };
}
