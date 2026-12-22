async page => {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const settings = page.getByRole("link", { name: "系统设置", exact: true });
  const trigger = page.getByRole("button", { name: "界面语言", exact: true });
  const listbox = page.getByRole("listbox");
  const systemTheme = page.getByRole("button", { name: "跟随系统主题", exact: true });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const active = () => page.evaluate(() => {
    const elt = document.activeElement;
    return { tag: elt?.tagName, role: elt?.getAttribute("role"), label: elt?.getAttribute("aria-label"),
      text: elt?.textContent?.trim().slice(0,55), inList: Boolean(elt?.closest('[role="listbox"]')) };
  });
  const writes = () => page.evaluate(() => window.selectLeaveWrites.slice());
  await page.getByText("Synthetic JSON fixture model", { exact: true }).waitFor();
  await settings.click();
  await trigger.waitFor();
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.selectLeaveWrites = [];
    const added = document.addEventListener, removed = document.removeEventListener;
    const watch = window.selectLeaveListeners = { live: new Set(), adds: 0, removes: 0 };
    document.addEventListener = function(type, listener, options) {
      if (type === "focusin" && !options) { watch.live.add(listener); watch.adds++; }
      return added.call(this, type, listener, options);
    };
    document.removeEventListener = function(type, listener, options) {
      if (type === "focusin" && !options && watch.live.delete(listener)) watch.removes++;
      return removed.call(this, type, listener, options);
    };
    Storage.prototype.setItem = function(key, value) {
      if (key === "cursor-byok.locale") window.selectLeaveWrites.push(String(value));
      return set.call(this, key, value);
    };
  });
  async function open() {
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await listbox.waitFor();
    assert((await active()).label === "界面语言" &&
      await listbox.locator('[role="option"][data-active]').innerText() === "English", "arrow opens and highlights without moving DOM focus");
    assert((await writes()).length === 0, "highlight alone wrote a preference");
  }
  async function dismissInside() {
    await page.keyboard.press("Escape");
    await listbox.waitFor({ state: "hidden" });
    assert((await active()).label === "界面语言" && (await writes()).length === 0, "Escape must stay on the trigger without writing");
  }

  const cases = [];
  await open();
  await dismissInside();
  await open();
  await listbox.getByRole("option", { name: "English", exact: true }).focus();
  await frames();
  assert(await listbox.isVisible() && (await active()).inList, "Moving DOM focus inside the portaled list should not dismiss it");
  await dismissInside();
  cases.push("Escape on trigger and from a genuinely focused popup option restores the trigger without selection");

  await open();
  await page.keyboard.press("Tab");
  await frames();
  assert(await systemTheme.evaluate(el => el === document.activeElement), "Tab must land on the same next normal Settings control");
  const tabDismisses = !await listbox.isVisible() && await trigger.getAttribute("aria-expanded") === "false";
  const onward = [];
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    const next = await active();
    onward.push(next);
    if (next.inList || next.tag === "BODY" || next.label === "界面语言") break;
  }
  const reenteredOldPopup = onward.find(next => next.inList) ?? null;
  assert((await writes()).length === 0, "Leaving with Tab must not write, even after the normal ring continues");
  if (tabDismisses && !reenteredOldPopup) cases.push("ordinary Tab focuses the next control, closes popup, and cannot route back through stale options");
  if (await listbox.isVisible()) {
    if (!(await active()).inList) await trigger.focus();
    await dismissInside();
  }

  await trigger.focus();
  await page.keyboard.press("Shift+Tab");
  const ordinaryPrevious = await active();
  await open();
  await page.keyboard.press("Shift+Tab");
  await frames();
  const previous = await active();
  assert(JSON.stringify(previous) === JSON.stringify(ordinaryPrevious), "Shift+Tab must not rearrange the normal preceding focus");
  const shiftTabDismisses = !await listbox.isVisible() && await trigger.getAttribute("aria-expanded") === "false";
  if (shiftTabDismisses && (await writes()).length === 0) cases.push("Shift+Tab closes the menu and preserves the default previous focus and value");
  if (await listbox.isVisible()) { await trigger.focus(); await dismissInside(); }

  const listeners = () => page.evaluate(() => {
    const f = window.selectLeaveListeners;
    return { live: f.live.size, adds: f.adds, removes: f.removes };
  });
  const tabCard = page.locator("section > header").filter({ has: page.getByText("TAB 设置", { exact: true }) }).locator("xpath=..");
  await tabCard.getByRole("button", { name: "编辑", exact: true }).click();
  const tabChoice = tabCard.getByRole("button", { name: "TAB 选择", exact: true });
  await tabChoice.click();
  await listbox.waitFor();
  await frames();
  const whileMounted = await listeners();
  // Use the actual React Cancel button without a pointerdown/outside-focus event.
  // This unmounts the still-open Select instead of dismissing it experimentally via focus.
  await tabCard.getByRole("button", { name: "取消", exact: true }).evaluate(button => button.click());
  await tabChoice.waitFor({ state: "detached" });
  await listbox.waitFor({ state: "hidden" });
  await frames();
  const afterUnmount = await listeners();
  const listenerCleanup = afterUnmount.live === 0 && afterUnmount.adds === afterUnmount.removes;
  assert(listenerCleanup, "Closing and unmounting the real controls must not leave document listeners");
  if (whileMounted.live === 1) cases.push("unmounting an actually open editor Select removes its document listener");

  await open();
  await page.getByText("主题", { exact: true }).click();
  await listbox.waitFor({ state: "hidden" });
  assert((await writes()).length === 0, "outside pointer click must not write");
  await trigger.click();
  await listbox.getByRole("option", { name: "English", exact: true }).click();
  await listbox.waitFor({ state: "hidden" });
  await page.waitForFunction(() => localStorage.getItem("cursor-byok.locale") === "en-US");
  assert(JSON.stringify(await writes()) === '["en-US"]' && (await active()).label === "Display language",
    "explicit mouse selection writes once and returns focus to the translated trigger");
  cases.push("outside pointer closes without writing; a real mouse option chooses once and returns focus");
  return { passed: tabDismisses && shiftTabDismisses && !reenteredOldPopup, syntheticOnly: true, cases,
    tabDismisses, shiftTabDismisses, ordinaryPrevious, previous, onward, reenteredOldPopup, mouseWrites: await writes(), listenerCleanup, whileMounted, afterUnmount };
}
