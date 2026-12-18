async page => {
  const card = page.getByText("Commit 提交代码模型设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const prompt = card.getByRole("button", { name: "提示词设置", exact: true });
  const retry = card.getByRole("button", { name: "重试", exact: true });
  const loading = card.getByText("加载中…", { exact: true });
  const unavailable = card.getByText("来源不可用", { exact: true });
  const model = tag => card.getByText(new RegExp("Fixture Commit model " + tag.toUpperCase()));
  const state = () => page.evaluate(() => {
    const x = window.commitLoadRetryFixture;
    return { reads: x.reads.length, writes: [...x.writes] };
  });
  const waitForRead = count => page.waitForFunction(count => window.commitLoadRetryFixture.reads.length >= count, count);
  const finish = (index, tag, error) => page.evaluate(({ index, tag, error }) =>
    window.commitLoadRetryFixture.reads[index - 1].finish(tag, error), { index, tag, error });
  const status = text => page.getByRole("status").filter({ hasText: text });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const goto = mode => page.goto(new URL("/__byok-api__/tests/browser/commit-load-retry.html?mode=" + mode + "#/settings", page.url()).href);
  const home = page.getByRole("link", { name: "数据概览", exact: true });
  const settings = page.getByRole("link", { name: "系统设置", exact: true });
  const cases = {};
  const details = {};

  await goto("initial-retry");
  await waitForRead(1);
  cases["a genuinely pending first read stays loading and locks entry points"] =
    await loading.isVisible() && await edit.isDisabled() && await prompt.isDisabled() && !await retry.count();
  const coldError = "Fixture Commit first load failed";
  await finish(1, null, coldError);
  await status(coldError).waitFor();
  const retryVisible = await retry.isVisible();
  cases["a failed settled read shows an in-card unavailable state and reachable retry"] =
    retryVisible && await unavailable.isVisible() && !await loading.isVisible()
      && await edit.isDisabled() && await prompt.isDisabled() && (await state()).reads === 1;
  if (retryVisible) {
    await retry.press("Enter");
    await waitForRead(2);
    const whileRetry = await state();
    const retryLoading = await loading.isVisible() && !await retry.count();
    await finish(2, "a");
    await model("a").waitFor();
    const recovered = await state();
    cases["keyboard retry reads once, restores the loaded controls and performs no write"] =
      retryLoading && whileRetry.reads === 2 && recovered.reads === 2 && recovered.writes.length === 0
      && await edit.isEnabled() && await prompt.isEnabled() && !await retry.count();
    details.retry = { whileRetry, recovered, retryLoading };
  } else {
    cases["keyboard retry reads once, restores the loaded controls and performs no write"] = false;
  }

  await goto("revisit");
  await waitForRead(1);
  await home.click();
  await card.waitFor({ state: "hidden" });
  await settings.click();
  await card.waitFor();
  await waitForRead(2);
  await finish(2, "b");
  await model("b").waitFor();
  await finish(1, "a");
  await settle();
  const revisited = await state();
  cases["leave and return still reads, and an older reply cannot replace the active view"] =
    revisited.reads === 2 && revisited.writes.length === 0 && await model("b").isVisible()
      && !await model("a").isVisible() && !await unavailable.isVisible();
  details.revisited = revisited;
  await page.getByRole("button", { name: "界面语言", exact: true }).click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  const english = page.getByText("Commit Message Model Settings", { exact: true }).locator("xpath=ancestor::section[1]");
  await english.waitFor();
  await waitForRead(3);
  await finish(3, null, "Fixture Commit warm read failed");
  await status("Fixture Commit warm read failed").waitFor();
  const warm = await state();
  cases["a failed warm locale read preserves the last confirmed model and editing paths"] =
    warm.reads === 3 && warm.writes.length === 0 && await english.getByText(/Fixture Commit model B/).isVisible()
      && await english.getByRole("button", { name: "Edit", exact: true }).isEnabled()
      && await english.getByRole("button", { name: "Prompt settings", exact: true }).isEnabled()
      && !await english.getByRole("button", { name: "Retry", exact: true }).count();
  details.warm = warm;

  await goto("loaded-control");
  await waitForRead(1);
  await finish(1, "a");
  await model("a").waitFor();
  const healthy = await state();
  cases["ordinary healthy first read needs no Retry or mutation"] =
    healthy.reads === 1 && healthy.writes.length === 0 && await edit.isEnabled() && await prompt.isEnabled()
      && !await retry.count() && !await unavailable.isVisible();
  await edit.click();
  await card.getByRole("button", { name: /^筛选项：生成模型，/ }).click();
  await page.getByRole("option", { name: /Fixture Commit model B/ }).click();
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await edit.waitFor();
  await model("b").waitFor();
  const saved = await state();
  cases["existing happy save changes only one fake model selection field"] =
    saved.reads === 1 && saved.writes.length === 1
      && Object.keys(saved.writes[0]).join() === "model_id" && saved.writes[0].model_id === "fixture-commit-b";
  details.saved = saved;

  return { passed: Object.values(cases).every(value => value === true), cases, details,
    boundary: "exact real Chromium Commit settings and synthetic state; only one mock model_id save control, no prompts/account/generation, real PATCH or network" };
}
