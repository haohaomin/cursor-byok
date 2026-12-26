// Use Chromium input-method protocol for trusted composition/processing keys, not synthetic DOM key events.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  const results = [];
  const cdp = await page.context().newCDPSession(page);
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  try {
    for (const width of [1100, 820]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url.href); await page.reload();
      await page.evaluate(() => {
        window.dateEscapeEvents = [];
        window.addEventListener("keydown", e => {
          if (e.key === "Escape") window.dateEscapeEvents.push(e);
        }, true);
        window.rangeApplied = [];
        const original = window.fetch;
        window.fetch = (input, init) => {
          const url = new URL(String(input), location.href);
          if (url.pathname.endsWith("/api/overview")) window.rangeApplied.push(url.searchParams.toString());
          return original(input, init);
        };
      });
      const opener = width === 1100
        ? page.getByRole("button", { name: "自定义", exact: true })
        : page.getByRole("combobox", { name: "概览时间范围", exact: true });
      const open = () => width === 1100 ? opener.click() : opener.selectOption("custom");
      const dialog = page.getByRole("dialog", { name: "自定义概览筛选", exact: true });
      const fields = dialog.locator('input[type="text"]');
      const event = () => page.evaluate(() => {
        const e = window.dateEscapeEvents.at(-1);
        return e && { trusted: e.isTrusted, composing: e.isComposing, keyCode: e.keyCode, prevented: e.defaultPrevented };
      });
      for (const fieldIndex of [0, 1]) {
        await open(); await dialog.waitFor();
        const drafts = ["2026-08-23 09:00", "2026-08-23 10:00"];
        await fields.nth(0).fill(drafts[0]); await fields.nth(1).fill(drafts[1]);
        const field = fields.nth(fieldIndex);
        await field.focus(); await field.press("End");
        await cdp.send("Input.imeSetComposition", { text: "草", selectionStart: 1, selectionEnd: 1 });
        await page.keyboard.press("Escape");
        const composing = await event();
        check(composing?.trusted && composing.composing, "Expected trusted composing Escape " + JSON.stringify(composing));
        check(await dialog.isVisible(), width + " field#" + fieldIndex + ": composing Escape closed the entire editor");
        check(!composing.prevented && await field.evaluate(el => el === document.activeElement),
          "Composing Escape should be left to the input method and preserve focus");
        check((await field.inputValue()).includes(drafts[fieldIndex]) &&
          await fields.nth(1 - fieldIndex).inputValue() === drafts[1 - fieldIndex], "Composing Escape discarded the date draft");

        await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
        const processing = await event();
        check(processing?.trusted && !processing.composing && processing.keyCode === 229 && !processing.prevented && await dialog.isVisible(),
          "IME processing key 229 cancelled the date draft");
        await page.keyboard.press("Escape");
        const normal = await event();
        check(normal?.trusted && !normal.composing && normal.keyCode !== 229, "Expected ordinary Escape after composition");
        await dialog.waitFor({ state: "hidden" });
        check(await opener.evaluate(el => el === document.activeElement), "Normal Escape did not return focus");
        await open();
        check(!(await fields.nth(fieldIndex).inputValue()).includes(drafts[fieldIndex]), "Ordinary Escape no longer cancels the draft");
        await dialog.getByRole("button", { name: "取消", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        const unexpectedApply = await page.evaluate(() => window.rangeApplied.some(text => {
          const p = new URLSearchParams(text);
          return Number(p.get("start_ms")) === new Date(2026, 7, 23, 9).getTime() &&
            Number(p.get("end_ms")) === new Date(2026, 7, 23, 10).getTime();
        }));
        check(!unexpectedApply, "Escape applied the unsubmitted date range");
        results.push({ width, fieldIndex, composing, processing, normal });
      }
    }
    return { passed: true, results };
  } finally { await cdp.detach(); }
}
