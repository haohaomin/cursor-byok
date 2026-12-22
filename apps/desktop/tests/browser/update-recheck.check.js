async page => {
  const expect = (condition, message) => { if (!condition) throw new Error(message); };
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  const recheck = () => button("检查更新");
  const install = () => button("下载并安装");
  const shown = (version) => page.getByText("版本 " + version + " 可以安装", { exact: true });
  const messages = page.getByRole("status");
  const attempts = () => page.evaluate(() => window.updateRecheckFixture.installs);
  await page.setViewportSize({ width: 820, height: 558 });

  await recheck().click();
  await shown("1.2.65").waitFor();
  expect((await attempts()).length === 0, "the first check started installation");

  await page.evaluate(() => { window.updateRecheckFixture.latest = "1.2.66"; });
  await install().click();
  await messages.filter({ hasText: "available update changed from 1.2.65 to 1.2.66" }).waitFor();
  expect(await shown("1.2.65").count() === 1, "old version was not the one in the failing attempt");
  expect(await recheck().count() === 1, "the stale version still hides the check button");

  await page.evaluate(() => { window.updateRecheckFixture.deferCheck = true; });
  await recheck().click();
  await page.waitForFunction(() => typeof window.updateRecheckFixture.resolveCheck === "function");
  expect(await button("检查中…").isDisabled(), "recheck remains active while checking");
  expect(await install().isDisabled(), "the stale installer stays active while checking");
  expect((await attempts()).join(",") === "1.2.65", "rechecking started another install");
  await page.evaluate(() => {
    window.updateRecheckFixture.deferCheck = false;
    window.updateRecheckFixture.resolveCheck();
  });
  await shown("1.2.66").waitFor();
  expect((await attempts()).join(",") === "1.2.65", "the newer version installed without a fresh click");

  await page.evaluate(() => { window.updateRecheckFixture.failCheck = true; });
  await recheck().click();
  await messages.filter({ hasText: "fixture check unavailable" }).waitFor();
  expect(await shown("1.2.66").count() === 1, "failed check hid the last known version");
  expect(await recheck().isEnabled(), "failed check did not leave a way to retry");

  await page.evaluate(() => {
    window.updateRecheckFixture.failCheck = false;
    window.updateRecheckFixture.deferInstall = true;
  });
  await install().click();
  await page.waitForFunction(() => typeof window.updateRecheckFixture.resolveInstall === "function");
  expect(await recheck().isDisabled(), "a check can be started while installing");
  expect(await button("安装中…").isDisabled(), "installation can be started twice");
  expect((await attempts()).join(",") === "1.2.65,1.2.66", "the second click didn't install the reviewed version");
  await page.evaluate(() => {
    window.updateRecheckFixture.resolveInstall();
    window.updateRecheckFixture.latest = null;
  });
  await recheck().click();
  await messages.filter({ hasText: "当前已是最新版本" }).waitFor();
  expect(await install().count() === 0, "the no-update result leaves an install action");

  return { passed: true, scenarios: ["stale native error", "manual recheck", "both actions locked during check", "new version requires separate click", "failed check stays retryable", "recheck locked during install", "no update state"] };
}
