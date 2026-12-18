async (_unused, { origin, mode = "candidate", createPage }) => {
  // Real model-group list, with fabricated read-only catalog and metrics fixture.
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const prefix = "Staging fallback evaluation pool for assistant benchmarking and rollout to internal workspaces | zone ";
  const cases = [
    { kind: "north", name: prefix + "North", distinctiveAt: prefix.length },
    { kind: "south", name: prefix + "South", distinctiveAt: prefix.length },
    { kind: "unbroken", name: "W".repeat(116) + "Only", distinctiveAt: 116 },
    { kind: "short", name: "Fixture quick", distinctiveAt: 0 },
  ];
  const statsText = "累计 1 次调用 · 2 次上游尝试 · 1 次模型切换 · 1 次成功 · 0 次未完成";
  check(cases.every(x => x.name.length <= 128), "Fixture must respect the model-group name limit");
  const page = await createPage({ locale: "zh-CN" });
  const catalogPath = "/__byok-api__/api/aliases";
  const host = new URL(origin);
  check(host.protocol === "http:" && host.hostname === "127.0.0.1", "Expected the inert loopback fixture");
  const aliases = cases.map(({ name }, index) => ({
    id: "alias:visual-" + index, display_name: name, description: "", enabled: false, sticky: true,
    return_mode: "new_sessions", targets: [], sort_order: index, created_at_ms: 1, updated_at_ms: 1,
  }));
  const traffic = { catalog: 0, metrics: 0, settings: 0, forbidden: 0 };
  const replies = {
    [catalogPath]: ["catalog", aliases],
    [catalogPath + "/metrics"]: ["metrics", aliases.map(({ id }) => ({
      alias_id: id, calls: 1, attempts: 2, switches: 1, succeeded: 1, running: 0, failed: 0,
    }))],
    [catalogPath + "/settings"]: ["settings", {
      rate_limit_seconds: 30, transient_seconds: 30, authorization_seconds: 600,
      connect_timeout_seconds: 30, first_token_timeout_seconds: 30,
    }],
  };
  await page.route(url => url.origin === host.origin && url.pathname.startsWith(catalogPath), async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== "GET" || url.search || !Object.hasOwn(replies, url.pathname)) {
      traffic.forbidden++;
      return route.abort();
    }
    const [key, json] = replies[url.pathname];
    traffic[key]++;
    return route.fulfill({ json });
  });
  await page.addInitScript(() => {
    const audit = { activation: 0, trustedTabs: 0 };
    Object.defineProperty(window, "aliasNameLayoutAudit", { value: audit });
    document.addEventListener("click", () => audit.activation++, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Tab" && event.isTrusted) audit.trustedTabs++;
    }, true);
  });
  try {
    await page.goto(new URL("/__byok-api__/#/model-groups", origin).href);
    await page.locator('html[lang="zh-CN"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const results = [];
    for (const width of [720, 880, 1140, 1600]) {
      await page.setViewportSize({ width, height: 870 });
      for (const fixture of cases) {
        const title = page.getByText(fixture.name, { exact: true });
        await title.waitFor();
        await title.scrollIntoViewIfNeeded();
        await title.locator("../..").getByText(statsText, { exact: true }).waitFor();
        await flush();
        const m = await title.evaluate((el, { distinctiveAt, statsText }) => {
          const row = el.parentElement;
          const card = row.parentElement.parentElement;
          const titleRect = el.getBoundingClientRect(), rowRect = row.getBoundingClientRect(), cardRect = card.getBoundingClientRect();
          const style = getComputedStyle(el);
          const range = document.createRange();
          range.selectNodeContents(el);
          const lines = [...range.getClientRects()];
          const tail = document.createRange();
          tail.setStart(el.firstChild, distinctiveAt);
          tail.setEnd(el.firstChild, distinctiveAt + 1);
          const suffix = tail.getBoundingClientRect();
          const stats = [...card.querySelectorAll("p")].find(e => e.textContent === statsText);
          const sr = stats?.getBoundingClientRect();
          const clipped = style.overflowX === "hidden" || style.overflowX === "clip";
          const visibleLines = clipped ? lines.map(text => ({
            left: Math.max(text.left, titleRect.left), right: Math.min(text.right, titleRect.right),
            top: Math.max(text.top, titleRect.top), bottom: Math.min(text.bottom, titleRect.bottom),
          })) : lines;
          const overlap = (a,b) => Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))
            * Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
          const buttons = [...row.querySelectorAll("button:not(:disabled)")].map(b => {
            const rect = b.getBoundingClientRect();
            return { hit: b.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
              label: b.getAttribute("aria-label") ?? b.textContent.trim(), width: rect.width, height: rect.height,
              overlap: Math.max(0, ...visibleLines.map(text=>overlap(text,rect))) };
          });
          return {
            name: el.textContent, titleStop: el.tabIndex >= 0, lines: new Set(lines.map(r=>Math.round(r.top))).size,
            rowHeight: rowRect.height, textClipped: el.scrollWidth > el.clientWidth + 1 && clipped,
            suffixInside: suffix.right <= titleRect.right + 1,
            spillPixels: Math.max(0,...lines.map(l=>l.right-titleRect.right)),
            statsText: stats?.textContent ?? null, statsSeparated: Boolean(sr && sr.top >= rowRect.bottom - 1
              && sr.bottom <= cardRect.bottom+1 && sr.right<=cardRect.right+1), buttons,
          };
        }, { distinctiveAt: fixture.distinctiveAt, statsText });
        check(m.name === fixture.name && !m.titleStop, "Existing title changed or added a focus stop");
        check(m.statsText === statsText && m.statsSeparated, "Sibling metrics must be unchanged and below the heading row");
        check(m.buttons.length > 0 && m.buttons.every(b=>b.hit && b.label && b.overlap === 0),
          "Existing operation buttons must remain physically hit-testable with no visible text overlap");
        check(fixture.kind !== "short" || m.lines === 1, "Short label should stay on one line");
        results.push({ width, kind: fixture.kind, pass: !m.textClipped && m.suffixInside && m.spillPixels <= 1, ...m });
      }
    }
    await page.setViewportSize({ width: 880, height: 870 });
    for (const fixture of cases.slice(0,2)) {
      const title = page.getByText(fixture.name, { exact: true });
      await title.scrollIntoViewIfNeeded();
      const edit = title.locator("..").getByRole("button", { name: "编辑", exact: true });
      check(await title.locator("..").getByRole("button", { name: "测试", exact: true }).isDisabled(), "No synthetic group can start a test");
      await edit.focus();
      await page.keyboard.press("Tab");
      check(await edit.evaluate(el=>document.activeElement!==el && el.parentElement.contains(document.activeElement)),
        "Tab must still reach the next existing control in the same row");
      await page.keyboard.press("Shift+Tab");
      check(await edit.evaluate(el=>document.activeElement===el),"Shift+Tab must restore the same existing button");
    }
    const audit = await page.evaluate(() => ({...window.aliasNameLayoutAudit}));
    check(traffic.forbidden === 0 && traffic.catalog > 0 && traffic.metrics > 0 && traffic.settings > 0
      && audit.activation === 0 && audit.trustedTabs === 4, "Only fake directory/stats/settings reads and native focus are allowed");
    check(await page.getByRole("dialog").count() === 0 && await page.getByRole("alertdialog").count() === 0,
      "No action or dialog was activated");
    const matching = results.filter(r=>r.pass).length;
    return { passed: matching === (mode === "candidate" ? 16 : 6), matching, total: results.length, results,
      keyboardUnchanged: true, traffic, audit };
  } finally {
    await page.close();
  }
}
