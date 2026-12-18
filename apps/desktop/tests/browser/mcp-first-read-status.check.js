// Execute using unmodified production assets and a GET-only response harness.
async (page, { origin, base, mode, reads }, assert) => {
  assert.ok(mode === "baseline" || mode === "candidate");
  const path = base + "/api/mcp";
  const loading = page.getByRole("status").filter({ hasText: /^加载中…$/ });
  const empty = page.getByRole("status").filter({ hasText: /^还没有 MCP 后端$/ });
  const alerts = page.getByRole("alert");
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  const connect = page.getByRole("button", { name: "连接配置", exact: true });
  const gateway = page.getByRole("switch", { name: "启用 MCP 网关", exact: true });
  const row = (name) => page.getByText(name, { exact: true });
  const firstName = "Inert MCP row A";
  const newestName = "Inert MCP newest row";
  const staleName = "Inert MCP stale row";
  const no = async (locator, explanation) => assert.equal(await locator.count(), 0, explanation);
  const settle = async (serial, status, body) => {
    const received = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.origin === origin && url.pathname === path && response.status() === status;
    });
    await reads.answer(serial, status, body);
    const response = await received;
    await response.finished();
    await page.evaluate(() => new Promise((ready) =>
      requestAnimationFrame(() => requestAnimationFrame(ready))));
  };
  const snapshot = (serial, name) => ({
    revision: "fiction-r54-" + serial,
    enabled: false,
    backends: name ? [{
      id: "fixture-r54-" + serial, name, url: "https://fixture.invalid/mcp",
      enabled: false, has_token: false,
    }] : [],
  });
  const failed = (serial) => "Synthetic R54 read unavailable " + serial;
  const assertFailure = async (serial) => {
    await alerts.filter({ hasText: failed(serial) }).waitFor();
    assert.equal(await alerts.count(), 1, "Use the one existing read-error alert");
    await no(empty, "An unconfirmed failed read is not a confirmed empty list");
    if (mode === "baseline") {
      await loading.waitFor();
      assert.equal(await loading.count(), 1, "Old production falsely keeps loading after the read finishes");
    } else {
      await no(loading, "A settled failed read is no longer loading");
    }
    assert.equal(await refresh.isEnabled(), true, "Use the existing refresh to retry");
    assert.equal(await connect.isEnabled(), false, "Do not enable the connection configuration");
  };
  const again = async (serial) => {
    await refresh.click();
    await reads.waitFor(serial);
  };

  await page.goto(origin + base + "/#/mcp", { waitUntil: "domcontentloaded" });
  await reads.waitFor(1);
  await loading.waitFor();
  await no(alerts, "A genuinely pending first read is not an error");
  await no(empty, "A genuinely pending first read is not empty");
  assert.equal(await gateway.isEnabled(), false, "The cold gateway state remains unconfirmed");
  await settle(1, 503, { message: failed(1) });
  await assertFailure(1);

  await again(2);
  await loading.waitFor();
  if (mode === "candidate") await no(alerts, "While the current cold retry is pending, do not announce the previous failed response");
  await settle(2, 503, { message: failed(2) });
  await assertFailure(2);
  await again(3);
  await loading.waitFor();
  await settle(3, 200, snapshot(3));
  await empty.waitFor();
  await no(alerts, "A successfully confirmed empty list clears the read error");
  await no(loading, "Confirmed empty is no longer loading");

  await again(4);
  await empty.waitFor();
  await no(loading, "A refresh keeps the previously confirmed empty list");
  await settle(4, 200, snapshot(4, firstName));
  await row(firstName).waitFor();
  await again(5);
  await row(firstName).waitFor();
  await no(loading, "A warm refresh keeps showing the confirmed list");
  await settle(5, 503, { message: failed(5) });
  await alerts.filter({ hasText: failed(5) }).waitFor();
  await row(firstName).waitFor();
  await no(empty, "A failed warm refresh must not invent an empty list");
  await no(loading, "A failed warm refresh is not a new cold load");

  await page.reload({ waitUntil: "domcontentloaded" });
  await reads.waitFor(6);
  await loading.waitFor();
  await again(7);
  await settle(6, 200, snapshot(6, staleName));
  await no(row(staleName), "An older success must not become visible during the newest cold read");
  await loading.waitFor();
  await no(alerts, "An older result must not settle the newest read");
  await settle(7, 503, { message: failed(7) });
  await assertFailure(7);

  await again(8);
  await again(9);
  await settle(9, 200, snapshot(9, newestName));
  await row(newestName).waitFor();
  await no(alerts, "The latest read confirmed a new list");
  await settle(8, 503, { message: failed(8) });
  await row(newestName).waitFor();
  await no(alerts, "A late failed read must not replace the latest confirmed list");
  await no(loading, "A late failed read cannot turn loading back on");
  await no(empty, "The latest confirmed nonempty list remains visible");
  assert.equal(await connect.isEnabled(), false);

  return { passed: true, pending: true, settledColdError: true, existingRetry: true,
    confirmedEmpty: true, preservedWarmList: true, twoResponseOrders: true, noConnection: true,
    falseLoadingAfterColdError: mode === "baseline" };
}
