async page => {
  const visit = mode => page.goto(new URL("/__byok-api__/tests/browser/app-version-retry.html?mode=" + mode, page.url()).href);
  const version = v => page.getByText("当前版本 " + v, { exact: true });
  const alert = page.getByRole("alert").filter({ hasText: "当前版本" });
  const retry = page.getByRole("button", { name: "重试", exact: true });
  const checks = page.getByRole("button", { name: "检查更新", exact: true });
  const toggle = mounted => page.getByRole("button", { name: (mounted ? "Unmount" : "Mount") + " fake card", exact: true }).click();
  const read = () => page.evaluate(() => {
    const f = window.appVersionRetryFixture;
    return { reads: f.reads, pending: f.pendingIds, updateChecks: f.updateChecks, unexpected: f.unexpected, unhandled: f.unhandled.slice() };
  });
  const finish = (id, value) => page.evaluate(({ id, value }) => window.appVersionRetryFixture.finish(id, value), { id, value });
  const waitPending = id => page.waitForFunction(id => window.appVersionRetryFixture.pendingIds.includes(id), id);
  const waitFailed = () => page.waitForFunction(() => window.appVersionRetryFixture.unhandled.length
    || Array.from(document.querySelectorAll('[role="alert"]')).some(e => e.textContent.includes("当前版本")));
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const cases = {};
  const details = {};

  await visit("recover");
  await waitFailed();
  const failed = await read();
  const canRetry = await retry.isVisible();
  cases["failed current version visibly settles with Retry and no unhandled rejection"] =
    failed.reads === 1 && !failed.unhandled.length && canRetry && await alert.isVisible() && !await version("…").isVisible();
  details.failure = { ...failed, canRetry };
  let duplicate = null, secondFailure = null, repaired = null;
  if (canRetry) {
    await retry.evaluate(button => { button.click(); button.click(); });
    await waitPending(2);
    await settle();
    duplicate = await read();
    cases["duplicate retry while loading is one version request"] = duplicate.reads === 2
      && duplicate.pending.length === 1 && await version("…").isVisible() && !await retry.isVisible();
    await finish(2, null);
    await alert.waitFor();
    secondFailure = await read();
    await retry.press("Enter");
    await waitPending(3);
    await finish(3, "1.2.65");
    await version("1.2.65").waitFor();
    repaired = await read();
    cases["retry can fail, then keyboard retry recovers the version"] = secondFailure.reads === 2
      && !secondFailure.unhandled.length && repaired.reads === 3 && !repaired.unhandled.length
      && !await retry.isVisible() && !await alert.isVisible();
  } else {
    cases["duplicate retry while loading is one version request"] = false;
    cases["retry can fail, then keyboard retry recovers the version"] = false;
  }
  details.retry = { duplicate, secondFailure, repaired };

  await visit("deferred");
  await waitPending(1);
  cases["native pending is distinct from failure and shows loading"] = await version("…").isVisible()
    && !await retry.isVisible() && !await alert.isVisible();
  await toggle(true);
  await toggle(false);
  await waitPending(2);
  await finish(2, "1.3.0");
  await version("1.3.0").waitFor();
  await finish(1, "0.9.0");
  await settle();
  cases["unmounted successful read cannot replace new mount"] = await version("1.3.0").isVisible()
    && !await version("0.9.0").isVisible();
  await toggle(true);
  await toggle(false);
  await waitPending(3);
  await toggle(true);
  await toggle(false);
  await waitPending(4);
  await finish(4, "1.4.0");
  await version("1.4.0").waitFor();
  await finish(3, null);
  await settle();
  const disposed = await read();
  cases["late rejection from unmounted card is handled and cannot cross generations"] =
    disposed.reads === 4 && !disposed.unhandled.length && await version("1.4.0").isVisible()
      && !await alert.isVisible() && !await retry.isVisible();
  details.disposed = disposed;

  await visit("available");
  await waitFailed();
  await checks.click();
  await page.getByText("版本 9.8.7 可以安装", { exact: true }).waitFor();
  const available = await read();
  cases["checking updates still works and does not retry current version implicitly"] =
    available.reads === 1 && available.updateChecks === 1 && !available.unhandled.length
      && await alert.isVisible() && await retry.isVisible()
      && await page.getByRole("button", { name: "下载并安装", exact: false }).isVisible();
  details.available = available;

  await visit("web");
  await page.getByText("网页管理界面未提供版本号", { exact: true }).waitFor();
  const browser = await read();
  cases["web reports no version without a native current-version call"] = browser.reads === 0
    && browser.updateChecks === 0 && !browser.unhandled.length && await checks.isDisabled()
    && !await alert.isVisible() && !await retry.isVisible();
  details.browser = browser;

  const states = [failed, duplicate, secondFailure, repaired, disposed, available, browser].filter(Boolean);
  cases["no other fake bridge command is invoked"] = states.every(s => s.unexpected === 0);
  return { passed: Object.values(cases).every(value => value === true), cases, details,
    expectedPageErrors: [...failed.unhandled, ...disposed.unhandled, ...available.unhandled],
    boundary: "real Chromium React rendering, fake version reads and fake update metadata only; no download, install or OS mutation" };
}
