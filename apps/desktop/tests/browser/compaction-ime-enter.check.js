async page => {
  const settings = page.getByText("自动压缩设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const button = name => settings.getByRole("button", { name, exact: true });
  const field = name => settings.getByRole("textbox", { name, exact: true });
  const state = () => page.evaluate(() => ({
    saved: { ...window.compactionFixture.settings },
    requests: [...window.compactionFixture.patches],
  }));
  const settle = () => page.evaluate(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const exactWrite = (snapshot, key, value) => snapshot.requests.length === 1
    && Object.keys(snapshot.requests[0]).length === 1 && snapshot.requests[0][key] === value
    && snapshot.saved[key] === value;
  const edit = async id => {
    await page.goto(new URL("/__byok-api__/tests/browser/compaction.html?imeCase=" + id + "#/settings", page.url()).href);
    await button("编辑").click();
  };
  const cdp = await page.context().newCDPSession(page);
  const cases = {};
  const details = {};

  try {
    for (const [label, key, initial, draft, composed] of [
      ["自动压缩超时（秒）", "auto_compaction_timeout_secs", 180, "240", "260"],
      ["自动压缩摘要输出上限（token）", "auto_compaction_output_tokens", 16384, "32768", "4096"],
      ["自动压缩预留空间（token）", "auto_compaction_reserve_tokens", null, "1000", "2121"],
    ]) {
      await edit(key);
      const input = field(label);
      const initialState = await state();
      await input.fill(draft);
      await input.selectText();
      await page.evaluate(() => {
        window.compactionEnterEvents = [];
        document.addEventListener("keydown", event => {
          if (event.target.tagName === "INPUT" && event.key === "Enter") {
            window.compactionEnterEvents.push({ trusted: event.isTrusted, composing: event.isComposing });
          }
        }, true);
      });
      await cdp.send("Input.imeSetComposition", { text: composed, selectionStart: composed.length, selectionEnd: composed.length });
      const composingText = await input.inputValue();
      await page.keyboard.press("Enter");
      await settle();
      const during = await state();
      const composingKey = await page.evaluate(() => window.compactionEnterEvents.at(-1));
      const remainedOpen = await input.isVisible();
      const stayedDraft = remainedOpen && await input.inputValue() === composed;
      const initialIsolated = initialState.requests.length === 0 && initialState.saved[key] === initial;
      cases[key + " composition is not a save"] = initialIsolated && composingText === composed
        && composingKey?.trusted && composingKey.composing && stayedDraft
        && during.requests.length === 0 && during.saved[key] === initial;

      let after = null, explicitEnter = null;
      if (remainedOpen) {
        await cdp.send("Input.insertText", { text: composed });
        await input.press("Enter");
        await settle();
        explicitEnter = await page.evaluate(() => window.compactionEnterEvents.at(-1));
        after = await state();
      }
      cases[key + " ordinary Enter saves exactly once"] = !!after && explicitEnter?.trusted
        && explicitEnter.composing === false && exactWrite(after, key, Number(composed))
        && await button("编辑").isVisible();
      details[key] = { initial: initialState.saved[key], composingKey, composingText,
        remainedOpen, prematureRequests: during.requests, storedDuring: during.saved[key],
        explicitEnter, finalRequests: after?.requests ?? null };
    }
  } finally {
    await cdp.detach();
  }

  const timeout = field("自动压缩超时（秒）");
  const timeoutKey = "auto_compaction_timeout_secs";
  await edit("ordinary-enter");
  await timeout.fill("345");
  await timeout.press("Enter");
  await button("编辑").waitFor();
  cases["untouched ordinary Enter saves exactly once"] = exactWrite(await state(), timeoutKey, 345);

  await edit("invalid-and-click");
  await timeout.fill("29");
  await timeout.press("Enter");
  await settle();
  const invalidState = await state();
  cases["invalid ordinary Enter preserves draft and makes no request"] = invalidState.requests.length === 0
    && invalidState.saved[timeoutKey] === 180 && await timeout.inputValue() === "29";
  await timeout.fill("300");
  await button("保存").click();
  await button("编辑").waitFor();
  cases["explicit mouse save still saves exactly once"] = exactWrite(await state(), timeoutKey, 300);

  await edit("cancel");
  await timeout.fill("440");
  await button("取消").click();
  await button("编辑").waitFor();
  const canceled = await state();
  cases["cancel saves nothing and restores the previous value"] =
    canceled.requests.length === 0 && canceled.saved[timeoutKey] === 180
    && await settings.getByText("180", { exact: true }).isVisible();

  return { passed: Object.values(cases).every(value => value === true), cases, details,
    boundary: "Chromium trusted composition key events via CDP; synthetic React management responses, no actual model/configuration/files" };
}
