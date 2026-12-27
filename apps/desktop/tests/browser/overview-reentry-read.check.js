async (page) => {
  const origin = new URL(page.url()).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Use isolated loopback fixture only");
  const check = (ok, why, details) => {
    if (!ok) throw Error(why + (details === undefined ? "" : ": " + JSON.stringify(details)));
  };
  const denied = [];
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (!["data:", "blob:"].includes(url.protocol) &&
        (url.origin !== origin || !["GET", "HEAD"].includes(request.method()) ||
          url.pathname.startsWith("/__byok-api__/api/"))) {
      denied.push([request.method(), url.pathname]);
      return route.abort();
    }
    return route.continue();
  });
  await page.clock.setFixedTime(new Date("2026-12-18T00:00:00.000Z"));
  await page.setViewportSize({ width: 1100, height: 900 });
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const samples = [];
  for (const owner of ["range", "annual"]) {
    const annual = owner === "annual";
    for (const prior of ["error", "success"]) {
      const url = new URL(annual ? "/__byok-api__/tests/browser/annual-usage.html"
        : "/__byok-api__/tests/browser/overview.html", origin);
      url.searchParams.set("reentryRead", owner + "-" + prior);
      url.hash = "/";
      await page.goto(url.href, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(a => Boolean(a ? window.annualUsageFixture : window.overviewFixture), annual);
      const metrics = page.getByRole("region", { name: "调用统计", exact: true });
      const metricCount = n => metrics.getByRole("button", { name: "按模型查看：LLM 调用", exact: true })
        .getByText(String(n), { exact: true });
      await metricCount(9).waitFor({ state: "visible" });
      await page.waitForFunction(async () => {
        const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
        return !appStore.getSnapshot().busy;
      });
      await frames();
      await metricCount(9).waitFor({ state: "visible" });
      await page.evaluate(a => {
        if ("__TAURI_INTERNALS__" in window || !(a ? window.annualUsageFixture : window.overviewFixture))
          throw Error("Use only a real synthetic Web fixture");
        const upstream = window.fetch;
        const audit = window.reentryReadAudit = { blocked: [], rangeReceipts: [], retryClicks: [] };
        window.fetch = (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input, location.href);
          const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (u.origin !== location.origin || method !== "GET") {
            audit.blocked.push([method, u.pathname]);
            return Promise.resolve(Response.json({ message: "Unexpected operation denied" }, { status: 403 }));
          }
          // Only the range fixture lacks its own response reference. Index is
          // captured immediately before its original held request is created.
          if (!a && u.pathname === "/__byok-api__/api/overview" && u.searchParams.has("start_ms") &&
              u.searchParams.get("bucket_ms") !== "86400000" && window.overviewFixture.hold) {
            const index = window.overviewFixture.requests.length;
            const original = upstream(input, init);
            return Promise.resolve(original).then(response => {
              audit.rangeReceipts.push({ index, query: u.search, response });
              return response;
            });
          }
          // The synthetic settings fixture should already be in the selected
          // locale. Avoid unrelated automatic Commit locale reconciliation.
          if (u.pathname === "/__byok-api__/api/settings/commit") return Promise.resolve(upstream(input, init)).then(async response =>
            response.ok ? Response.json({ ...await response.json(), prompt_locale: "zh-CN" }) : response);
          return upstream(input, init);
        };
        document.addEventListener("click", event => {
          const button = event.target instanceof Element ? event.target.closest("button") : null;
          if (button?.textContent?.trim() === "重试")
            audit.retryClicks.push({ trusted: event.isTrusted, detail: event.detail });
        }, true);
        if (!a) window.overviewFixture.hold = true;
      }, annual);
      const ownerRegion = annual ? page.getByRole("region", { name: "过去一年的 Token 用量", exact: true }) : page;
      const retry = ownerRegion.getByRole("button", { name: "重试", exact: true });
      const failure = ownerRegion.getByRole("alert").filter({ hasText: annual
        ? "Fixture calendar unavailable" : "Fixture overview unavailable" });
      const loading = ownerRegion.getByRole("status").filter({ hasText: annual
        ? "正在加载…" : "正在加载概览…" });
      const calendar = annual ? ownerRegion.getByRole("img", { name: "过去一年的 Token 用量日历", exact: true }) : null;
      const current = async () => page.evaluate(a => {
        const f = a ? window.annualUsageFixture : window.overviewFixture;
        return {
          owned: (a ? f.daily : f.requests).map(entry => entry.query),
          main: a ? f.main.slice() : null,
          consumed: a ? f.daily.map(entry => Boolean(entry.response?.bodyUsed))
            : window.reentryReadAudit.rangeReceipts.map(entry => ({ index: entry.index, query: entry.query,
              consumed: entry.response.bodyUsed })),
          clicks: window.reentryReadAudit.retryClicks.slice(),
          blocked: window.reentryReadAudit.blocked.slice()
        };
      }, annual);
      const count = async () => (await current()).owned.length;
      const waitCount = async n => {
        await page.waitForFunction(({ a, n }) => (a ? window.annualUsageFixture.daily
          : window.overviewFixture.requests).length >= n, { a: annual, n });
        await frames();
        check(await count() === n, "Expected exactly one distinct new owned request", { owner, prior, n, found: await count() });
      };
      const answer = async (index, kind, rangeValue = 8) => {
        await page.evaluate(({ a, index, kind, rangeValue }) => {
          const row = a ? window.annualUsageFixture.daily[index] : window.overviewFixture.requests[index];
          if (!row) throw Error("No such actual held request");
          row.respond(kind === "error" ? "error" : a ? "full" : rangeValue);
        }, { a: annual, index, kind, rangeValue });
        await page.waitForFunction(({ a, index }) => a ? Boolean(window.annualUsageFixture.daily[index]?.response?.bodyUsed)
          : window.reentryReadAudit.rangeReceipts.some(entry => entry.index === index && entry.response.bodyUsed),
        { a: annual, index });
        await frames();
      };
      const visibleRetry = async () => await retry.count() === 1 && await retry.isVisible();
      const enabledRetry = async () => await visibleRetry() && await retry.isEnabled() &&
        await retry.getAttribute("aria-disabled") !== "true";
      const state = async () => ({
        failure: await failure.isVisible(),
        loading: await loading.isVisible(),
        retryVisible: await visibleRetry(),
        retryEnabled: await enabledRetry(),
        oldSuccessVisible: annual ? await calendar.isVisible() : await metricCount(7).isVisible(),
        freshSuccessVisible: annual ? await calendar.isVisible() : await metricCount(8).isVisible(),
        focus: await page.evaluate(() => ({
          tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.trim().slice(0, 60)
        }))
      });
      const waitFailed = async () => {
        await failure.waitFor({ state: "visible" });
        await retry.waitFor({ state: "visible" });
        check(await enabledRetry(), "A real current failure is not normally retryable");
        if (annual) {
          check(!await calendar.isVisible(), "Failed annual read exposed a stale chart");
          await metricCount(9).waitFor({ state: "visible" });
        } else check(!await metrics.isVisible(), "Failed range read exposed stale range metrics");
      };
      const waitSuccess = async value => {
        if (annual) {
          await calendar.waitFor({ state: "visible" });
          await metricCount(9).waitFor({ state: "visible" });
        } else await metricCount(value).waitFor({ state: "visible" });
        check(!await failure.isVisible() && !await enabledRetry(), "Successful current read retained a retryable error");
      };
      const sameQuery = (audit, from, original) => check(audit.owned.slice(from).every(q => q === original),
        "Route/retry changed the unchanged owner query", { owner, prior, queries: audit.owned.slice(from), original });
      const tryClickRetry = async () => {
        const before = await current();
        await retry.click();
        await frames();
        const after = await current();
        check(after.clicks.slice(before.clicks.length).some(e => e.trusted && e.detail > 0),
          "Retry attempt was not an actual trusted pointer click", after.clicks);
        return before;
      };
      let n;
      if (annual) {
        await page.waitForFunction(() => window.annualUsageFixture.daily.length > 0);
        await frames();
        n = await count();
      } else {
        const before = await count();
        await page.getByRole("button", { name: "近1小时", exact: true }).click();
        await waitCount(before + 1);
        n = before + 1;
      }
      await loading.waitFor({ state: "visible" });
      const original = (await current()).owned[n - 1];
      check(Boolean(original), "Initial held query missing");
      await answer(n - 1, prior, 7);
      if (prior === "error") await waitFailed();
      else await waitSuccess(7);
      const acceptedOld = await state();
      check(!acceptedOld.loading && (prior === "error" ? acceptedOld.failure && acceptedOld.retryEnabled
        : acceptedOld.oldSuccessVisible && !acceptedOld.failure), "Pre-navigation response not accepted", acceptedOld);
      // Leave through the real sidebar, not a new reload or store mutation.
      await page.getByRole("link", { name: "系统设置", exact: true }).click();
      await page.waitForURL(u => u.hash === "#/settings");
      await page.getByRole("button", { name: "界面语言", exact: true }).waitFor({ state: "visible" });
      // Allow the actual cached Activity exit transition to finish before return.
      await page.waitForTimeout(700);
      await frames();
      check(!await retry.isVisible() && await page.getByRole("dialog").count() === 0,
        "Old retry/modal remains visible on the unrelated route");
      const away = await current();
      check(away.owned.length === n, "Unrelated Settings route unexpectedly started this owner read");
      await page.getByRole("link", { name: "数据概览", exact: true }).click();
      await page.waitForURL(u => u.hash === "#/");
      await waitCount(n + 1);
      await page.waitForTimeout(250);
      await frames();
      const fresh = await current(), reentry = await state();
      check(fresh.owned.length === n + 1 && fresh.owned[n] === original,
        "Return did not produce exactly one fresh still-held unchanged query", { fresh, original });
      check(annual ? !fresh.consumed[n] : !fresh.consumed.some(r => r.index === n),
        "Fresh reentry receipt was already resolved unexpectedly");
      let duplicated = false, duplicateHarm = false, afterFirstReceipt = null, afterDuplicateFailure = null;
      let additionalRecovery = null, passed = false;
      if (prior === "error") {
        // Never force-click a disabled or hidden button. Demonstrate real
        // redundant I/O only if an actually enabled stale control is offered.
        if (reentry.retryEnabled) {
          await tryClickRetry();
          try {
            await page.waitForFunction(({ a, n }) => (a ? window.annualUsageFixture.daily
              : window.overviewFixture.requests).length > n + 1, { a: annual, n }, { timeout: 1300 });
            duplicated = true;
          } catch (cause) {
            if (cause?.name !== "TimeoutError") throw cause;
          }
        }
        if (duplicated) {
          await waitCount(n + 2);
          if (annual) check(JSON.stringify((await current()).main) === JSON.stringify(fresh.main),
            "Annual redundant retry changed the independent main query");
          sameQuery(await current(), n - 1, original);
          // The legitimate fresh read was successful; show that starting the
          // unnecessary retry supersedes it. The unnecessary request fails.
          await answer(n, "success", 8);
          await page.waitForTimeout(250);
          await frames();
          afterFirstReceipt = await state();
          await answer(n + 1, "error");
          await waitFailed();
          afterDuplicateFailure = await state();
          duplicateHarm = !afterFirstReceipt.freshSuccessVisible && afterDuplicateFailure.failure &&
            afterDuplicateFailure.retryEnabled && !afterDuplicateFailure.freshSuccessVisible;
          // Confirm a genuine currently failed read is recoverable as before.
          await tryClickRetry();
          await waitCount(n + 3);
          await answer(n + 2, "success", 8);
          await waitSuccess(8);
          additionalRecovery = await state();
        } else {
          check(await count() === n + 1, "Unexpected read count with no obsolete retry dispatch");
          await answer(n, "success", 8);
          await waitSuccess(8);
          additionalRecovery = await state();
        }
        // A corrected pending state must not keep offering an enabled Retry for
        // the old error, and must visibly indicate this fresh read is pending.
        // If baseline click generates no actual duplicate, report inconclusive
        // for the intended new defect, not a cosmetic-only product RED.
        passed = !duplicated && !reentry.retryEnabled && reentry.loading;
      } else {
        // A completed previous success is not itself a retry operation. Record
        // whether it remains readable during reentry; do not assert a blanket
        // "all cached data disappear" policy. Verify actual fresh failure and
        // ordinary explicit single retry as a positive control.
        check(!reentry.retryEnabled && !reentry.failure, "Completed previous success invented a premature error/retry");
        await answer(n, "error");
        await waitFailed();
        const beforeRealRetry = await current();
        check(beforeRealRetry.owned.length === n + 1, "Fresh failure triggered an unsolicited retry");
        await tryClickRetry();
        await waitCount(n + 2);
        if (annual) check(JSON.stringify((await current()).main) === JSON.stringify(beforeRealRetry.main),
          "Genuine annual retry repeated the independent main read");
        await answer(n + 1, "success", 8);
        await waitSuccess(8);
        additionalRecovery = await state();
        passed = true;
      }
      const final = await current();
      sameQuery(final, n - 1, original);
      check(!final.blocked.length, "Unexpected management or external operation", final.blocked);
      if (annual) check(final.main.every(q => q === final.main[0]),
        "Independent main query unexpectedly changed its parameters", final.main);
      const result = { owner, prior, passed, original, initialCount: n,
        acceptedOld, reentry, duplicated, duplicateHarm, afterFirstReceipt, afterDuplicateFailure,
        additionalRecovery, finalCount: final.owned.length, final };
      samples.push(result);
      console.log("REENTRY_READ_CASE", JSON.stringify(result));
    }
  }
  check(!denied.length, "Real management/external transport attempted", denied);
  return { passed: samples.every(x => x.passed), qualifiedRed: samples.filter(x => x.duplicateHarm)
    .map(x => x.owner), samples, denied, scope: "Isolated GET-only real Overview/annual reentry with held response ordering" };
}
