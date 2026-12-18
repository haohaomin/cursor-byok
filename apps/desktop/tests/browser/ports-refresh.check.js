async page => {
  const card = page.getByText("端口设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const refresh = page.locator('button[aria-label="刷新"]').first();
  const edit = card.getByRole("button", { name: "编辑", exact: true });
  const shown = async (proxy, service) => ({
    proxy: await card.getByText(proxy, { exact: true }).count() === 1,
    service: await card.getByText(service, { exact: true }).count() === 1,
  });

  await card.getByText("51000", { exact: true }).waitFor();
  await card.getByText("51001", { exact: true }).waitFor();
  const readIndex = await page.evaluate(() => {
    window.portsSettingsFixture.holdModels();
    return window.portsSettingsFixture.portReads.length;
  });
  await refresh.click();
  await page.waitForFunction(index => {
    const state = window.portsSettingsFixture;
    return state.waitingModelReads > 0 && state.portReads.length > index;
  }, readIndex);
  const oldRead = await page.evaluate(index => window.portsSettingsFixture.portReads[index], readIndex);

  await edit.click();
  const fields = card.getByRole("spinbutton");
  await fields.nth(0).fill("51012");
  await fields.nth(1).fill("51013");
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => window.portsSettingsFixture.requests.length > 0);
  const put = await page.evaluate(() => {
    const request = window.portsSettingsFixture.requests[0];
    request.respond(true);
    return request.body;
  });
  await edit.waitFor();
  const confirmed = await shown("51012", "51013");

  await page.evaluate(() => window.portsSettingsFixture.releaseModels());
  await page.waitForFunction(() => {
    const button = document.querySelector('button[aria-label="刷新"]');
    return button && !button.disabled;
  });
  const afterRefresh = await shown("51012", "51013");
  const oldDisplayed = await shown("51000", "51001");
  const passed = oldRead.proxy_port === 51000 && oldRead.service_port === 51001
    && put.proxy_port === 51012 && put.service_port === 51013
    && confirmed.proxy && confirmed.service && afterRefresh.proxy && afterRefresh.service
    && !oldDisplayed.proxy && !oldDisplayed.service;
  return {
    passed,
    scenarios: ["confirmed ports stay visible when an older global refresh finishes"],
    observed: { oldRead, put, confirmed, afterRefresh, oldDisplayed },
  };
}
