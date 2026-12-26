async page => {
  const check = (condition, detail) => { if (!condition) throw Error(detail); };
  const cases = [];
  for (const test of [
    { platform: "windows", label: "静默启动", field: "silent_start", before: false, desired: true, initialReads: 1 },
    { platform: "macos", label: "在 Dock 栏显示", field: "show_dock_icon", before: true, desired: false, initialReads: 2 },
  ]) for (const ok of [true, false]) {
    await page.goto(new URL("/__byok-api__/tests/browser/desktop-settings-activation.html?platform=" + test.platform, page.url()).href);
    const toggle = page.getByRole("switch", { name: test.label, exact: true });
    const hide = page.getByRole("button", { name: "Hide fake settings", exact: true });
    const show = page.getByRole("button", { name: "Show fake settings", exact: true });
    const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await toggle.click();
    await page.waitForFunction(() => typeof window.desktopActivationFixture.releaseWrite === "function");
    await hide.click();
    await toggle.waitFor({ state: "hidden" });
    await frame();
    await page.evaluate(() => { window.desktopActivationFixture.holdRead = true; });
    await show.click();
    await frame();
    const pendingReads = await page.evaluate(() => window.desktopActivationFixture.reads.length);
    await page.evaluate(ok => window.desktopActivationFixture.releaseWrite(ok), ok);
    await page.waitForFunction(() => typeof window.desktopActivationFixture.releaseRead === "function");
    const beforeRead = await page.evaluate(() => window.desktopActivationFixture.reads.at(-1));
    await page.evaluate(() => window.desktopActivationFixture.releaseRead());
    await toggle.locator("xpath=self::button[not(@disabled)]").waitFor();
    await frame();
    const result = await page.evaluate(() => {
      const f = window.desktopActivationFixture;
      return { saved: f.saved, reads: f.reads, writes: f.writes, nativeVisibility: f.nativeVisibility };
    });
    cases.push({ platform: test.platform, ok, pendingReads, beforeRead, displayed: await toggle.getAttribute("aria-checked"),
      value: result.saved[test.field], result });
    const expected = ok ? test.desired : test.before;
    check(result.saved[test.field] === expected && await toggle.getAttribute("aria-checked") === String(expected),
      "An old desktop settings read undid the acknowledged preference: " + JSON.stringify(cases));
    check(pendingReads === test.initialReads && beforeRead[test.field] === expected && result.writes.length === 1,
      "A return read competed with a pending desktop preference: " + JSON.stringify(cases));
    check(JSON.stringify(result.nativeVisibility) === JSON.stringify(test.platform === "macos" ? ok ? [false] : [false, true] : []),
      "Synthetic native Dock rollback/confirmation did not match the save: " + JSON.stringify(cases));
  }
  return { passed: true, cases };
}
