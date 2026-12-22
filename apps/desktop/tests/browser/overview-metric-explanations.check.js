async page => {
  // Run on the built product demo in its default Chinese locale.
  const help = page.getByRole("button", { name: "查看说明", exact: true });
  const tip = page.getByRole("tooltip");
  const indices = [0, 1, 2, 3];
  const ids = new Set();
  const popupIds = [];
  const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
  const readLink = async button => button.evaluate(element => {
    const id = element.getAttribute("aria-describedby");
    const tooltip = id && document.getElementById(id);
    return { id, text: tooltip?.textContent };
  });
  await help.first().waitFor();
  assert(await help.count() === 4, "expected the four distinct metric explanations");
  for (const i of indices) {
    const button = help.nth(i);
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await tip.waitFor();
    const link = await readLink(button);
    assert(link.id && link.text === await tip.textContent(), "focused metric has no linked explanation: " + i);
    const popupId = await tip.getAttribute("id");
    assert(popupId && !popupIds.includes(popupId), "the raised explanations share a popup ID");
    popupIds.push(popupId);
    assert(link.text.includes("\n"), "lost the multiline explanation");
    assert(!ids.has(link.id), "reused an ID between metrics");
    ids.add(link.id);
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
    assert(await button.evaluate(el => document.activeElement === el), "Escape moved focus");
  }
  await help.last().blur();
  await help.first().hover();
  await tip.waitFor();
  assert(await tip.getAttribute("id") === popupIds[0], "first pointer explanation is not current");
  await help.nth(2).hover();
  await tip.waitFor();
  const pointer = await readLink(help.nth(2));
  assert(await tip.getAttribute("id") === popupIds[2], "a previous pointer explanation stayed active");
  assert(ids.has(pointer.id) && pointer.text === await tip.textContent(), "pointer showed the wrong explanation");
  await page.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
}
