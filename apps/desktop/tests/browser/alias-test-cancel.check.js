async (page) => {
  const nextId = async (alias, count) => {
    await page.waitForFunction(([a, n]) => window.aliasTestCancelFixture.requests().filter((r) => r.alias === a && r.method === "POST").length === n, [alias, count]);
    return page.evaluate(a => window.aliasTestCancelFixture.requests().filter((r) => r.alias === a && r.method === "POST").at(-1).id, alias);
  };
  const send = (alias, id, method, kind) => page.evaluate(args => window.aliasTestCancelFixture.send(...args), [alias, id, method, kind]);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const state = (alias, status) => page.getByRole("region", { name: alias, exact: true }).getByText(status, { exact: true }).waitFor();
  const start = async (alias, count) => { await button("Test " + alias).click(); return nextId(alias, count); };

  // A confirmed acknowledgement must not rewrite an ordinary success.
  const normal = await start("alpha", 1);
  await button("Cancel alpha").click();
  await send("alpha", normal, "DELETE", "ack");
  await state("alpha", "running");
  await send("alpha", normal, "POST", "success");
  await state("alpha", "success");

  // Alias identity and test id keep simultaneous test outcomes separate.
  const a = await start("alpha", 2);
  const b = await start("beta", 1);
  await button("Cancel alpha").click();
  await send("alpha", a, "POST", "aborted");
  await send("beta", b, "POST", "genuine-error");
  await state("alpha", "running");
  await state("beta", "error");
  await send("alpha", a, "DELETE", "ack");
  await state("alpha", "cancelled");
  await state("beta", "error");

  // An old test and its pending cancel receipt cannot reach a remounted page.
  const stale = await start("alpha", 3);
  await button("Cancel alpha").click();
  await button("Unmount").click();
  await button("Remount").click();
  const current = await start("alpha", 4);
  if (current === stale) throw new Error("The new test must have its own identity");
  await send("alpha", stale, "POST", "aborted");
  await send("alpha", stale, "DELETE", "ack");
  await state("alpha", "running");
  await send("alpha", current, "POST", "success");
  await state("alpha", "success");

  // A legacy endpoint that rejects a cancel must not abort its still-running test.
  const legacy = await start("alpha", 5);
  await button("Cancel alpha").click();
  await send("alpha", legacy, "DELETE", "no-cancel");
  await send("alpha", legacy, "POST", "success");
  await state("alpha", "success");
  return { genuineSuccessWins: true, otherAliasUntouched: true, oldUnmountedReceiptIgnored: true, rejectedCancelPreservesSuccess: true };
}
