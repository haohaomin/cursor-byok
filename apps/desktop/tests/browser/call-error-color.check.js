// Run on exact production builds against fully intercepted, invented list rows.
// The current row changes from running to error while its reported HTTP stays 200.
async (_unused, { origin, mode = "candidate", createPage } = {}) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const same = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b),
    message + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use only a fully intercepted fixture origin");
  check(["baseline", "candidate"].includes(mode), "Unknown expectation");
  const base = "/__byok-api__/", list = base + "api/llm-calls";
  const samples = [
    { id: "current-failure", status: "error", http: 200, kind: "fixture-stream-error" },
    { id: "historical-failure", status: "failed", http: 503, kind: "fixture-status-error" },
    { id: "normal-success", status: "completed", http: 200, kind: null },
    { id: "inflight", status: "running", http: null, kind: null },
    { id: "normal-cancel", status: "cancelled", http: null, kind: null },
  ];
  const rows = samples.map((sample, i) => ({
    alias: null, call_kind: "provider_llm", route: "byok", call_id: "synthetic-" + sample.id,
    run_id: "synthetic-run", conversation_id: "synthetic-conversation", provider_call_index: i,
    model_hash: null, provider_type: "fixture", provider_url: "", request_type: "fixture", request_url: "",
    model_id: "synthetic", display_name: "Fiction " + sample.id, reasoning_effort: null, fast: null,
    status: sample.status, finish_reason: null, http_status: sample.http,
    created_at_ms: Date.parse("2026-09-05T06:59:58.000Z") + i, ttfb_ms: null, ttft_ms: null, ttfr_ms: null,
    duration_ms: null, input_tokens: null, output_tokens: null, total_tokens: null, cache_read_tokens: null,
    cache_write_tokens: null, reasoning_tokens: null, message_count: 0, tool_count: 0,
    error_kind: sample.kind, error_message: null, detailed: false,
  }));
  const pages = [], cases = {};
  try {
    for (const scheme of ["light", "dark"]) {
      const page = await createPage({ scheme });
      pages.push(page);
      let currentErrored = false;
      const reads = [], writes = [], details = [];
      await page.route((url) => url.origin === origin && (url.pathname === list || url.pathname.startsWith(list + "/")),
        async (route) => {
          const request = route.request();
          if (request.method() !== "GET") { writes.push(request.method()); return route.abort(); }
          if (new URL(request.url()).pathname !== list) { details.push("blocked-detail"); return route.abort(); }
          reads.push(currentErrored ? "error" : "running");
          const returned = currentErrored ? rows : [{ ...rows[0], status: "running", error_kind: null }, ...rows.slice(1)];
          return route.fulfill({ json: returned });
        });
      await page.goto(new URL(base + "#/calls", origin).href);
      const table = page.getByRole("table");
      await table.getByRole("cell", { name: "Fiction current-failure", exact: true }).waitFor();
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, "default-" + scheme);
      const heads = await table.getByRole("columnheader").allTextContents();
      const statusCol = heads.indexOf("状态"), httpCol = heads.indexOf("HTTP"), timeCol = heads.indexOf("时间");
      check(statusCol >= 0 && httpCol > statusCol && timeCol >= 0, "Read real CallTable columns");
      const rowFor = (id) => table.getByRole("row").filter({ has: page.getByRole("cell", { name: "Fiction " + id, exact: true }) });
      const badge = (row) => row.getByRole("cell").nth(statusCol).locator("span");
      const before = rowFor("current-failure");
      same(await badge(before).textContent(), "running", "The original current row is still running");
      same(await before.getByRole("cell").nth(httpCol).textContent(), "200", "Reported HTTP already succeeded");
      const originalTime = (await before.getByRole("cell").nth(timeCol).innerText()).trim();
      currentErrored = true;
      await before.getByText("error", { exact: true }).waitFor();
      const out = {};
      for (const sample of samples) {
        const row = rowFor(sample.id);
        const status = await badge(row).evaluate((el) => {
          const style = getComputedStyle(el);
          return { label: el.textContent.trim(), color: style.color, background: style.backgroundColor,
            weight: style.fontWeight, size: style.fontSize, classes: el.className };
        });
        const http = await row.getByRole("cell").nth(httpCol).textContent();
        same([status.label, http], [sample.status, sample.http === null ? "-" : String(sample.http)], "Status string and HTTP column are unchanged");
        out[sample.status] = { ...status, http };
      }
      const untouchedTime = (await before.getByRole("cell").nth(timeCol).innerText()).trim();
      same(untouchedTime, originalTime, "The same row preserves its actual timestamp display across status change");
      const expectedErrorColor = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--vscode-errorForeground, #f48771)";
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
      same(out.failed.color, expectedErrorColor, "Historical failure uses the theme's semantic error color");
      if (mode === "baseline") {
        same([out.error.color, out.error.classes], [out.running.color, out.running.classes],
          "The old error row wrongly uses the ordinary badge even though its exact status is error");
        check(out.error.color !== expectedErrorColor, "Old bug must be observable");
      } else {
        same(out.error.color, expectedErrorColor, "The current error maps to the same error color as failed");
        check(out.error.classes.split(/\s+/).some((name) => /^_error_/.test(name)), "Built CSS Modules exports and applies the error class");
        check(out.error.color !== out.running.color, "The actual error must no longer look like running");
      }
      check(out.error.color !== out.completed.color, "Error is distinct from completed");
      check(reads.includes("running") && reads.includes("error"), "A real polling read supplied the synthetic status transition");
      same(writes, [], "No writes");
      same(details, [], "No details");
      cases[scheme] = { statuses: out, expectedErrorColor, timeUnchanged: true, reportedHTTP200WhileErrored: out.error.http === "200", reads };
      await page.close();
    }
    return { passed: true, mode, cases, actualDetailsOrWrites: 0 };
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
