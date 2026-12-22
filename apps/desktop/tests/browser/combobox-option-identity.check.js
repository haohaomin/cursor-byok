// Exercise real CursorModelEditor, Combobox and Select built into an isolated
// entry. An in-memory promise publishes options; no service, URL or key is used.
async (_unused, { origin, mode = "candidate", createPage } = {}) => {
  const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
  const same = (a, b, reason) => assert(JSON.stringify(a) === JSON.stringify(b),
    reason + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? ""), "Use an intercepted fixture origin");
  assert(["baseline", "candidate"].includes(mode), "Unknown expected result");
  const entry = new URL("/__byok-api__/tests/browser/combobox-option-identity.html", origin).href;
  const pages = [];
  const results = {};
  const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const option = (page, name) => page.getByRole("option", { name, exact: true });
  const selected = (page) => page.locator('[role="option"][data-active="true"]').allTextContents();
  async function publish(page, channel, options) {
    await page.evaluate(({ channel, options }) => window.__comboIdentityFixture[channel](options), { channel, options });
    await frames(page);
  }
  async function start() {
    const page = await createPage();
    pages.push(page);
    await page.goto(entry);
    await page.getByPlaceholder("Synthetic model input", { exact: true }).waitFor();
    return page;
  }
  async function assertSafe(page) {
    const snap = await page.evaluate(() => window.__comboIdentityFixture.read());
    same([snap.emptyAddress, snap.emptyKey, snap.discoveryAttempts], [true, true, 0], "No address, key, or discovery call");
    return snap;
  }
  async function sameNodeFocused(input) {
    return input.evaluate((element) => element === document.activeElement && element === window.__comboRememberedInput);
  }
  async function rememberInput(input) {
    await input.evaluate((element) => { window.__comboRememberedInput = element; });
  }

  try {
    results.editor = [];
    for (const insertedMatches of [true, false]) {
      const page = await start();
      const input = page.getByPlaceholder("gpt-5", { exact: true });
      await input.fill("preset");
      await rememberInput(input);
      await option(page, "beta-preset").waitFor();
      await page.keyboard.press("ArrowDown");
      same(await selected(page), ["beta-preset"], "Initial true model editor highlight");
      await publish(page, "editor", [insertedMatches ? "new-preset" : "unmatched-insertion", "alpha-preset", "beta-preset", "gamma-preset"]);
      same(await sameNodeFocused(input), true, "Directory update never removes or defocuses the real input");
      same(await input.inputValue(), "preset", "Directory update does not rewrite the typed draft");
      const expected = mode === "baseline" && insertedMatches ? "alpha-preset" : "beta-preset";
      same(await selected(page), [expected], "Highlight follows exact model identity after the directory returns");
      const before = (await assertSafe(page)).editor.length;
      await page.keyboard.press("Enter");
      await frames(page);
      same(await input.inputValue(), expected, "Trusted Enter chooses the observed model");
      same((await assertSafe(page)).editor.slice(before), [expected], "Only one local model draft update");
      results.editor.push({ insertedMatches, chosen: expected, retainedFocus: await sameNodeFocused(input) });
      await page.close();
    }

    if (mode === "candidate") {
      const page = await start(), input = page.getByPlaceholder("Synthetic model input", { exact: true });
      await publish(page, "bare", ["fresh-A", "fresh-B", "fresh-A", "fresh-b"]);
      await input.fill("fresh");
      await rememberInput(input);
      same(await page.getByRole("option").allTextContents(), ["fresh-A", "fresh-B", "fresh-b"], "Repeated exact ID is deduplicated, different case stays distinct");
      const batch = await input.evaluate((el) => Array.from({ length: 2 }, () =>
        !el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))));
      same(batch, [true, true], "Both same-task React arrow events were processed");
      await frames(page);
      same(await selected(page), ["fresh-b"], "Two consecutive arrows advance twice");
      await page.keyboard.press("ArrowUp");
      same(await selected(page), ["fresh-B"], "Case-sensitive ID identity is preserved");
      await publish(page, "bare", ["fresh-new", "fresh-A", "fresh-b"]);
      same(await selected(page), [], "Removing the active ID clears the highlight");
      const before = (await assertSafe(page)).bare.length;
      await page.keyboard.press("Enter");
      await frames(page);
      same([(await assertSafe(page)).bare.length, await input.inputValue(), await sameNodeFocused(input),
        await input.getAttribute("aria-expanded")], [before, "fresh", true, "true"], "No Enter selection when the active ID vanished");
      await publish(page, "bare", ["fresh-new", "fresh-A", "fresh-b", "fresh-B"]);
      same(await selected(page), [], "The reappearing ID does not silently resurrect a stale focus");
      await page.keyboard.press("ArrowDown");
      same(await selected(page), ["fresh-new"], "An explicit arrow reestablishes a meaningful active choice");
      await page.keyboard.press("Enter");
      same(await input.inputValue(), "fresh-new", "Selection works after explicit movement");

      await input.fill("future");
      same(await page.getByRole("option").count(), 0, "No matching option before async arrival");
      await publish(page, "bare", ["future-first", "future-second"]);
      same(await selected(page), ["future-first"], "An empty query result can take its first late match");
      await publish(page, "bare", ["future-new", "future-first", "future-second"]);
      same(await selected(page), ["future-first"], "A real newly-highlighted value is pinned for later updates");
      same(await input.inputValue(), "future", "Neither result publishes a draft");
      await page.keyboard.press("Enter");
      same(await input.inputValue(), "future-first", "Only explicit Enter chooses the first accepted late match");

      await input.fill("outside");
      await page.evaluate(() => window.__comboIdentityFixture.openAll());
      await option(page, "future-second").waitFor();
      same([await input.inputValue(), await sameNodeFocused(input), await selected(page)], ["outside", true, ["future-new"]],
        "Existing openAll ignores the filter without changing input or focus");
      await option(page, "future-second").click();
      same(await input.inputValue(), "future-second", "Mouse can still select a displayed option");
      await assertSafe(page);
      await page.close();
      results.removalCaseArrowsAndOpenAll = true;
    }

    const plain = await start();
    const trigger = plain.getByRole("button", { name: "Plain synthetic selector", exact: true });
    await trigger.click();
    const repeated = option(plain, "Plain repeated label");
    await repeated.nth(1).waitFor();
    await trigger.press("ArrowUp");
    same(await repeated.nth(1).getAttribute("data-active"), "true", "Plain Select starts with its old last duplicate-label target");
    await plain.evaluate(() => window.__comboIdentityFixture.reorderPlain());
    await frames(plain);
    same(await repeated.nth(0).getAttribute("data-active"), "true", "Plain Select uses its existing stable distinct value");
    await trigger.press("Enter");
    same((await assertSafe(plain)).plain, ["plain-right"], "Plain Select preserved its original behavior");
    await plain.close();
    results.plainSelect = true;

    results.composing = [];
    for (const [language, composition, options] of [
      ["zh-CN", "演示", ["演示-快速", "演示-完整"]], ["ja-JP", "入力", ["入力-alpha", "入力-beta"]],
    ]) {
      const page = await start();
      await publish(page, "bare", options);
      const input = page.getByPlaceholder("Synthetic model input", { exact: true });
      await input.focus();
      await rememberInput(input);
      await input.evaluate((el) => {
        const events = []; window.__comboImeEvents = events;
        document.addEventListener("keydown", (event) => {
          if (event.target !== el || event.key !== "Enter") return;
          const info = { composing: event.isComposing, trusted: event.isTrusted };
          events.push(info);
          queueMicrotask(() => { info.prevented = event.defaultPrevented; });
        });
      });
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.imeSetComposition", { text: composition, selectionStart: composition.length, selectionEnd: composition.length });
        await option(page, options[1]).waitFor();
        await frames(page);
        same(await input.inputValue(), composition, "Trusted CDP composing text is visible");
        const count = (await assertSafe(page)).bare.length;
        await page.keyboard.press("Enter");
        await frames(page);
        same((await page.evaluate(() => window.__comboImeEvents)).at(-1), { composing: true, trusted: true, prevented: false }, "The real composing Enter was not intercepted");
        same([await input.inputValue(), await input.getAttribute("aria-expanded"), await sameNodeFocused(input),
          (await assertSafe(page)).bare.length], [composition, "true", true, count], "IME cannot choose an option or close the popup");
        await cdp.send("Input.imeSetComposition", { text: composition, selectionStart: composition.length, selectionEnd: composition.length });
        await cdp.send("Input.insertText", { text: composition });
        await frames(page);
        const before = (await assertSafe(page)).bare.length;
        await page.keyboard.press("Enter");
        await frames(page);
        same((await page.evaluate(() => window.__comboImeEvents)).at(-1), { composing: false, trusted: true, prevented: true }, "Non-composing Enter retained its genuine selection behavior");
        same((await assertSafe(page)).bare.slice(before), [options[0]], "One explicit non-composing selection");
        same(await input.inputValue(), options[0], "Expected local model ID after composition");
        results.composing.push({ language, trusted: true, committedOnce: true });
      } finally {
        await cdp.detach();
      }
      await page.close();
    }
    return { passed: true, mode, ...results, actualDiscoveryOrWrites: 0, nativeIme: false };
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
