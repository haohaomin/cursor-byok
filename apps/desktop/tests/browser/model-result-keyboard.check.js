async (page) => {
  // Existing real model page with synthetic data; both connectivity responses are local.
  const row = page.getByText("Prompt fixture", { exact: true }).locator("..");
  const test = row.getByRole("button", { name: "测试", exact: true });
  await test.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.modelResultTestCount = 0;
    window.fetch = (input, init) => {
      const raw = input instanceof Request ? input.url : String(input);
      if (new URL(raw, location.href).pathname.includes("/models/prompt-fixture/test/") && init?.method === "POST") {
        window.modelResultTestCount++;
        return Promise.resolve(window.modelResultTestCount === 1
          ? Response.json({ duration_ms: 100, first_valid_response_ms: 10, output_tokens: 4, tokens_per_second: 40, tokens_estimated: false, output: "fixture output" })
          : Response.json({ message: "fixture failure reason" }, { status: 503 }));
      }
      return original(input, init);
    };
  });
  const states = [];
  for (const [summary, detail] of [["40.0 tokens/s", "fixture output"], ["测试失败", "fixture failure reason"]]) {
    await test.click();
    const badge = row.getByText(summary, { exact: true });
    const tooltip = page.getByRole("tooltip").filter({ hasText: detail });
    await badge.waitFor();
    await page.mouse.move(0, 0);
    await test.focus();
    await page.keyboard.press("Shift+Tab");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const keyboard = await badge.evaluate((el, text) => ({
      focused: el === document.activeElement,
      focusRing: el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none",
      described: (el.getAttribute("aria-describedby") || "").split(/\s+/)
        .some(id => id && document.getElementById(id)?.textContent.includes(text)),
    }), detail);
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "hidden" });
    const keptFocus = await badge.evaluate(el => el === document.activeElement);
    await badge.hover();
    await tooltip.waitFor();
    await page.mouse.move(0, 0);
    await tooltip.waitFor({ state: "hidden" });
    states.push({ summary, ...keyboard, keptFocus, pointer: true });
  }
  const requests = await page.evaluate(() => window.modelResultTestCount);
  if (requests !== 2 || states.some(s => !s.focused || !s.focusRing || !s.described || !s.keptFocus)) throw Error(JSON.stringify({ states, requests }));
  return { states, requests };
}
