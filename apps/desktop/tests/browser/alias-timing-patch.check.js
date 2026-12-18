async page => {
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const open = page.getByRole("button", { name: "模型组设置", exact: true });
  const dialog = page.getByRole("dialog", { name: "模型组设置", exact: true });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  const rate = dialog.getByRole("spinbutton", { name: /限流冷却/ });
  const connect = dialog.getByRole("spinbutton", { name: /连接超时/ });
  const firstToken = dialog.getByRole("spinbutton", { name: /首响应超时/ });
  const auth = dialog.getByRole("spinbutton", { name: /授权失败冷却/ });
  const state = () => page.evaluate(() => ({ live: window.aliasTimingProbe.live, writes: window.aliasTimingProbe.writes }));
  await open.waitFor();
  await page.evaluate(async () => {
    const mock = window.fetch;
    const initial = window.aliasFixture.settings;
    const fixture = window.aliasTimingProbe = {
      live: { ...initial }, writes: [], failNext: true, holdNextRead: false, returnOld: null, oldReadDone: false,
    };
    const route = "/__byok-api__/api/aliases/settings";
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method || "GET";
      if (url.pathname !== route) return mock(input, init);
      if (method === "GET") {
        const read = fixture.live;
        if (fixture.holdNextRead) {
          fixture.holdNextRead = false;
          return new Promise(resolve => { fixture.returnOld = () => resolve(Response.json(read)); });
        }
        return Promise.resolve(Response.json(read));
      }
      if (method === "PATCH" || method === "PUT") {
        const body = JSON.parse(String(init.body));
        if (fixture.failNext) {
          fixture.failNext = false;
          fixture.writes.push({ method, body, status: 503 });
          return Promise.resolve(Response.json({ message: "Synthetic timing settings temporarily unavailable" }, { status: 503 }));
        }
        fixture.live = method === "PATCH" ? { ...fixture.live, ...body } : body;
        fixture.writes.push({ method, body, status: 200 });
        return Promise.resolve(Response.json(fixture.live));
      }
      throw new Error("Unexpected synthetic timing request");
    };
    const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refreshAliases();
    fixture.startOld = () => {
      fixture.holdNextRead = true;
      void appStore.refreshAliases().finally(() => { fixture.oldReadDone = true; });
    };
  });

  await open.click();
  await dialog.waitFor();
  check(await rate.inputValue() === "60" && await connect.inputValue() === "10" && await firstToken.inputValue() === "60",
    "Fixture did not load the original timing form");
  await auth.fill("1");
  check(await save.isDisabled(), "Invalid authorization cooldown became writable");
  await auth.fill("600");
  await rate.fill("90");
  await page.evaluate(() => window.aliasTimingProbe.startOld());
  await page.waitForFunction(() => Boolean(window.aliasTimingProbe.returnOld));
  try {
    // Represents an already-saved normal second-client change while this edit
    // dialog is still showing the original settings.
    await page.evaluate(() => {
      const f = window.aliasTimingProbe;
      f.live = { ...f.live, connect_timeout_seconds: 22, first_token_timeout_seconds: 121 };
    });
    await save.click();
    await dialog.getByRole("alert").getByText("Synthetic timing settings temporarily unavailable", { exact: true }).waitFor();
    const failed = await state();
    check(await dialog.isVisible() && await rate.inputValue() === "90" && failed.live.rate_limit_seconds === 60 &&
      failed.live.connect_timeout_seconds === 22 && failed.writes.length === 1 && failed.writes[0].status === 503,
      "A real failed settings write changed the stored values or lost the draft");

    await save.click();
    await dialog.waitFor({ state: "hidden" });
    const saved = await state();
    check(saved.live.connect_timeout_seconds === 22 && saved.live.first_token_timeout_seconds === 121,
      "A whole-form save restored untouched timing values already changed in another window");
    check(saved.live.rate_limit_seconds === 90 && saved.writes.map(r => r.status).join(",") === "503,200" &&
      saved.writes.every(r => r.method === "PATCH" && JSON.stringify(r.body) === '{"rate_limit_seconds":90}'),
      "Retry must submit exactly the changed timing field, not a full settings snapshot");
  } finally {
    await page.evaluate(() => window.aliasTimingProbe.returnOld());
  }
  await page.waitForFunction(() => window.aliasTimingProbe.oldReadDone);
  await open.click();
  check(await rate.inputValue() === "90" && await connect.inputValue() === "22" && await firstToken.inputValue() === "121",
    "A slow GET overwrote the full confirmation snapshot");
  await rate.fill("91");
  await rate.fill("90");
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  check((await state()).writes.length === 2, "Returning a field to its original value must not send an unchanged write");

  return { passed: true, syntheticOnly: true, scenarios: [
    "invalid timing remains blocked; real PATCH failure keeps draft and allows the same retry",
    "changed-only PATCH preserves two timing fields saved by the other client",
    "late GET does not replace the five-field confirmation displayed on reopen",
    "opening and reverting to the edit baseline causes no write",
  ] };
}
