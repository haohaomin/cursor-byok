async page => {
  const goto = tag => page.goto(new URL("/__byok-api__/tests/browser/mcp-delete-confirm-feedback.html?case=" + tag + "#/mcp", page.url()).href);
  const metric = () => page.evaluate(() => {
    const x = window.mcpDeleteFeedbackFixture;
    return { ids: x.count(), reads: x.reads, writes: x.writes, commits: x.committed, commands: x.commands };
  });
  const flag = key => page.evaluate(key => { window.mcpDeleteFeedbackFixture[key] = true; }, key);
  const del = page.getByRole("button", { name: "删除: Fixture dummy backend", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "删除 MCP 后端？", exact: true });
  const yes = dialog.getByRole("button", { name: "确认", exact: true });
  const no = dialog.getByRole("button", { name: "取消", exact: true });
  const globalAlerts = page.getByRole("alert");
  const localAlerts = dialog.getByRole("alert");
  const problem = "Fixture persistence temporarily unavailable";
  const staleProblem = "MCP settings changed; reload settings before saving again";
  const plan = dialog.getByText("取消 → 刷新 → 删除", { exact: true });
  const cases = {};
  const details = {};
  const findError = text => globalAlerts.filter({ hasText: text }).first().waitFor();

  await goto("transient");
  await flag("failOnce");
  await del.click();
  await yes.click();
  await findError(problem);
  const failed = await metric();
  const initialErrorInside = await localAlerts.filter({ hasText: problem }).isVisible();
  cases["transient failure is announced inside the still-open confirmation"] =
    await dialog.isVisible() && initialErrorInside && failed.writes === 1 && failed.commits === 0
      && failed.ids === 1 && await globalAlerts.filter({ hasText: problem }).count() === 1 && !await plan.count();
  details.failed = { ...failed, initialErrorInside };

  await flag("deferNext");
  await yes.click();
  await page.waitForFunction(() => !!window.mcpDeleteFeedbackFixture.release);
  const inFlight = await metric();
  cases["explicit in-dialog retry clears old feedback while awaiting its one write"] =
    inFlight.writes === 2 && inFlight.commits === 0 && inFlight.ids === 1
      && await dialog.getByRole("button", { name: "处理中…", exact: true }).isDisabled() && await no.isDisabled() && await localAlerts.count() === 0 && await dialog.isVisible();
  await page.evaluate(() => window.mcpDeleteFeedbackFixture.release());
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("还没有 MCP 后端", { exact: true }).waitFor();
  const retried = await metric();
  cases["next successful explicit confirmation commits once and closes"] =
    retried.writes === 2 && retried.commits === 1 && retried.ids === 0;

  await goto("canceled");
  await flag("failOnce");
  await del.click();
  await yes.click();
  await findError(problem);
  await no.click();
  await dialog.waitFor({ state: "hidden" });
  await del.click();
  await dialog.waitFor();
  const reopened = await metric();
  cases["old failed confirmation does not seed a fresh dialog"] =
    reopened.writes === 1 && reopened.commits === 0 && reopened.ids === 1 && await localAlerts.count() === 0;
  await no.click();
  await dialog.waitFor({ state: "hidden" });
  const canceled = await metric();
  cases["cancel never writes or deletes"] = canceled.writes === 1 && canceled.commits === 0 && canceled.ids === 1;

  await goto("stale");
  await flag("racing");
  await del.click();
  await yes.click();
  await findError(staleProblem);
  const stale = await metric();
  const staleInside = await localAlerts.filter({ hasText: staleProblem }).isVisible();
  const showsPlan = await plan.isVisible();
  cases["stale edit shows the safe reason and cancel–refresh–delete guidance in the confirmation"] =
    staleInside && showsPlan && stale.writes === 1 && stale.reads === 1 && stale.commits === 0 && stale.ids === 1;
  await yes.click();
  await page.waitForFunction(() => window.mcpDeleteFeedbackFixture.writes === 2);
  await findError(staleProblem);
  const staleRetry = await metric();
  await no.click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await page.waitForFunction(() => window.mcpDeleteFeedbackFixture.reads === 2);
  const afterRefresh = await metric();
  await del.click();
  const reopenedMissingOld = await localAlerts.count() === 0;
  const withoutConfirm = await metric();
  await yes.click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("还没有 MCP 后端", { exact: true }).waitFor();
  const confirmed = await metric();
  cases["stale guard still rejects, refresh never writes, only a new explicit confirm succeeds"] =
    staleRetry.writes === 2 && staleRetry.commits === 0 && staleRetry.ids === 1
      && afterRefresh.reads === 2 && afterRefresh.writes === 2 && afterRefresh.commits === 0
      && withoutConfirm.writes === 2 && reopenedMissingOld
      && confirmed.reads === 2 && confirmed.writes === 3 && confirmed.commits === 1 && confirmed.ids === 0;
  cases["no MCP configuration, tool or external bridge command was requested"] =
    [failed, retried, canceled, stale, staleRetry, afterRefresh, confirmed].every(x => x.commands === 0);
  details.stale = { ...stale, staleInside, showsPlan, staleRetry, afterRefresh, confirmed };
  return { passed: Object.values(cases).every(value => value === true), cases, details,
    boundary: "real Chromium MCP confirm UI with fake revision and settings; no MCP tools, endpoints, tokens or underlying actual writes" };
}
