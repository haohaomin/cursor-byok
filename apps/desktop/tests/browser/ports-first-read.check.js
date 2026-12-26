async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  const visit = zero => page.goto(new URL("/__byok-api__/tests/browser/ports-first-read.html" + (zero ? "?zero" : "") + "#/settings", page.url()).href);
  const card = page.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  const waitRead = n => page.waitForFunction(n => window.portsFirstRead?.responses.length === n, n);
  const reply = (n, ok) => page.evaluate(({ n, ok }) => window.portsFirstRead.responses[n - 1](ok), { n, ok });
  const waitRefresh = () => refresh.locator("xpath=self::button[not(@disabled)]").waitFor();
  const writes = () => page.evaluate(() => window.portsFirstRead.writes);
  await visit(false);
  await waitRead(1);
  await card.waitFor();
  const pending = { locked: await edit.isDisabled(), zeros: await card.getByText("0", { exact: true }).count() };
  await reply(1, false);
  await waitRefresh();
  const failed = { locked: await edit.isDisabled(), zeros: await card.getByText("0", { exact: true }).count(),
    unavailable: await card.getByText("来源不可用", { exact: true }).count() };
  if (!failed.locked) {
    // This route is entirely synthetic. Show the destructive-looking payload
    // and let the fixture reject it; never change a real user's ports.
    await edit.click();
    await card.getByRole("spinbutton", { name: /代理端口/ }).fill("51002");
    await save.click();
    await page.waitForFunction(() => window.portsFirstRead.writes.length > 0);
    throw Error("An unavailable port read allowed PUT with an unconfirmed untouched port: " + JSON.stringify({ pending, failed, writes: await writes() }));
  }
  check(pending.locked && pending.zeros === 0 && failed.zeros === 0 && failed.unavailable > 0,
    "Unknown ports must not be presented as confirmed automatic ports: " + JSON.stringify({ pending, failed }));
  check((await writes()).length === 0, "Unavailable read unexpectedly wrote a port setting");
  await refresh.click();
  await waitRead(2);
  check(await edit.isDisabled(), "Port editing must stay locked during initial retry");
  await reply(2, true);
  await card.getByText("51001", { exact: true }).waitFor();
  await edit.click();
  await card.getByRole("spinbutton", { name: /代理端口/ }).fill("51002");
  await save.click();
  await card.getByText("51002", { exact: true }).waitFor();
  const confirmed = await writes();
  check(JSON.stringify(confirmed) === '[{"proxy_port":51002,"service_port":51001}]', "The untouched confirmed port changed");
  // A genuine confirmed automatic port has the same numeric value as the
  // former placeholder and must be distinguishable by its source, not value.
  await visit(true);
  await waitRead(1);
  await reply(1, true);
  await edit.locator("xpath=self::button[not(@disabled)]").waitFor();
  check(await card.getByText("0", { exact: true }).count() === 2 && (await writes()).length === 0,
    "Genuine confirmed automatic ports were not unlocked");
  return { passed: true, pending, failed, confirmed, confirmedZeroEditable: true };
}
