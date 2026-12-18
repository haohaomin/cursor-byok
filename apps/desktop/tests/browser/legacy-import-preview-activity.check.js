async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const confirm = page.getByRole("alertdialog", { name: "确认导入旧版模型配置", exact: true });
  const open = page.getByRole("button", { name: "查看并导入", exact: true });
  const cursor = page.getByRole("link", { name: /^Cursor/ });
  const system = page.getByRole("link", { name: "系统设置", exact: true });
  const currentFailure = "Synthetic current preview unavailable";
  const delayedFailure = "Synthetic old preview failed late";
  const freshLabel = "Synthetic current preview label";
  const oldLabel = "Synthetic superseded preview label";
  const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const snapshot = () => page.evaluate(() => { const f = window.importActivity; return {
    readCount: f.reads, writeCount: f.writes, confirmedResponse: f.confirmedResponse, simulatedTicketMatched: f.ticketMatched,
  }; });
  async function cancel() {
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await confirm.waitFor({ state: "hidden" });
    await flush();
  }
  async function away() {
    await cursor.click();
    await page.waitForURL(url => url.hash === "#/harness/cursor");
    await flush();
  }
  async function returnToSettings() {
    await system.click();
    await page.waitForURL(url => url.hash === "#/settings");
    await flush();
  }
  async function releaseOld(result) { await page.evaluate(result => window.importActivity.releaseOld(result), result); }
  async function startHeld() {
    await open.click();
    await page.waitForFunction(() => Boolean(window.importActivity.releaseOld));
  }
  let trial = 0;
  async function setup(plan, allowMockConfirm = false) {
    const entry = new URL(page.url());
    entry.searchParams.set("legacy-preview-activity", String(++trial));
    entry.hash = "/harness/cursor";
    await page.goto(entry.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(({ plan, allowMockConfirm, currentFailure, delayedFailure, freshLabel, oldLabel }) => {
      const demo = window.fetch;
      const f = window.importActivity = { reads: 0, writes: 0, confirmedResponse: false, ticketMatched: false,
        releaseOld: null, releaseConfirm: null, plan, allowMockConfirm };
      function preview(name) {
        return Response.json({ source: "Synthetic source label, no file", preview_ticket: "mock-authorization-only",
          total: 1, new_models: 1, existing_models: 0,
          models: [{ row_id: 0, model_id: "placeholder", type: "openai", display_name: name, existing: false }],
        });
      }
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = init?.method ?? "GET";
        if (method === "GET" && url.pathname === "/__byok-api__/api/models/import-v0049") {
          const next = f.plan[f.reads++] ?? "fresh";
          if (next === "hold") return new Promise(resolve => {
            f.releaseOld = result => {
              f.releaseOld = null;
              resolve(result === "error" ? Response.json({ message: delayedFailure }, { status: 503 }) : preview(oldLabel));
            };
          });
          if (next === "error") return Promise.resolve(Response.json({ message: currentFailure }, { status: 503 }));
          return Promise.resolve(preview(freshLabel));
        }
        if (url.pathname === "/__byok-api__/api/models/import-v0049/confirm" && method === "POST") {
          f.writes++;
          if (!f.allowMockConfirm) throw new Error("No confirmation was intended in this case");
          f.ticketMatched = JSON.parse(String(init.body)).preview_ticket === "mock-authorization-only";
          return new Promise(resolve => {
            f.releaseConfirm = () => {
              f.releaseConfirm = null;
              f.confirmedResponse = true;
              resolve(Response.json({ imported: 1, skipped: 0, total: 1 }));
            };
          });
        }
        return demo(input, init);
      };
    }, { plan, allowMockConfirm, currentFailure, delayedFailure, freshLabel, oldLabel });
    await returnToSettings();
    await open.waitFor();
  }

  const cases = [];
  await setup(["hold", "error", "fresh"]);
  await startHeld();
  await releaseOld("ok");
  await confirm.getByText(oldLabel, { exact: true }).waitFor();
  await cancel();
  check((await snapshot()).writeCount === 0 && await open.evaluate(el => el === document.activeElement),
    "Normal preview cancel restores the source button and never posts");
  await open.click();
  await page.getByText(currentFailure, { exact: true }).first().waitFor();
  check(!await confirm.isVisible(), "Actual current preview failure should report without showing a dialog");
  await open.click();
  await confirm.getByText(freshLabel, { exact: true }).waitFor();
  await cancel();
  check((await snapshot()).writeCount === 0, "Preview and current retry still do not write");
  cases.push("normal slow preview, cancellation/opener, current 503 and fresh retry unchanged");

  await setup(["hold"]);
  await startHeld();
  await away();
  const hadCursorFocus = await cursor.evaluate(el => el === document.activeElement);
  await releaseOld("ok");
  await flush();
  const popupOnWrongPage = await confirm.isVisible();
  const discardedInactiveSuccess = hadCursorFocus && !popupOnWrongPage &&
    await cursor.evaluate(el => el === document.activeElement) && (await snapshot()).writeCount === 0;
  if (popupOnWrongPage) await cancel();
  if (discardedInactiveSuccess) cases.push("late success after navigation stays silent and leaves the current navigation focus");

  await setup(["hold"]);
  await startHeld();
  await away();
  await releaseOld("error");
  await flush();
  const discardedInactiveError = !await confirm.isVisible() && await page.getByText(delayedFailure, { exact: true }).count() === 0 &&
    (await snapshot()).writeCount === 0;
  if (discardedInactiveError) cases.push("late failed preview does not report an inactive toast or write");

  await setup(["hold", "fresh"]);
  await startHeld();
  await away();
  await returnToSettings();
  const couldReplace = await open.waitFor({ timeout: 1300 }).then(() => open.isEnabled(), () => false);
  let fresherPreviewProtected = false;
  if (couldReplace) {
    await open.click();
    await confirm.getByText(freshLabel, { exact: true }).waitFor();
    await releaseOld("ok");
    await flush();
    fresherPreviewProtected = await confirm.getByText(freshLabel, { exact: true }).isVisible() &&
      !await confirm.getByText(oldLabel, { exact: true }).isVisible() &&
      (await snapshot()).readCount === 2 && (await snapshot()).writeCount === 0;
    await cancel();
  } else {
    await releaseOld("ok");
    await flush();
    if (await confirm.isVisible()) await cancel();
  }
  if (fresherPreviewProtected) cases.push("return can open a new preview, and an older response cannot replace it or implicitly import");

  await setup(["fresh"], true);
  await open.click();
  await confirm.getByText(freshLabel, { exact: true }).waitFor();
  check((await snapshot()).writeCount === 0, "No fake confirmation before the explicit user action");
  await confirm.getByRole("button", { name: "确认导入", exact: true }).click();
  await page.waitForFunction(() => Boolean(window.importActivity.releaseConfirm));
  const authorizedBeforeNav = await snapshot();
  check(authorizedBeforeNav.writeCount === 1 && authorizedBeforeNav.simulatedTicketMatched,
    "Explicit confirmation sent the single fake management write by its original route");
  await page.goBack();
  await page.waitForURL(url => url.hash === "#/harness/cursor");
  await page.evaluate(() => window.importActivity.releaseConfirm());
  await page.getByText("导入完成：新增 1 个模型，跳过 0 个已存在模型", { exact: true }).first().waitFor();
  await confirm.waitFor({ state: "hidden" });
  const authorizedDone = await snapshot();
  const confirmedWriteUnchanged = authorizedDone.writeCount === 1 && authorizedDone.confirmedResponse && authorizedDone.simulatedTicketMatched &&
    new URL(page.url()).hash === "#/harness/cursor";
  check(confirmedWriteUnchanged, "Leaving must not cancel or duplicate a fake write already authorized in its dialog");
  cases.push("already confirmed in-memory write finishes on original path after browser Back");

  return { passed: discardedInactiveSuccess && discardedInactiveError && fresherPreviewProtected, syntheticOnly: true, cases,
    popupOnWrongPage, discardedInactiveSuccess, discardedInactiveError, fresherPreviewProtected, confirmedWriteUnchanged };
}
