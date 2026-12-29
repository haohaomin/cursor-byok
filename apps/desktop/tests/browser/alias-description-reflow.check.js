async (_unused, { origin, mode = "candidate", createPage }) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const host = new URL(origin);
  check(host.protocol === "http:" && host.hostname === "127.0.0.1", "Synthetic loopback fixture only");
  const checksum64 = "C4A8EF13".repeat(8), checksum128 = "DA71B0C3".repeat(16);
  const cases = [
    { kind: "short", name: "Fixture short note", description: "Draft reviewed." },
    { kind: "words", name: "Fixture normal note", description: "Ordinary project review details with short words. This is a longer readable note and the final review is complete." },
    { kind: "checksum64", name: "Fixture checksum note", description: "Artifact SHA-256 " + checksum64 + " confirmed.", token: checksum64 },
    { kind: "checksum128", name: "Fixture mixed note", description: "本地构建记录 SHA-512 " + checksum128 + " 校验完成", token: checksum128 },
  ];
  const statsText = "累计 1 次调用 · 2 次上游尝试 · 1 次模型切换 · 1 次成功 · 0 次未完成";
  const aliases = cases.map((f, index) => ({
    id: "alias:note-fixture-" + index, display_name: f.name, description: f.description,
    enabled: false, sticky: true, return_mode: "new_sessions", targets: [],
    sort_order: index, created_at_ms: 1, updated_at_ms: 1,
  }));
  const traffic = { catalog: 0, metrics: 0, settings: 0, forbidden: 0, nonGet: 0, external: 0 };
  const replies = {
    "/api/aliases": ["catalog", aliases],
    "/api/aliases/metrics": ["metrics", aliases.map(({ id }) => ({
      alias_id: id, calls: 1, attempts: 2, switches: 1, succeeded: 1, running: 0, failed: 0,
    }))],
    "/api/aliases/settings": ["settings", {
      rate_limit_seconds: 30, transient_seconds: 30, authorization_seconds: 600,
      connect_timeout_seconds: 30, first_token_timeout_seconds: 30,
    }],
  };
  const page = await createPage({ locale: "zh-CN" });
  page.on("request", req => {
    if (req.method() !== "GET") traffic.nonGet++;
    if (new URL(req.url()).origin !== host.origin) traffic.external++;
  });
  await page.route(url => url.origin === host.origin && /^\/(?:__byok-api__\/)?api\/aliases(?:\/|$)/.test(url.pathname), async route => {
    const req = route.request(), url = new URL(req.url());
    const path = url.pathname.replace(/^\/__byok-api__/, "");
    if (req.method() !== "GET" || url.search || !Object.hasOwn(replies, path)) {
      traffic.forbidden++;
      return route.abort();
    }
    const [key, json] = replies[path];
    traffic[key]++;
    return route.fulfill({ json });
  });
  await page.addInitScript(() => {
    const audit = { activation: 0, submits: 0 };
    Object.defineProperty(window, "aliasDescriptionLayoutAudit", { value: audit });
    document.addEventListener("click", () => audit.activation++, true);
    document.addEventListener("submit", () => audit.submits++, true);
  });
  try {
    await page.goto(new URL("/__byok-api__/#/model-groups", origin).href);
    await page.locator('html[lang="zh-CN"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const results = [];
    for (const width of [720, 880, 1140, 1600]) {
      await page.setViewportSize({ width, height: 870 });
      for (const f of cases) {
        const title = page.getByText(f.name, { exact: true });
        await title.waitFor();
        await title.scrollIntoViewIfNeeded();
        const holder = title.locator("../..");
        const note = holder.getByText(f.description, { exact: true });
        await note.waitFor();
        await holder.getByText(statsText, { exact: true }).waitFor();
        await flush();
        const m = await note.evaluate((el, { f, statsText }) => {
          const holder = el.parentElement, card = holder.parentElement, row = holder.firstElementChild;
          const title = row.querySelector("strong"), rect = card.getBoundingClientRect();
          const stats = [...holder.querySelectorAll("p")].find(p => p.textContent === statsText), sr = stats?.getBoundingClientRect();
          const range = document.createRange(); range.selectNodeContents(el);
          const textRects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
          let clipLeft = 0, clipRight = innerWidth, viewport = null;
          for (let a = el.parentElement; a; a = a.parentElement) {
            const css = getComputedStyle(a);
            if (!["hidden", "clip", "auto", "scroll"].includes(css.overflowX)) continue;
            const ar = a.getBoundingClientRect(), left = ar.left + a.clientLeft;
            clipLeft = Math.max(clipLeft, left);
            clipRight = Math.min(clipRight, left + a.clientWidth);
            if (!viewport && css.overflowX === "hidden" && css.overflowY === "auto") viewport = a;
          }
          const spill = rs => Math.max(0, ...rs.map(r => Math.max(r.right - clipRight, clipLeft - r.left)));
          let tokenClip = 0;
          if (f.token) {
            const offset = el.textContent.indexOf(f.token), tokenRange = document.createRange();
            if (offset < 0 || el.childNodes.length !== 1) throw Error("Synthetic token missing or nonliteral DOM");
            tokenRange.setStart(el.firstChild, offset); tokenRange.setEnd(el.firstChild, offset + f.token.length);
            tokenClip = spill([...tokenRange.getClientRects()]);
          }
          const tail = document.createRange(); tail.setStart(el.firstChild, el.textContent.length - 1);
          tail.setEnd(el.firstChild, el.textContent.length);
          const tailRect = tail.getBoundingClientRect(), titleRange = document.createRange();
          titleRange.selectNodeContents(title);
          const titleRects = [...titleRange.getClientRects()];
          const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
            * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          const buttons = [...row.querySelectorAll("button:not(:disabled)")].map(b => {
            const r = b.getBoundingClientRect();
            return { hit: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
              overlap: Math.max(0, ...titleRects.map(t => overlap(t,r)), ...textRects.map(t => overlap(t,r))) };
          });
          return { tag: el.tagName, exactText: el.textContent === f.description, exactTitle: title.textContent === f.name,
            titleLines: new Set(titleRects.map(r => Math.round(r.top))).size, titleStop: title.tabIndex >= 0,
            cardWidth: rect.width, actualViewport: Boolean(viewport), viewportWidth: viewport?.clientWidth ?? 0,
            viewportScrollLeft: viewport?.scrollLeft ?? null, clipWidth: clipRight - clipLeft,
            overflowWrap: getComputedStyle(el).overflowWrap,
            textLines: new Set(textRects.map(r => Math.round(r.top))).size,
            outsideCard: Math.max(0, ...textRects.map(r => Math.max(r.right - rect.right, rect.left - r.left))),
            outsideClip: spill(textRects), tokenClip,
            tailVisible: tailRect.left >= clipLeft - 1 && tailRect.right <= clipRight + 1,
            statsExact: stats?.textContent === statsText,
            statsSeparated: Boolean(sr && textRects.length && Math.max(...textRects.map(r => r.bottom)) <= sr.top + 1 && sr.bottom <= rect.bottom + 1),
            buttons };
        }, { f, statsText });
        const healthy = m.tag === "SMALL" && m.exactText && m.exactTitle && m.titleLines === 1 && !m.titleStop
          && m.actualViewport && m.viewportWidth > 0 && m.viewportScrollLeft === 0 && m.clipWidth > 0
          && m.statsExact && m.statsSeparated && m.buttons.length > 0 && m.buttons.every(b => b.hit && b.overlap === 0);
        check(healthy, "Control geometry unhealthy for " + f.kind + " " + width + ": " + JSON.stringify(m));
        const fit = m.outsideClip <= 1 && m.tailVisible, target = Boolean(f.token);
        if (!target) check(fit && m.outsideCard <= 1, "Short/spaced note must remain readable");
        results.push({ width, kind: f.kind, target, fit, qualified: target && m.tokenClip > 1 && m.outsideClip > 1, ...m });
      }
    }
    const audit = await page.evaluate(() => ({ ...window.aliasDescriptionLayoutAudit }));
    const boundarySafe = traffic.forbidden === 0 && traffic.nonGet === 0 && traffic.external === 0
      && traffic.catalog > 0 && traffic.metrics > 0 && traffic.settings > 0 && audit.activation === 0 && audit.submits === 0
      && await page.getByRole("dialog").count() === 0 && await page.getByRole("alertdialog").count() === 0;
    check(boundarySafe, "Only synthetic GET/geometry allowed");
    const qualifiedCount = results.filter(r => r.qualified).length, complete = results.length === 16;
    return { passed: complete && boundarySafe && results.every(r => r.fit), complete, boundarySafe, controlsHealthy: true,
      qualifiedCount, qualified: complete && boundarySafe && qualifiedCount > 0, mode, results, traffic, audit };
  } finally {
    await page.close();
  }
}
