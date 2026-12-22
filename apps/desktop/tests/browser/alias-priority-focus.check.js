async (page) => {
  // Open aliases.html#/model-groups (synthetic model catalog, no provider calls).
  await page.getByRole("button", { name: "新建模型组", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型组" });
  const picker = dialog.getByRole("button", { name: /^筛选项：选择模型/ });
  await picker.click();
  for (const model of ["Claude Sonnet 4", "GPT-5.2", "Claude Opus 4"]) {
    await page.getByRole("option", { name: model, exact: true }).click();
  }
  await picker.click();
  const rows = dialog.locator("[draggable=true]");
  const gpt = rows.filter({ hasText: "GPT-5.2" });
  const states = [];
  for (const [direction, key, expectedPosition, expectedAction] of [
    ["上移", "Enter", 1, "下移"],
    ["下移", "Space", 2, "下移"],
    ["下移", "Enter", 3, "上移"],
    ["上移", "Space", 2, "上移"],
  ]) {
    const button = gpt.getByRole("button", { name: direction, exact: true });
    await button.focus();
    await page.keyboard.press(key);
    await gpt.getByText(expectedPosition + ". GPT-5.2", { exact: true }).waitFor();
    states.push(await gpt.evaluate((row, expectedAction) => {
      const active = document.activeElement;
      return { position: row.querySelector("span").textContent, expectedAction,
        actual: row.contains(active) ? active.getAttribute("aria-label") : active.tagName };
    }, expectedAction));
  }
  await gpt.getByRole("button", { name: "上移", exact: true }).click();
  await gpt.getByText("1. GPT-5.2", { exact: true }).waitFor();
  const pointerRetargeted = await gpt.getByRole("button", { name: "下移", exact: true })
    .evaluate(el => el === document.activeElement);
  // With two targets the opposite action is itself disabled until the move commits.
  await picker.click();
  await page.getByRole("option", { name: "Claude Opus 4", exact: true }).click();
  await picker.click();
  for (const [direction, expectedPosition, expectedAction] of [["下移", 2, "上移"], ["上移", 1, "下移"]]) {
    const button = gpt.getByRole("button", { name: direction, exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
    await gpt.getByText(expectedPosition + ". GPT-5.2", { exact: true }).waitFor();
    const actual = await gpt.evaluate(row => row.contains(document.activeElement)
      ? document.activeElement.getAttribute("aria-label") : document.activeElement.tagName);
    states.push({ position: expectedPosition, expectedAction, actual });
  }
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  const writes = await page.evaluate(() => window.aliasFixture.events.filter(e => !e.startsWith("GET ")));
  if (states.some(s => s.actual !== s.expectedAction) || pointerRetargeted || writes.length) {
    throw Error(JSON.stringify({ states, pointerRetargeted, writes }));
  }
  return { states, pointerRetargeted, writes };
}
