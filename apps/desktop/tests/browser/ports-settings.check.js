async page => {
  const card = page.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const save = card.getByRole("button", { name: "保存", exact: true });
  const [proxy, service] = [0, 1].map(index => card.getByRole("spinbutton").nth(index));
  const writes = () => page.evaluate(() => window.portsSettingsFixture.requests.map(request => request.body));
  const waitForWrite = count => page.waitForFunction(count => window.portsSettingsFixture.requests.length > count, count);
  const reply = (index, ok) => page.evaluate(({ index, ok }) => window.portsSettingsFixture.requests[index].respond(ok), { index, ok });
  const values = async () => [await proxy.inputValue(), await service.inputValue()];
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const failures = [];
  const assert = (condition, message) => { if (!condition) failures.push(message); };

  await card.getByText("51000", { exact: true }).waitFor();
  await card.getByText("51001", { exact: true }).waitFor();
  await edit.click();
  const blankWrites = [];
  for (const [field, label, previous] of [[proxy, "代理端口", "51000"], [service, "服务端口", "51001"]]) {
    const count = (await writes()).length;
    await field.fill("");
    await save.click();
    await page.waitForFunction(({ count, error }) =>
      window.portsSettingsFixture.requests.length > count || document.body.textContent.includes(error),
    { count, error: label + "必须是 0–65535 之间的整数" });
    const after = await writes();
    const attempted = after[count] ?? null;
    blankWrites.push({ label, attempted });
    assert(attempted === null, label + " blank unexpectedly sent a write: " + JSON.stringify(attempted));
    if (attempted) await reply(count, false);
    await save.waitFor();
    await field.fill(previous);
  }

  await proxy.fill("0");
  await service.fill("51003");
  const first = (await writes()).length;
  await save.click();
  await waitForWrite(first);
  const submitted = (await writes())[first];
  assert(submitted.proxy_port === 0 && submitted.service_port === 51003, "explicit zero was not sent as automatic port");
  const locked = [await proxy.isDisabled(), await service.isDisabled()];
  assert(locked.every(Boolean), "port inputs remained editable during save");
  if (!locked[0]) await proxy.fill("51004");
  if (!locked[1]) await service.fill("51005");
  const visibleWhilePending = await values();
  await reply(first, true);
  await edit.click();
  const reopened = await values();
  assert(same(visibleWhilePending, reopened), "saving discarded intervening port edits");

  await proxy.fill("51006");
  await service.fill("51007");
  const failing = (await writes()).length;
  await save.click();
  await waitForWrite(failing);
  await reply(failing, false);
  await save.waitFor();
  assert(await proxy.isEditable() && await service.isEditable() && same(await values(), ["51006", "51007"]),
    "a failed save did not unlock and preserve the port draft");
  await save.click();
  await waitForWrite(failing + 1);
  const retryWrites = (await writes()).slice(failing);
  assert(retryWrites.length === 2 && same(retryWrites[0], retryWrites[1]), "retry changed the previous port draft");
  await reply(failing + 1, true);
  await edit.waitFor();
  await card.getByText("51006", { exact: true }).waitFor();
  await card.getByText("51007", { exact: true }).waitFor();
  return {
    passed: failures.length === 0,
    scenarios: ["blank proxy port", "blank service port", "explicit zero", "pending input lock", "failed save preserves draft", "retry saves the same draft"],
    failures,
    observed: { blankWrites, submitted, locked, visibleWhilePending, reopened, retryWrites },
  };
}
