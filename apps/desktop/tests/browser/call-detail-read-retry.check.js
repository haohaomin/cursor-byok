async page => {
  const check = (ok, text) => { if (!ok) throw new Error(text); };
  const retry = () => page.getByRole("button", { name: "重试", exact: true });
  const fail = "Synthetic history reader is temporarily unavailable";
  const missing = "Synthetic detail was not found";
  const title = id => "Synthetic details for " + id;
  const healthy = "placeholder-healthy";
  const bounced = "placeholder-transient";
  const gone = "placeholder-missing";
  const late = "placeholder-late";
  const present = "placeholder-present";
  const abandoned = "placeholder-abandoned";
  const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const open = async (id) => {
    const hash = id ? "#/calls/" + id : "#/harness/cursor";
    await page.evaluate(hash => { location.hash = hash; }, hash);
    await page.waitForURL(url => url.hash === hash);
    await flush();
  };
  const waitReady = id => page.getByRole("heading", { name: title(id), exact: true }).waitFor();
  const requests = () => page.evaluate(() => window.detailRetryProbe.reads.map(read => ({ ...read })));
  const held = id => page.waitForFunction(id => Boolean(window.detailRetryProbe.release[id]), id);
  const respond = (id, status) => page.evaluate(({ id, status }) => window.detailRetryProbe.release[id](status), { id, status });
  await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
  await page.evaluate(({ healthy, bounced, gone, late, present, abandoned, fail, missing }) => {
    const prior = window.fetch;
    const prefix = "/__byok-api__/api/llm-calls/";
    const f = window.detailRetryProbe = { reads: [], release: {}, next: {
      [healthy]: [200], [bounced]: [503, "hold", 200], [gone]: [404],
      [late]: ["hold"], [present]: [200], [abandoned]: ["hold", 200],
    } };
    function response(id, status) {
      if (status !== 200) return Response.json({ message: status === 404 ? missing : fail }, { status });
      return Response.json({ call: {
        alias: null, call_kind: "cursor_official", route: "cursor_official", call_id: id,
        run_id: "synthetic-placeholder", conversation_id: "synthetic-placeholder", provider_call_index: 0, model_hash: null,
        provider_type: "fixture", provider_url: "", request_type: "fixture", request_url: "",
        model_id: "placeholder", display_name: "Synthetic details for " + id, reasoning_effort: null, fast: null,
        status: "success", finish_reason: null, created_at_ms: 0, ttfb_ms: null, ttft_ms: null, ttfr_ms: null, duration_ms: null,
        input_tokens: null, output_tokens: null, total_tokens: null, cache_read_tokens: null, cache_write_tokens: null,
        reasoning_tokens: null, message_count: 0, tool_count: 0, http_status: null, error_kind: null, error_message: null, detailed: false,
      }, request: null, response_chunks: [], cursor_trace: null });
    }
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!url.pathname.startsWith(prefix)) return prior(input, init);
      const id = url.pathname.slice(prefix.length);
      if (!Object.hasOwn(f.next, id) || (init?.method ?? "GET") !== "GET") throw new Error("Synthetic-only route and read-only requests required");
      const status = f.next[id].shift();
      if (status === undefined) throw new Error("Unexpected extra request to the held or finished test ID");
      const entry = { id, status };
      f.reads.push(entry);
      if (status !== "hold") return Promise.resolve(response(id, status));
      return new Promise(resolve => {
        f.release[id] = (nextStatus) => {
          delete f.release[id];
          entry.status = nextStatus;
          resolve(response(id, nextStatus));
        };
      });
    };
  }, { healthy, bounced, gone, late, present, abandoned, fail, missing });

  const cases = [];
  await open(healthy);
  await waitReady(healthy);
  check(await page.getByRole("tab", { name: "调用信息", exact: true }).isVisible(), "First-try success no longer renders the existing overview");
  cases.push("initial successful response renders placeholder metadata and ordinary tabs");

  await open(bounced);
  await page.getByText(fail, { exact: true }).waitFor();
  const accessibleFailure = await page.getByRole("alert").filter({ hasText: fail }).count() === 1;
  const hasRetry = await retry().isVisible();
  let oneFlight = false;
  let keyboardRecovery = false;
  if (hasRetry) {
    // Plain keyboard traversal must reach the action in this otherwise-empty standalone view.
    await page.keyboard.press("Tab");
    check(await retry().evaluate(button => button === document.activeElement), "Retry should be reachable with normal keyboard focus");
    // Two real DOM button handlers may arrive before React disables/replaces the action.
    await retry().evaluate(button => { button.click(); button.click(); });
    await held(bounced);
    await flush();
    const pending = (await requests()).filter(read => read.id === bounced);
    oneFlight = pending.length === 2 && pending[0].status === 503 && pending[1].status === "hold" &&
      await page.getByRole("status").filter({ hasText: "正在加载调用详情…" }).count() === 1;
    await respond(bounced, 503);
    await page.getByRole("alert").filter({ hasText: fail }).waitFor();
    await page.keyboard.press("Tab");
    check(await retry().evaluate(button => button === document.activeElement), "A failed recovery must remain keyboard retryable");
    await page.keyboard.press("Enter");
    await waitReady(bounced);
    const recorded = (await requests()).filter(read => read.id === bounced).map(read => read.status);
    await page.keyboard.press("Tab");
    keyboardRecovery = JSON.stringify(recorded) === "[503,503,200]" &&
      await page.getByRole("tab", { name: "调用信息", exact: true }).evaluate(tab => tab === document.activeElement);
    if (accessibleFailure && oneFlight && keyboardRecovery) {
      cases.push("503 is announced; duplicate recovery click sends one read; retry after another 503 works by keyboard and tabs stay reachable");
    }
  }

  await open(gone);
  await page.getByText(missing, { exact: true }).waitFor();
  const missingNotRetryable = !await retry().isVisible() && await page.getByRole("tab").count() === 0 &&
    JSON.stringify((await requests()).filter(read => read.id === gone).map(read => read.status)) === "[404]";
  if (missingNotRetryable) cases.push("404 shows the received not-found error without retries or the preceding detail");

  await open(late);
  await held(late);
  await open(present);
  await waitReady(present);
  await respond(late, 200);
  await flush();
  const changedIdProtected = await page.getByRole("heading", { name: title(present), exact: true }).isVisible() &&
    await page.getByRole("heading", { name: title(late), exact: true }).count() === 0;
  if (changedIdProtected) cases.push("routing to a different placeholder ID ignores an older in-flight success");

  await open(abandoned);
  await held(abandoned);
  await open(null);
  await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
  await respond(abandoned, 503);
  await flush();
  const silentAway = await page.getByText(fail, { exact: true }).count() === 0;
  await open(abandoned);
  await waitReady(abandoned);
  const reopenedRead = JSON.stringify((await requests()).filter(read => read.id === abandoned).map(read => read.status)) === "[503,200]";
  if (silentAway && reopenedRead) cases.push("leaving before a failed read does not leak an old error; re-entering uses its own result");
  return { passed: accessibleFailure && hasRetry && oneFlight && keyboardRecovery && missingNotRetryable && changedIdProtected &&
    silentAway && reopenedRead, syntheticOnly: true, cases, accessibleFailure, hasRetry, oneFlight, keyboardRecovery,
    missingNotRetryable, changedIdProtected, silentAway, reopenedRead, readRequests: await requests() };
}
