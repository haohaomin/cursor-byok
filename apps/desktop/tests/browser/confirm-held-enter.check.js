// Trusted Chromium events via CDP, not synthetic DOM dispatch. Every action is a counter.
async (page, cdp) => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const report = () => page.evaluate(() => window.readSyntheticConfirmHold());
  const fixture = new URL("/__byok-api__/tests/browser/confirm-held-enter.html", page.url());
  let sequence = 0;
  const start = page.getByRole("button", { name: "Open synthetic confirmation", exact: true });
  const ordinaryStart = page.getByRole("button", { name: "Open synthetic ordinary dialog", exact: true });
  const alert = page.getByRole("alertdialog", { name: "Synthetic confirmation", exact: true });
  const ordinary = page.getByRole("dialog", { name: "Synthetic ordinary dialog", exact: true });
  const submit = alert.getByRole("button", { name: "Confirm fixture action", exact: true });
  const cancel = alert.getByRole("button", { name: "Cancel fixture action", exact: true });
  const main = ordinary.getByRole("button", { name: "Run ordinary fixture action", exact: true });
  const tick = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hasFocus = locator => locator.evaluate(el => el === document.activeElement);
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  const down = (key, text, autoRepeat = false) => cdp.send("Input.dispatchKeyEvent",
    { type: "keyDown", ...key, text, unmodifiedText: text, autoRepeat, modifiers: 0 });
  const up = key => cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, modifiers: 0 });
  const fresh = async (key, text) => { await down(key, text); await up(key); };
  const focusId = async id => {
    await page.waitForFunction(id => document.activeElement?.id === id, id);
  };
  const visibleAndFocused = async button => {
    await button.waitFor();
    await tick();
    check(await hasFocus(button), "Expected the existing focus policy");
  };
  async function reset() {
    const entry = new URL(fixture);
    entry.searchParams.set("case", String(++sequence));
    await page.goto(entry.href);
    await start.waitFor();
  }
  const cases = {};
  const proof = {};

  await reset();
  await start.focus();
  await down(enter, "\r");
  await visibleAndFocused(submit);
  check((await report()).hits.confirms === 0, "A press that just opened the dialog cannot already submit");
  await down(enter, "\r", true);
  await tick();
  // A live guarded dialog must block a second repeat as well. The old dialog
  // already closed, so don't send another repeat to its restored opener.
  if (await alert.isVisible()) await down(enter, "\r", true);
  await tick();
  proof.repeat = await report();
  const repeated = proof.repeat.keys.filter(e => e.key === "Enter" && e.repeat);
  check(repeated.length >= 1 && repeated.every(e => e.trusted && e.label === "Confirm fixture action"), "No trusted repeat reached the actual submit button");
  check(proof.repeat.keys.find(e => e.key === "Enter" && !e.repeat)?.trusted === true, "Browser opening Enter was not trusted");
  const heldStillOpen = await alert.isVisible();
  cases.heldEnterCannotConfirm = heldStillOpen && proof.repeat.hits.confirms === 0 && proof.repeat.hits.opens === 1
    && repeated.length === 2 && repeated.every(e => e.prevented)
    && await hasFocus(submit);
  await up(enter);
  if (heldStillOpen) {
    await fresh(enter, "\r");
    await alert.waitFor({ state: "hidden" });
    await focusId("synthetic-confirm-open");
    proof.deliberateAfterHold = await report();
    cases.freshEnterStillConfirms = proof.deliberateAfterHold.hits.confirms === 1 && proof.deliberateAfterHold.hits.cancels === 0;
  } else {
    check(proof.repeat.hits.confirms === 1 && repeated.every(e => !e.prevented), "Old red witness must be a real native default click");
    await focusId("synthetic-confirm-open");
    cases.freshEnterStillConfirms = null; // Old dialog was already closed.
  }

  await reset();
  await start.focus();
  await fresh(enter, "\r");
  await visibleAndFocused(submit);
  await fresh(enter, "\r");
  await alert.waitFor({ state: "hidden" });
  await focusId("synthetic-confirm-open");
  cases.separateEnterPair = (await report()).hits.confirms === 1;

  await reset();
  await start.focus();
  await down(space, " ");
  await down(space, " ", true);
  check(!await alert.isVisible(), "Space keydown must not click the opener");
  await up(space);
  await visibleAndFocused(submit);
  await down(space, " ");
  await down(space, " ", true);
  check((await report()).hits.confirms === 0, "Space should still click on release");
  await up(space);
  await alert.waitFor({ state: "hidden" });
  await focusId("synthetic-confirm-open");
  proof.space = await report();
  cases.nativeSpaceRelease = proof.space.hits.opens === 1 && proof.space.hits.confirms === 1
    && proof.space.keys.filter(e => e.key === " " && e.repeat && e.trusted).length === 2;

  await reset();
  await start.click();
  await visibleAndFocused(submit);
  await submit.click();
  await alert.waitFor({ state: "hidden" });
  await focusId("synthetic-confirm-open");
  cases.pointerConfirm = (await report()).hits.confirms === 1;

  await reset();
  await start.click();
  await visibleAndFocused(submit);
  const description = await alert.getAttribute("aria-describedby");
  check(description && await page.locator("[id=" + JSON.stringify(description) + "]").count() === 1, "Modal description must refer to a live element");
  await page.keyboard.press("Tab");
  check(await hasFocus(cancel), "Tab wraps from submit to the first action");
  await page.keyboard.press("Shift+Tab");
  check(await hasFocus(submit), "Shift+Tab wraps back to the last action");
  await page.keyboard.press("Escape");
  await alert.waitFor({ state: "hidden" });
  await focusId("synthetic-confirm-open");
  const esc = (await report()).hits;
  cases.escapeAndFocusLoop = esc.cancels === 1 && esc.confirms === 0;

  await reset();
  await page.getByRole("button", { name: "Open synthetic focus override", exact: true }).click();
  await visibleAndFocused(submit);
  await cancel.click();
  await alert.waitFor({ state: "hidden" });
  await focusId("synthetic-restore-focus");
  cases.explicitReturnFocus = (await report()).hits.cancels === 1;

  await reset();
  await page.getByRole("button", { name: "Open synthetic busy confirmation", exact: true }).click();
  await alert.waitFor();
  await focusId("synthetic-confirm-dialog");
  check(await cancel.isDisabled() && await alert.getByRole("button", { name: "Processing…", exact: true }).isDisabled(),
    "Busy buttons must remain disabled");
  await page.keyboard.press("Escape");
  await fresh(enter, "\r");
  const busy = (await report()).hits;
  cases.busyCannotConfirmOrCancel = await alert.isVisible() && busy.cancels === 0 && busy.confirms === 0;

  await reset();
  await ordinaryStart.focus();
  await down(enter, "\r");
  await visibleAndFocused(main);
  await down(enter, "\r", true);
  await up(enter);
  await ordinary.waitFor({ state: "hidden" });
  await focusId("synthetic-ordinary-open");
  proof.ordinary = await report();
  cases.ordinaryPrimaryUnchanged = proof.ordinary.hits.ordinarySubmits === 1
    && proof.ordinary.keys.some(e => e.repeat && e.trusted && !e.prevented && e.label === "Run ordinary fixture action");

  await reset();
  await page.getByRole("button", { name: "Open synthetic disabled-submit dialog", exact: true }).click();
  const closeOrdinary = ordinary.getByRole("button", { name: "Leave ordinary fixture", exact: true });
  await visibleAndFocused(closeOrdinary);
  check(await main.isDisabled(), "The ordinary disabled primary should remain unavailable");
  await page.keyboard.press("Escape");
  await ordinary.waitFor({ state: "hidden" });
  await focusId("synthetic-disabled-open");
  const disabled = (await report()).hits;
  cases.ordinaryDisabledAndEscapePreserved = disabled.ordinarySubmits === 0 && disabled.ordinaryCancels === 1;

  return { passed: Object.values(cases).every(value => value === true), cases, proof, nativeDestructiveActions: 0 };
}
