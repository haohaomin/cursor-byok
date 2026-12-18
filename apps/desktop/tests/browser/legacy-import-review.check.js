async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const finishLabel = "确认导入";
  const refreshLabel = "重新预览";
  const initialLabel = "Fixture model before rename";
  const editedLabel = "Fixture model renamed by user";
  const open = page.getByRole("button", { name: "查看并导入", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "确认导入旧版模型配置" });
  const confirm = dialog.getByRole("button", { name: finishLabel, exact: true });
  const refresh = dialog.getByRole("button", { name: refreshLabel, exact: true });
  const snapshot = () => page.evaluate(() => ({
    posts: window.legacyImportFixture.posts, imported: window.legacyImportFixture.imported, reads: window.legacyImportFixture.reads,
  }));
  const waitForPosts = (count) => page.waitForFunction(
    count => window.legacyImportFixture.posts.length >= count, count,
  );

  await open.click();
  await dialog.getByText(initialLabel, { exact: true }).waitFor();
  check((await snapshot()).imported.length === 0, "Preview wrote a model before confirmation");
  await page.evaluate(label => {
    window.legacyImportFixture.revision += 1;
    window.legacyImportFixture.label = label;
  }, editedLabel);
  check(await dialog.getByText(initialLabel, { exact: true }).isVisible(), "Expected the already-open preview to show the original name");
  await confirm.click();
  await waitForPosts(1);
  const stale = await snapshot();
  check(stale.posts.length === 1 && stale.posts[0].path.endsWith("/confirm") && stale.posts[0].status === 409 && stale.imported.length === 0,
    `Changed source was not rejected with zero writes: ${JSON.stringify(stale)}`);
  await dialog.getByRole("alert").waitFor();
  check(await confirm.count() === 0, "Stale review still offers its old import confirmation");

  await refresh.click();
  await dialog.getByText(editedLabel, { exact: true }).waitFor();
  const refreshed = await snapshot();
  check(refreshed.posts.length === 1 && refreshed.imported.length === 0, "Refreshing the preview automatically wrote models");
  check(refreshed.reads.length === 2 && refreshed.reads.every(mode => mode === "no-store"), "Preview requests did not explicitly bypass cache");

  await confirm.click();
  await waitForPosts(2);
  await dialog.waitFor({ state: "hidden" });
  const committed = await snapshot();
  check(committed.posts[1]?.status === 200 && JSON.stringify(committed.imported) === JSON.stringify([editedLabel]),
    "The newly reviewed name was not imported after a second explicit confirmation");
  check(committed.posts.every(post => post.path.endsWith("/confirm")), "The dialog fell back to direct import");

  await open.click();
  await dialog.getByText(editedLabel, { exact: true }).waitFor();
  await page.evaluate(() => window.legacyImportFixture.expire());
  await confirm.click();
  await waitForPosts(3);
  await refresh.waitFor({ state: "visible" });
  check((await snapshot()).posts[2]?.status === 409, "An expired preview did not offer a fresh review");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  await open.click();
  await dialog.getByText(editedLabel, { exact: true }).waitFor();
  await page.evaluate(() => { window.legacyImportFixture.failNextConfirm = true; });
  await confirm.click();
  await waitForPosts(4);
  await page.getByText("Fixture temporary import failure", { exact: true }).waitFor({ state: "visible" });
  await refresh.waitFor({ state: "visible" });
  check((await snapshot()).posts[3]?.status === 503, "A failed confirmation cannot reuse a consumed ticket");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  await page.evaluate(() => { window.legacyImportFixture.omitTicket = true; });
  await open.click();
  await page.getByText("旧版配置预览已失效，请重新预览后再确认导入。", { exact: true }).waitFor({ state: "visible" });
  const final = await snapshot();
  check(await dialog.count() === 0 && final.posts.length === 4 && final.imported.length === 1,
    "A preview without a ticket allowed import");
  return { passed: true, scenarios: ["changed source rejected without writes", "re-preview does not import", "explicit second confirmation", "expired preview", "failed confirmation needs fresh ticket", "missing ticket blocks confirmation"] };
}
