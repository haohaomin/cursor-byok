async (_unused, { origin, mode = "candidate", createPage }) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const target = new URL("/__byok-api__/tests/browser/toast-reduced-motion-hit.html", origin);
  assert(target.protocol === "http:" && target.hostname === "127.0.0.1", "Synthetic loopback only");
  const text = "Local selection sample notification";
  const results = [];
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const reduced = reducedMotion === "reduce";
    const pointerThrough = reduced && mode === "candidate";
    const page = await createPage({ reducedMotion });
    try {
      // Pause only JS time for the real store's 200 ms pending removal. CSS
      // reduced motion is Chromium's actual media emulation, not an injected rule.
      await page.goto(target.href);
      const status = page.getByRole("status");
      await status.waitFor();
      await page.waitForFunction(() => {
        const node = document.querySelector('[role="status"]');
        return node && getComputedStyle(node).opacity === "1";
      });
      const audit = async () => page.evaluate(() => window.syntheticToastHitFixture.audit());
      const observe = () => status.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        const found = document.elementFromPoint(x, y), css = getComputedStyle(node);
        return { x, y, hit: node.contains(found) ? "toast" : found?.id ?? "", pointer: css.pointerEvents,
          opacity: css.opacity, duration: css.transitionDuration, animation: css.animationDuration,
          content: node.textContent, live: node.parentElement.getAttribute("aria-live"),
          atomic: node.parentElement.getAttribute("aria-atomic"), sameNode: node === window.fixtureOriginalStatus };
      });
      await status.evaluate(node => { window.fixtureOriginalStatus = node; });
      const before = await observe();
      assert(before.hit === "toast" && before.pointer === "auto" && before.opacity === "1" && before.content === text,
        "A visible toast must retain its pointer and content");
      assert(before.live === "polite" && before.atomic === "true" && before.sameNode, "Live status attributes must be unchanged");
      assert(before.duration === (reduced ? "0s" : "0.2s, 0.2s")
        && before.animation === (reduced ? "0s" : "0.2s"), "The current media animation and transition durations must remain");
      assert((await audit()).trustedUnderlay === 0, "Visible toast still owns its pointer target");

      const positions = await status.evaluate(node => {
        const range = document.createRange(), child = node.firstChild;
        const point = at => {
          range.setStart(child, at); range.setEnd(child, at + 1);
          const box = range.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        return { from: point(0), to: point(child.textContent.length - 1) };
      });
      await page.mouse.move(positions.to.x, positions.to.y);
      await page.mouse.down();
      await page.mouse.move(positions.from.x, positions.from.y, { steps: 16 });
      await page.mouse.up();
      const selection = await status.evaluate(node => {
        const selected = window.getSelection();
        const answer = { value: selected.toString(), belongs: node.contains(selected.anchorNode) && node.contains(selected.focusNode) };
        selected.removeAllRanges();
        return answer;
      });
      assert(selection.belongs && selection.value.includes("selection sample"), "Trusted visible mouse drag must still select the message text");
      assert((await audit()).trustedUnderlay === 0, "Selecting message text must not activate the button underneath");
      await page.mouse.click(before.x, before.y);
      assert((await audit()).trustedUnderlay === 0, "A trusted click remains on the visible toast");

      await page.clock.install();
      const now = await page.evaluate(() => Date.now());
      await page.clock.pauseAt(now + 400);
      await page.evaluate(() => window.syntheticToastHitFixture.leave());
      await page.locator('[role="status"][class*="leaving"]').waitFor();
      const leaving = await observe();
      assert(leaving.sameNode && leaving.content === text && leaving.live === before.live && leaving.atomic === before.atomic,
        "Exit must use the same status node, text, and live attributes");
      assert(leaving.animation === before.animation && leaving.duration === before.duration, "Exit does not change media timing rules");
      assert(leaving.pointer === (pointerThrough ? "none" : "auto")
        && leaving.hit === (pointerThrough ? "underlay" : "toast"), "Unexpected hit target during exit");
      if (reduced) assert(leaving.opacity === "0", "Reduced-motion leaving toast is immediately transparent");
      await page.mouse.click(leaving.x, leaving.y);
      const duringCount = (await audit()).trustedUnderlay;
      assert(duringCount === Number(pointerThrough), "Trusted click through the leaving position must match its real hit target");

      await page.clock.runFor(199);
      assert(await status.count() === 1, "Status node should still exist at 199ms");
      await page.clock.runFor(1);
      await status.waitFor({ state: "detached" });
      assert(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, leaving) === "underlay",
        "Once the original 200ms removal finishes the underlying control owns the hit target");
      await page.mouse.click(leaving.x, leaving.y);
      const after = await audit();
      assert(after.trustedUnderlay === Number(pointerThrough) + 1 && after.untrustedUnderlay === 0 && after.requests === 0,
        "Unexpected, untrusted, or network activity");
      results.push({ reducedMotion, before, selection, leaving, duringCount, after, removalAtMs: 200 });
    } finally {
      await page.close();
    }
  }
  return { passed: true, results };
}
