async page => {
  await page.goto(new URL("/__byok-api__/tests/browser/connection-settings.html?scopeLock=fixture#/settings", page.url()).href);
  await page.evaluate(() => {
    const demoFetch = window.fetch.bind(window);
    const stub = window.storageLock = { attempts: [], results: [], responses: [], otherScopes: 0 };
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
      const method = init?.method ?? "GET";
      if (url.pathname !== "/__byok-api__/api/settings/storage/statistics") return demoFetch(input, init);
      if (method === "GET") return Promise.resolve(Response.json({ call_count: 7, trace_count: 3 }));
      if (method !== "DELETE") return Promise.resolve(new Response(null, { status: 405 }));
      const scope = JSON.parse(String(init.body)).scope;
      if (scope !== "details") {
        stub.otherScopes++;
        return Promise.resolve(Response.json({ message: "Fixture blocks non-details scopes" }, { status: 400 }));
      }
      stub.attempts.push(scope);
      return new Promise(resolve => stub.responses.push(ok => {
        stub.results.push(ok ? "success" : "failure");
        resolve(ok ? Response.json({ call_count: 7, trace_count: 3 })
          : Response.json({ message: "Fixture storage clear refused" }, { status: 503 }));
      }));
    };
  });
  const dialog = page.getByRole("alertdialog");
  const clear = page.getByRole("button", { name: "清理存储空间", exact: true });
  const scope = dialog.getByRole("button", { name: "清理范围", exact: true });
  const yes = dialog.getByRole("button", { name: "确认清理", exact: true });
  const no = dialog.getByRole("button", { name: "取消", exact: true });
  const working = dialog.getByRole("button", { name: "处理中…", exact: true });
  const details = page.getByRole("alertdialog", { name: "确定要清理详细记录吗？", exact: true });
  const whole = page.getByRole("alertdialog", { name: "确定要清理全部统计数据吗？", exact: true });
  const detailOption = "仅清理详细记录", allOption = "清理全部统计数据";
  const choose = async choice => {
    await scope.click();
    await page.getByRole("option", { name: choice, exact: true }).click();
  };
  const start = n => page.waitForFunction(i => window.storageLock.responses.length === i, n);
  const finish = (n, ok) => page.evaluate(({ index, ok }) => window.storageLock.responses[index](ok), {index: n - 1, ok});
  const state = () => page.evaluate(() => ({ attempts: [...window.storageLock.attempts],
    results: [...window.storageLock.results], otherScopes: window.storageLock.otherScopes }));
  const cases = {};
  const observations = {};

  await clear.click();
  await choose(allOption);
  const beforeChoiceAllowed = await whole.isVisible();
  await no.click();
  await dialog.waitFor({ state: "hidden" });
  const beforeCancel = await state();
  cases["changing or canceling unconfirmed scope never sends a request"] =
    beforeChoiceAllowed && beforeCancel.attempts.length === 0 && beforeCancel.otherScopes === 0;

  await clear.click();
  await details.waitFor();
  await yes.click();
  await start(1);
  const locked = await scope.isDisabled();
  const pendingFooterLocked = await working.isDisabled() && await no.isDisabled();
  if (locked) {
    await scope.evaluate(button => button.click());
  } else {
    await choose(allOption);
  }
  const pending = await state();
  const saysDetails = await details.isVisible();
  const saysAll = await whole.isVisible();
  cases["in-flight scope cannot change the displayed request or generate another write"] =
    locked && pendingFooterLocked && saysDetails && !saysAll
      && !await page.getByRole("listbox").count() && pending.attempts.join() === "details"
      && pending.results.length === 0 && pending.otherScopes === 0;
  observations.pending = { locked, pendingFooterLocked, saysDetails, saysAll, ...pending };

  await finish(1, false);
  await page.getByRole("status").filter({ hasText: "Fixture storage clear refused" }).waitFor();
  const settled = await state();
  cases["failure unlocks at the exact details scope without automatically retrying"] =
    await details.isVisible() && await scope.isEnabled() && await yes.isEnabled()
      && settled.attempts.join() === "details" && settled.results.join() === "failure" && settled.otherScopes === 0;
  observations.afterRefusal = { detailsVisible: await details.isVisible(), allVisible: await whole.isVisible(), ...settled };

  await choose(detailOption);
  await choose(allOption);
  const canChangeOnPurpose = await whole.isVisible();
  await choose(detailOption);
  const beforeRetry = await state();
  cases["after failure the user can choose a different scope; choosing alone cannot send it"] =
    canChangeOnPurpose && await details.isVisible() && beforeRetry.attempts.join() === "details" && beforeRetry.otherScopes === 0;
  await yes.click();
  await start(2);
  const explicitlyRetried = await state();
  await finish(2, true);
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("status").filter({ hasText: "详细记录已清理" }).waitFor();
  const success = await state();
  cases["only a fresh confirmation retries details and its success follows that same scope"] =
    explicitlyRetried.attempts.join() === "details,details" && success.attempts.join() === "details,details"
      && success.results.join() === "failure,success" && success.otherScopes === 0;
  observations.success = success;

  return { passed: Object.values(cases).every(value => value === true), cases, observations,
    boundary: "R20 real SettingsPage and confirmation UI with synthetic mocked statistics only; every attempted mutation intercepted, no all-scope send, records, persistence or external requests" };
}
