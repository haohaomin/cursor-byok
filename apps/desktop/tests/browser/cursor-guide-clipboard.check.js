async page => {
  const assert = (ok, text) => { if (!ok) throw new Error(text); };
  const supportedHint = "Agent 路由配置已复制";
  const manualHint = "无法复制，请手动选中并复制下方的 Agent 路由配置。";
  const dialog = page.getByRole("dialog", { name: "在 Remote SSH 和 WSL 中使用 BYOK", exact: true });
  const copy = dialog.getByRole("button", { name: "复制 Agent 路由配置", exact: true });
  const snapshot = () => page.evaluate(() => {
    const s = window.guideCopyFixture;
    return { web: s.web, desktop: s.desktop, payloadMatchedDisplayedStaticSnippet: s.matches, preferredSecureContext: isSecureContext };
  });
  let trial = 0;
  async function setup(mode) {
    const entry = new URL(page.url());
    entry.searchParams.set("guide-copy-trial", String(++trial));
    entry.hash = "/harness/cursor";
    await page.goto(entry.href);
    await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
    await page.evaluate(async (mode) => {
      const state = window.guideCopyFixture = { web: 0, desktop: 0, matches: false, release: null };
      // Never touch the OS clipboard or return any selected text to the harness.
      const compareStaticSnippet = text => {
        const node = document.querySelector('pre[aria-label="远程 settings.json 配置示例"]');
        state.matches = Boolean(node?.textContent && text === node.textContent);
      };
      Object.defineProperty(navigator, "clipboard", { configurable: true,
        value: mode === "absent" ? undefined : {
          writeText: text => {
            state.web++;
            compareStaticSnippet(text);
            if (mode === "denied") return Promise.reject(new Error("Synthetic clipboard permission denied"));
            if (mode === "waiting") return new Promise(resolve => { state.release = resolve; });
            return Promise.resolve();
          },
        } });
      if (mode === "desktop") {
        Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {
          invoke: () => { throw new Error("The test must not invoke the native process"); },
        } });
        const { api } = await import("/__byok-api__/src/shared/api.ts");
        api.copyCursorText = async text => { state.desktop++; compareStaticSnippet(text); };
      }
    }, mode);
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "SSH / WSL 指南", exact: true }).click();
    await dialog.waitFor();
  }

  const cases = [];
  await setup("waiting");
  const beforeClick = await snapshot();
  assert(beforeClick.preferredSecureContext && beforeClick.web === 0 && beforeClick.desktop === 0,
    "Opening the guide must not trigger a write");
  await copy.click();
  await page.waitForFunction(hint => Boolean(window.guideCopyFixture.release) || document.body.innerText.includes(hint), manualHint);
  const called = await snapshot();
  const usedSupportedWeb = called.web === 1 && called.payloadMatchedDisplayedStaticSnippet && called.desktop === 0;
  let waitedForFulfillment = false;
  if (usedSupportedWeb) {
    const noEarlySuccess = await page.getByText(supportedHint, { exact: true }).count() === 0;
    assert(await copy.isDisabled(), "Pending promise must disable the copy action until it resolves");
    await page.evaluate(() => window.guideCopyFixture.release());
    await page.getByText(supportedHint, { exact: true }).waitFor();
    waitedForFulfillment = noEarlySuccess && (await snapshot()).web === 1 && await copy.isEnabled();
    if (waitedForFulfillment) cases.push("explicit Web click writes exactly the visible static snippet once and reports success only after fulfillment");
  }
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  await setup("denied");
  await copy.click();
  await page.getByText(manualHint, { exact: true }).waitFor();
  const denied = await snapshot();
  const rejectionKeepsManual = denied.web === 1 && denied.payloadMatchedDisplayedStaticSnippet &&
    await page.getByText(supportedHint, { exact: true }).count() === 0 && await dialog.locator("pre[tabindex='0']").count() > 0;
  if (rejectionKeepsManual) cases.push("Web promise rejects with manual-copy guidance, never false success");

  await setup("absent");
  await copy.click();
  await page.getByText(manualHint, { exact: true }).waitFor();
  const absent = await snapshot();
  assert(absent.web === 0 && absent.desktop === 0 && await dialog.locator("pre[tabindex='0']").count() > 0,
    "Without Web clipboard the selectable manual fallback remains");
  cases.push("without Clipboard API manual selection remains and no writer is called");

  await setup("desktop");
  await copy.click();
  await page.getByText(supportedHint, { exact: true }).waitFor();
  const desktop = await snapshot();
  assert(desktop.desktop === 1 && desktop.web === 0 && desktop.payloadMatchedDisplayedStaticSnippet,
    "Synthetic desktop must forward once through the original desktop helper, not Web clipboard");
  cases.push("synthetic desktop continues through the existing native helper only");
  return { passed: usedSupportedWeb && waitedForFulfillment && rejectionKeepsManual, syntheticOnly: true,
    cases, noPayloadLogged: true, usedSupportedWeb, waitedForFulfillment, rejectionKeepsManual,
    webCopy: called, denied, absent, desktop };
}
