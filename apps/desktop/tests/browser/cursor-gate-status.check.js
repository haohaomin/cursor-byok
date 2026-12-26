async page => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  const empty = page.getByText("还没有可供 Cursor 使用的模型", { exact: true });
  const hint = empty.locator("xpath=..");
  const init = page.getByRole("button", { name: "初始化 CA", exact: true });
  const doneCopy = "Cursor 接管已生效；添加模型配置后即可使用 BYOK 模型。";
  const readError = "Synthetic Cursor status is unavailable";
  // Let Vite serve its normal React entry preamble, replacing only the mock API.
  const fixture = `
    import { installDemoApi } from "/__byok-api__/src/demo/api.ts";
    installDemoApi();
    const demo = window.fetch;
    const mode = new URLSearchParams(location.search).get("case");
    const applied = mode === "on";
    const c = window.cursorGateScenario = { gets:0, writes:0, release:null };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        c.writes++;
        return Promise.resolve(Response.json({ message: "this fixture is read only" }, {status: 400}));
      }
      if (url.pathname === "/__byok-api__/api/models" || url.pathname === "/__byok-api__/api/plugins") return Promise.resolve(Response.json([]));
      if (url.pathname === "/__byok-api__/api/channels") return Promise.resolve(Response.json({ channels:[], selection: {mode:"all"} }));
      if (url.pathname === "/__byok-api__/api/harness/cursor/status") {
        c.gets++;
        if (mode === "held-failure") return new Promise(resolve => {
          c.release = () => { c.release = null; resolve(Response.json({ message: "Synthetic Cursor status is unavailable" }, { status: 503 })); };
        });
        return Promise.resolve(Response.json({
          platform:"linux", ca:mode === "missing-ca" ? "missing" : "ready", configured_models:0, enabled_models:0,
          integration:mode === "drift" ? "degraded" : applied ? "enabled" : "disabled", settings_applied:applied, proxy_url:null, ca_install_command:null,
        }));
      }
      return demo(input, init);
    };
    localStorage.setItem("cursor-byok.locale", "zh-CN");
    void import("/__byok-api__/src/index.tsx");
    `;
  await page.route(url => url.pathname === "/__byok-api__/tests/browser/channels-fixture.ts",
    route => route.fulfill({ contentType: "text/javascript", body: fixture }));
  async function start(which) {
    const entry = new URL(page.url());
    entry.pathname = "/__byok-api__/tests/browser/channels.html";
    entry.searchParams.set("case", which);
    entry.hash = "/harness/cursor";
    await page.goto(entry.href);
    await page.waitForFunction(() => window.cursorGateScenario?.gets === 1);
  }
  function writes() { return page.evaluate(() => window.cursorGateScenario.writes); }

  const cases = [];
  await start("off");
  await empty.waitFor();
  const offSwitch = page.getByRole("switch", { name: "开启接管Cursor", exact: true });
  check(await offSwitch.getAttribute("aria-checked") === "false", "the baseline authority says takeover is off");
  const truthfulOffCopy = await hint.getByText("本机未接管", { exact: true }).isVisible() &&
    await hint.getByText(doneCopy, { exact: true }).count() === 0;
  check(await hint.getByRole("button", { name: "添加模型", exact: true }).isEnabled() && await writes() === 0,
    "ordinary empty onboarding remains useful without writing settings");
  if (truthfulOffCopy) cases.push("no model and confirmed OFF: display not taken over, preserve Add and no writes");

  await start("on");
  await empty.waitFor();
  check(await page.getByRole("switch", { name: "关闭接管Cursor", exact: true }).getAttribute("aria-checked") === "true" &&
    await hint.getByText(doneCopy, { exact: true }).isVisible() && await writes() === 0,
    "confirmed takeover still shows normal onboarding");
  cases.push("confirmed ON keeps original empty-state onboarding text");

  await start("drift");
  await empty.waitFor();
  const stop = page.getByRole("switch", { name: "关闭接管Cursor", exact: true });
  check(await stop.isVisible() && await stop.isEnabled() && await stop.getAttribute("aria-checked") === "true",
    "a changed proxy must still offer to turn off takeover");
  check(await hint.getByText("接管未生效", { exact: true }).isVisible(), "changed proxy is not reported as working");
  await stop.click();
  const confirm = page.getByRole("alertdialog", { name: "关闭接管Cursor？" });
  check(await confirm.getByText(/恢复.*原/).isVisible(), "explain how to restore the profile");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  check(await writes() === 0, "cancel must not write settings");
  cases.push("degraded takeover can be disabled or cancelled");

  await start("missing-ca");
  await page.getByText("需要先初始化本地 CA", { exact: true }).waitFor();
  check(await init.isVisible() && !await empty.isVisible() && await writes() === 0,
    "a truly known missing CA still offers initialization");
  cases.push("known missing CA preserves its distinct authorized setup affordance");

  await start("held-failure");
  await page.waitForFunction(() => Boolean(window.cursorGateScenario.release));
  const unknownNoFakeSetup = !await init.isVisible() && await page.getByRole("status").filter({hasText:"加载中…"}).count() === 1 &&
    !await empty.isVisible();
  await page.evaluate(() => window.cursorGateScenario.release());
  await page.getByText(readError, { exact: false }).first().waitFor();
  const failedNoFakeSetup = !await init.isVisible() &&
    await page.getByRole("alert").filter({ hasText: readError }).count() === 1 &&
    !await empty.isVisible() && await page.getByText(doneCopy, { exact: true }).count() === 0 && await writes() === 0;
  if (unknownNoFakeSetup && failedNoFakeSetup) cases.push("pending then failed read shows neutral loading and real error without deciding CA or takeover");
  return { passed: truthfulOffCopy && unknownNoFakeSetup && failedNoFakeSetup, syntheticOnly: true, cases,
    truthfulOffCopy, unknownNoFakeSetup, failedNoFakeSetup, noSettingsWrites: true };
}
