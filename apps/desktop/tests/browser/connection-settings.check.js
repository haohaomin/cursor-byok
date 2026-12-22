async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const card = (title) => page.getByText(title, { exact: true }).locator("xpath=ancestor::section[1]");
  const save = (section) => section.getByRole("button", { name: "保存", exact: true }).click();
  const requests = (kind) => page.evaluate(kind => window.connectionSettingsFixture[kind].map(request => request.body), kind);
  const waitForSave = (kind, count) => page.waitForFunction(
    ({ kind, count }) => window.connectionSettingsFixture[kind].length >= count, { kind, count },
  );
  const reply = (kind, index, ok) => page.evaluate(
    ({ kind, index, ok }) => window.connectionSettingsFixture[kind][index].respond(ok), { kind, index, ok },
  );

  const tab = card("TAB 设置");
  const tabAddress = tab.getByRole("textbox", { name: "TAB 服务地址" });
  const tabMode = tab.getByRole("button", { name: "TAB 选择" });
  await tab.getByRole("button", { name: "编辑", exact: true }).click();
  await tabAddress.fill("https://new-tab.invalid");
  await tabAddress.press("Enter");
  await waitForSave("tab", 1);
  const tabLocked = await tabAddress.isDisabled() && await tabMode.isDisabled();
  await page.keyboard.press("Enter");
  const observedTab = await requests("tab");

  const proxy = card("代理设置");
  const proxyAddress = proxy.getByPlaceholder("http://127.0.0.1:7890");
  await proxy.getByRole("button", { name: "编辑", exact: true }).click();
  await proxyAddress.fill("http://new-proxy.invalid:7890");
  await save(proxy);
  await waitForSave("proxy", 1);
  const proxyLocked = await proxyAddress.isDisabled()
    && await proxy.getByRole("button", { name: "代理方式" }).isDisabled()
    && await proxy.getByRole("checkbox", { name: "代理需要认证" }).isDisabled()
    && await proxy.locator('input[type="password"]').isDisabled()
    && await proxy.getByRole("textbox").last().isDisabled();

  check(tabLocked && observedTab.length === 1 && proxyLocked,
    `Drafts were editable during save or duplicate writes escaped: TAB locked=${tabLocked}, PUTs=${observedTab.length}; proxy locked=${proxyLocked}`);

  await reply("tab", 0, false);
  await reply("proxy", 0, false);
  await tab.getByRole("button", { name: "保存", exact: true }).waitFor();
  await proxy.getByRole("button", { name: "保存", exact: true }).waitFor();
  check(await tabAddress.isEditable() && await tabAddress.inputValue() === "https://new-tab.invalid", "TAB draft lost on failure");
  check(await proxyAddress.isEditable() && await proxyAddress.inputValue() === "http://new-proxy.invalid:7890", "Proxy draft lost on failure");
  await save(tab);
  await save(proxy);
  await waitForSave("tab", 2);
  await waitForSave("proxy", 2);
  for (const kind of ["tab", "proxy"]) {
    const [initial, retry] = await requests(kind);
    check(JSON.stringify(initial) === JSON.stringify(retry), `Retry changed the ${kind} draft`);
    await reply(kind, 1, true);
  }
  await tab.getByText("https://new-tab.invalid", { exact: true }).waitFor();
  await proxy.getByText("http://new-proxy.invalid:7890", { exact: true }).waitFor();

  // Keyboard submission may happen while the mode menu is still open.
  await tab.getByRole("button", { name: "编辑", exact: true }).click();
  await tabMode.click();
  const listbox = page.getByRole("listbox");
  await listbox.waitFor({ state: "visible" });
  await tabMode.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await waitForSave("tab", 3);
  check(await listbox.count() === 0, "The disabled mode picker kept its open menu interactive");
  await reply("tab", 2, true);
  await tab.getByText("https://new-tab.invalid", { exact: true }).waitFor();
  return { passed: true, scenarios: ["TAB draft lock", "TAB duplicate Enter", "proxy draft lock", "failed draft retry and success", "open picker on keyboard save"] };
}
