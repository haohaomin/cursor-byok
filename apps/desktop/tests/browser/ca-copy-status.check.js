async page => {
  const goto = mode => page.goto(new URL("/__byok-api__/tests/browser/ca-copy-status.html?mode=" + mode + "#/harness/cursor", page.url()).href);
  const initial = page.getByRole("button", { name: "初始化 CA", exact: true });
  const reopen = page.getByRole("button", { name: "打开终端安装 CA", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "安装本地 CA", exact: true });
  const copied = dialog.getByText(/安装命令已自动复制/);
  const manual = dialog.getByText("请手动复制下方文本。", { exact: true });
  const waiting = dialog.getByText("加载中…", { exact: true });
  const dismiss = async () => {
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const snapshot = () => page.evaluate(() => {
    const s = window.caCopyHonestyFixture;
    return { fakeInit: s.fakeInit, copies: s.copies, completed: s.completedCopies, terminals: s.terminals,
      rejections: [...s.rejections], pending: s.pending.length };
  });
  const finish = (index, ok) => page.evaluate(({ index, ok }) => window.caCopyHonestyFixture.pending[index].finish(ok), { index, ok });
  const waitCopy = count => page.waitForFunction(count => window.caCopyHonestyFixture.pending.length === count, count);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const cases = {};
  const details = {};

  await goto("web-fail");
  await initial.click();
  await dialog.waitFor();
  await page.waitForFunction(() => window.caCopyHonestyFixture.rejections.length
    || Array.from(document.querySelectorAll('[role="alertdialog"] [role="status"]')).some(x => x.textContent === "请手动复制下方文本。"));
  const denied = await snapshot();
  cases["web clipboard refusal gives a fixed manual fallback, not success or unhandled rejection"] =
    !denied.rejections.length && !denied.completed && await manual.isVisible() && !await copied.isVisible();
  details.web = denied;
  await dismiss();

  await goto("delayed");
  await initial.click();
  await waitCopy(1);
  const pending = await snapshot();
  cases["pending copy does not claim success"] =
    pending.copies === 1 && pending.completed === 0 && await waiting.isVisible() && !await copied.isVisible();
  await finish(0, true);
  await copied.waitFor();
  const success = await snapshot();
  cases["only a fulfilled copy shows the existing success message"] =
    success.completed === 1 && await copied.isVisible() && !await manual.isVisible() && !await waiting.isVisible();
  details.copy = { pending, success };
  await dismiss();

  await goto("repeat");
  await initial.click();
  await waitCopy(1);
  await dismiss();
  await reopen.click();
  await waitCopy(2);
  await finish(0, true);
  await settle();
  const old = await snapshot();
  cases["late success after closing cannot claim success for a new dialog"] =
    old.fakeInit === 2 && old.copies === 2 && old.completed === 1 && await waiting.isVisible() && !await copied.isVisible();
  await finish(1, false);
  await page.waitForFunction(() => window.caCopyHonestyFixture.rejections.length
    || Array.from(document.querySelectorAll('[role="alertdialog"] [role="status"]')).some(x => x.textContent === "请手动复制下方文本。"));
  const latest = await snapshot();
  cases["current denied copy remains manual regardless of the old success"] =
    !latest.rejections.length && await manual.isVisible() && !await copied.isVisible();
  cases["no terminal or underlying real clipboard is used by the fixture"] =
    [denied, pending, success, old, latest].every(s => s.terminals === 0);
  details.repeat = { old, latest };
  await dismiss();

  return { passed: Object.values(cases).every(value => value === true), cases, details,
    expectedPageErrors: [...denied.rejections, ...latest.rejections],
    boundary: "real Chrome fake certificate status and an inert display placeholder; clipboard web refusal or intercepted promises only, no native clipboard, terminal, CA or command execution" };
}
